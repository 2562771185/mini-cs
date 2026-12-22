import {
  BASE_SPEED,
  WEAPONS,
  getEffectiveWeapon,
  getEyePosition,
  getMap,
  createRecoilTrack,
  stepRecoilRecovery,
  type GameEvent,
  type MapDef,
  type MapId,
  type MatchState,
  type PlayerSnapshot,
  type RoomDetail,
  type ServerMessage,
  type Team,
  type Vec3,
} from '../shared/index';
import { lerpAngle } from './net';
import type { InterpolatedPlayerState } from './net';
import { AudioManager } from './audio';
import { ControlsManager } from './controls';
import { SceneManager, type ShotHitType } from './engine/sceneManager';
import { NetClient } from './net';
import { UIManager } from './ui/uiManager';

const FIXED_SIM_DT = 1 / 60;
const MAX_SIM_STEPS_PER_FRAME = 4;
const SPAWN_PROTECTION_UI_MS = 1500;
const FOOTSTEP_DISTANCE_M = 2.15;
const DRY_FIRE_COOLDOWN_MS = 260;
const REPLAY_WINDOW_MS = 3000;
const POSE_SAMPLE_INTERVAL_MS = 33;

interface PoseSample {
  t: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  crouched: boolean;
}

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
  private spawnProtectUntilMs = 0;
  private footstepDistAccum = 0;
  private recoilBloom = 0;
  private lastDryFireMs = 0;
  private suppressAutoPauseOnUnlock = false;
  private matchEndedShown = false;
  private disposed = false;

  // Bomb mode: death replay & teammate spectator
  private localPoseHistory: PoseSample[] = [];
  private lastPoseSampleMs = 0;
  private replayFrames: PoseSample[] = [];
  private replayActive = false;
  private replayStartMs = 0;
  private spectateTargetId: string | null = null;
  private spectateCycleRequested = false;
  private prevSpectatorJump = false;
  private prevSpectatorFire = false;
  private localRecoilTrack = createRecoilTrack();

  private readonly onFirstGesture = (): void => {
    this.audio.unlock();
  };

  private readonly onViewportClick = (): void => {
    this.audio.unlock();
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

    // Sync persisted UI settings & touch mode to controls & audio
    const initialSettings = this.ui.getSettings();
    this.controls.setSensitivity(initialSettings.sensitivity);
    this.controls.setTouchMode(this.ui.isTouchMode());
    this.ui.setTouchCrouchState(this.controls.isTouchCrouched());
    this.audio.setMasterVolume(initialSettings.masterVolume);
    this.audio.setMuted(initialSettings.muted);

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
        if (this.currentRoom && this.net.isConnected()) {
          this.net.selectLoadout(loadout);
          this.ui.showToast('装备配置已更新（保护期内或下次复活生效）', 'info', 2000);
        }
      },
      onSelectTeam: (team) => {
        if (this.currentRoom && this.net.isConnected()) {
          this.controls.resetTouchInputs();
          this.ui.resetTouchInputs();
          this.net.selectTeam(team);
          this.ui.closePauseMenu();
          this.syncOverlayState();
        }
      },
      onSendChat: (text) => {
        const trimmed = text.trim();
        if (trimmed && this.currentRoom && this.net.isConnected()) {
          this.net.sendChat(trimmed);
        }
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
      onSelectSlot: (slot) => {
        this.audio.unlock();
        this.controls.triggerTouchSlot(slot);
      },
      onBuy: (item) => {
        if (this.currentRoom && this.net.isConnected()) {
          this.audio.unlock();
          this.net.buy(item);
        }
      },
      onDebugApply: (weaponId, patch) => {
        if (!this.currentRoom || !this.net.isConnected()) return;
        const filtered: Record<string, number> = {};
        for (const key of ['damage', 'fireRateRpm', 'headshotMultiplier', 'reloadTimeSec', 'magSize'] as const) {
          const value = patch[key];
          if (typeof value === 'number' && Number.isFinite(value)) filtered[key] = value;
        }
        this.net.sendDebugSet({ weaponId, ...filtered });
      },
      onTouchInteractChange: (active) => {
        this.controls.setTouchInteract(active);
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
          if (this.ui.isChatInputOpen()) {
            this.ui.closeChatInput();
          }
          this.suppressAutoPauseOnUnlock = false;
        } else {
          const shouldOpenPause =
            !this.suppressAutoPauseOnUnlock &&
            !this.controls.isTouchMode() &&
            this.currentRoom !== null &&
            !this.ui.isLobbyVisible() &&
            !this.ui.isChatInputOpen() &&
            !this.ui.isBuyMenuOpen() &&
            !this.ui.isDebugPanelOpen() &&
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
        if (!this.currentRoom || this.latestMatch?.phase === 'ended') return;
        if (this.ui.isPauseMenuOpen()) {
          this.ui.closePauseMenu();
          this.syncOverlayState();
          return;
        }
        if (this.currentRoom.mode === 'bomb') {
          if (this.ui.isBuyMenuOpen()) {
            this.ui.closeBuyMenu();
            this.syncOverlayState();
            this.tryLockPointer();
          } else {
            this.suppressAutoPauseOnUnlock = true;
            this.ui.openBuyMenu();
            this.syncOverlayState();
          }
          return;
        }
        this.suppressAutoPauseOnUnlock = true;
        this.ui.openLoadoutMenu();
        this.syncOverlayState();
      },
      onOpenChat: () => {
        if (!this.currentRoom || this.latestMatch?.phase === 'ended') return;
        this.suppressAutoPauseOnUnlock = true;
        this.ui.openChatInput();
        this.syncOverlayState();
      },
      onEscape: () => {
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
        if (this.ui.isDebugPanelOpen()) {
          this.ui.closeDebugPanel();
          this.syncOverlayState();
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
      onToggleDebugPanel: () => {
        if (!this.currentRoom) return;
        this.suppressAutoPauseOnUnlock = true;
        if (!this.ui.isDebugPanelOpen()) {
          this.ui.toggleDebugPanel();
        } else {
          this.ui.toggleDebugPanel();
          this.tryLockPointer();
        }
        this.syncOverlayState();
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
        this.currentRoom = room;
        this.ensureMapLoaded(room.mapId);
        this.ui.setRoomDetail(room, this.selfId ?? undefined);
      },
      onRoomLeft: () => {
        this.exitRoomToLobby();
      },
      onMatchState: (match) => {
        this.latestMatch = match;
        this.ensureMapLoaded(match.mapId);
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

  private ensureMapLoaded(mapId: MapId): void {
    if (this.loadedMapId === mapId && this.currentMap) return;
    const map = getMap(mapId);
    this.currentMap = map;
    this.loadedMapId = mapId;
    this.scene.loadMap(map);
  }

  private enterRoom(room: RoomDetail, selfId: string): void {
    this.selfId = selfId;
    this.currentRoom = room;
    this.latestSnapshot = null;
    this.latestMatch = null;
    this.prevAlive = false;
    this.wasReloading = false;
    this.recoilBloom = 0;
    this.footstepDistAccum = 0;
    this.spawnProtectUntilMs = performance.now() + SPAWN_PROTECTION_UI_MS;
    this.matchEndedShown = false;
    this.clearPendingFlashPop();

    this.ensureMapLoaded(room.mapId);
    this.scene.clearMatchEntities();
    this.net.predictor.clear();
    this.net.predictor.setPhysicsMode(room.mode === 'bomb');
    this.net.interpolator.clear();
    this.resetTacticalClientState();
    this.ui.setDebugMode(room.mode);
    this.ui.setSpectateBadge(null);

    this.controls.resetSequence();
    this.controls.setScoped(false);
    this.controls.resetTouchInputs();
    this.controls.setTouchMode(this.ui.isTouchMode());
    this.controls.setGameplayActive(true);
    this.controls.setUiOverlayOpen(false);

    this.ui.resetMatchUI();
    this.ui.setTouchCrouchState(false);
    this.ui.setRoomDetail(room, selfId);
    this.ui.showGame();
    this.ui.setPointerLocked(this.controls.isPointerLocked());

    // Push lobby-selected loadout immediately on join
    this.net.selectLoadout(this.ui.getLoadout());
    const joinHint = this.ui.isTouchMode()
      ? `已进入「${room.name}」，横屏双指/多指触控已就绪`
      : `已进入「${room.name}」，点击画面锁定鼠标开战`;
    this.ui.showToast(joinHint, 'success', 2800);
  }

  private exitRoomToLobby(): void {
    this.clearPendingFlashPop();
    this.currentRoom = null;
    this.latestSnapshot = null;
    this.latestMatch = null;
    this.prevAlive = false;
    this.wasReloading = false;
    this.recoilBloom = 0;
    this.footstepDistAccum = 0;
    this.spawnProtectUntilMs = 0;
    this.matchEndedShown = false;

    this.net.predictor.clear();
    this.net.predictor.setPhysicsMode(false);
    this.net.interpolator.clear();
    this.scene.clearMatchEntities();
    this.resetTacticalClientState();
    this.ui.setSpectateBadge(null);

    this.controls.setScoped(false);
    this.controls.resetTouchInputs();
    this.controls.setGameplayActive(false);
    this.controls.setUiOverlayOpen(false);

    this.ui.resetTouchInputs();
    this.ui.setTouchCrouchState(false);
    this.ui.setRoomDetail(null);
    this.ui.showLobby();

    if (this.net.isConnected()) {
      this.net.listRooms();
    }
    this.refreshServerInfo();
  }

  private syncOverlayState(): void {
    const overlayOpen =
      this.currentRoom === null ||
      this.ui.isLobbyVisible() ||
      this.ui.isPauseMenuOpen() ||
      this.ui.isChatInputOpen() ||
      this.ui.isBuyMenuOpen() ||
      this.ui.isDebugPanelOpen() ||
      this.latestMatch?.phase === 'ended';
    this.controls.setUiOverlayOpen(overlayOpen);
  }

  private tryLockPointer(): void {
    if (this.controls.isTouchMode() || this.ui.isTouchMode()) return;
    if (!this.currentRoom || this.ui.isLobbyVisible()) return;
    if (
      this.ui.isPauseMenuOpen() ||
      this.ui.isChatInputOpen() ||
      this.ui.isBuyMenuOpen() ||
      this.ui.isDebugPanelOpen()
    ) {
      return;
    }
    if (this.latestMatch?.phase === 'ended') return;
    this.syncOverlayState();
    this.controls.requestPointerLock();
  }

  private getLocalSnapshot(): PlayerSnapshot | null {
    if (!this.latestSnapshot || !this.selfId) return null;
    return this.latestSnapshot.players.find((p) => p.id === this.selfId) ?? null;
  }

  private getLocalListenerEyePos(): Vec3 {
    const localSnap = this.getLocalSnapshot();
    if (this.net.predictor.isInitialized() && localSnap?.alive) {
      const pos = this.net.predictor.getRenderPosition();
      const crouched = this.net.predictor.getState().crouched;
      return getEyePosition(pos, crouched);
    }
    if (localSnap) {
      return getEyePosition(
        { x: localSnap.x, y: localSnap.y, z: localSnap.z },
        localSnap.crouched,
      );
    }
    return { x: 0, y: 1.58, z: 0 };
  }

  private handleSnapshot(msg: Extract<ServerMessage, { type: 'snapshot' }>): void {
    if (!this.currentRoom) return;

    this.latestSnapshot = msg;
    this.latestMatch = msg.match;
    this.ensureMapLoaded(msg.match.mapId);

    if (msg.match.phase === 'ended' && !this.matchEndedShown) {
      this.showMatchEndOverlay(msg.match);
    } else if (msg.match.phase === 'playing' && this.matchEndedShown) {
      this.matchEndedShown = false;
      this.ui.hideMatchEnd();
      this.syncOverlayState();
    }

    const localSnap = this.getLocalSnapshot();
    if (!localSnap || !this.currentMap) return;

    this.net.predictor.setPhysicsMode(this.currentRoom.mode === 'bomb');

    // Reset predictor and face spawn yaw on first spawn or death -> alive respawn
    if (!this.net.predictor.isInitialized() || (!this.prevAlive && localSnap.alive)) {
      this.net.predictor.reset(localSnap);
      this.controls.setLookAngles(localSnap.yaw, localSnap.pitch);
      this.controls.setScoped(false);
      this.controls.setTouchCrouch(false);
      this.recoilBloom = 0;
      if (localSnap.alive) {
        this.spawnProtectUntilMs = performance.now() + SPAWN_PROTECTION_UI_MS;
        this.clearTacticalReplayState();
      }
    } else {
      this.net.predictor.reconcile(localSnap, this.currentMap);
    }

    // Reload rising edge sound
    if (!this.wasReloading && localSnap.reloading) {
      this.audio.playReload(localSnap.weaponId);
    }

    // Keep controller slot & scope aligned with server (ignoring stale pre-ack snapshots)
    const weaponDef = getEffectiveWeapon(localSnap.weaponId, this.currentRoom.mode);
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
      }
    }

    this.prevAlive = localSnap.alive;
    this.wasReloading = localSnap.reloading;
  }

  private handleGameEvent(event: GameEvent): void {
    if (!this.currentRoom) return;

    const listenerPos = this.getLocalListenerEyePos();
    const localSnap = this.getLocalSnapshot();

    switch (event.kind) {
      case 'shot': {
        const isLocal = event.shooterId === this.selfId;
        const dist = isLocal ? 0 : distance3D(listenerPos, event.origin);
        this.audio.playShot(event.weaponId, dist);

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

        if (isLocal) {
          this.spawnProtectUntilMs = 0;
          this.scene.triggerLocalFire(event.weaponId);

          const w = getEffectiveWeapon(event.weaponId, this.currentRoom.mode);
          if (w.kind === 'hitscan') {
            this.recoilBloom = Math.min(0.085, this.recoilBloom + w.recoilPitch * 0.75);
            if (typeof event.recoilPitch === 'number' && typeof event.recoilYaw === 'number') {
              // Bomb mode: server sent the authoritative CS recoil kick for this shot
              this.controls.applyRecoil(event.recoilPitch, event.recoilYaw);
              this.localRecoilTrack.accumPitchDeg += event.recoilPitch / (Math.PI / 180);
              this.localRecoilTrack.accumYawDeg += event.recoilYaw / (Math.PI / 180);
              this.localRecoilTrack.shotIndex += 1;
              this.localRecoilTrack.idleSec = 0;
              this.localRecoilTrack.recovering = false;
              this.localRecoilTrack.recoveredPitchDeg = 0;
              this.localRecoilTrack.recoveredYawDeg = 0;
            } else {
              const yawKick = (Math.random() - 0.5) * 2 * w.recoilYaw * 0.55;
              this.controls.applyRecoil(w.recoilPitch * 0.6, yawKick);
            }
            const shake =
              event.weaponId === 'awp'
                ? 0.42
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
          const isEnemy =
            this.currentRoom.mode === 'ffa' ||
            (shooterSnap && localSnap && shooterSnap.team !== localSnap.team);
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
        }
        if (event.victimId === this.selfId) {
          this.controls.setScoped(false);
          this.controls.resetTouchInputs();
          this.ui.resetTouchInputs();
          this.spawnProtectUntilMs = 0;
          if (this.currentRoom.mode === 'bomb' && this.latestMatch?.phase === 'playing') {
            this.startKillReplay(performance.now());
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
          this.spawnProtectUntilMs = performance.now() + SPAWN_PROTECTION_UI_MS;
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
        this.audio.playGrenadeBounce(dist);
        break;
      }

      case 'grenade_explode': {
        this.scene.spawnExplosion(event.point, event.grenadeKind);
        const dist = distance3D(listenerPos, event.point);
        if (event.grenadeKind === 'he') {
          this.audio.playExplosion(dist);
          if (dist < 18) {
            this.scene.addScreenShake(clamp((1 - dist / 18) * 0.9, 0.08, 0.9));
          }
        } else if (event.grenadeKind === 'smoke' || event.grenadeKind === 'molotov' || event.grenadeKind === 'incendiary') {
          this.audio.playExplosion(dist * 1.4);
          if (dist < 12) {
            this.scene.addScreenShake(clamp((1 - dist / 12) * 0.35, 0.04, 0.35));
          }
        } else if (event.grenadeKind === 'decoy') {
          this.audio.playFlashbang(0.25, dist);
        } else {
          // Defer unblinded pop briefly so a simultaneous flash_blind event owns the full pop + tinnitus
          this.clearPendingFlashPop();
          this.pendingFlashPopTimer = window.setTimeout(() => {
            this.pendingFlashPopTimer = null;
            this.audio.playFlashbang(0, dist);
          }, 24);
        }
        break;
      }

      case 'flash_blind': {
        if (event.victimId === this.selfId) {
          this.clearPendingFlashPop();
          this.ui.triggerFlash(event.intensity, event.durationSec);
          this.audio.playFlashbang(event.intensity, 0);
        }
        break;
      }

      case 'round_start': {
        this.clearTacticalReplayState();
        this.localRecoilTrack = createRecoilTrack();
        this.localPoseHistory = [];
        break;
      }

      case 'round_end': {
        const teamLabel = event.winner === 'ct' ? 'CT' : 'T';
        const reasonNames: Record<string, string> = {
          elimination: '全歼对手',
          bomb_exploded: '炸弹引爆',
          bomb_defused: '成功拆弹',
          time_expired: '时间耗尽',
        };
        this.ui.showToast(
          `第 ${event.roundNumber} 回合结束 · ${teamLabel} 胜（${reasonNames[event.reason] ?? event.reason}）`,
          event.winner === 'ct' ? 'info' : 'warning',
          3000,
        );
        break;
      }

      case 'bomb_planted': {
        this.ui.showToast(`炸弹已安放于 ${event.site} 点！40 秒后引爆`, 'error', 3200);
        this.audio.playGrenadeBounce(0);
        break;
      }

      case 'bomb_defused': {
        this.ui.showToast('炸弹已拆除！', 'success', 3000);
        break;
      }

      case 'bomb_exploded': {
        const dist = distance3D(listenerPos, event.pos);
        this.scene.spawnExplosion(event.pos, 'he');
        this.audio.playExplosion(dist);
        this.scene.addScreenShake(clamp((1 - dist / (event.radius * 2)) * 1.0, 0.12, 1.0));
        this.ui.showToast('炸弹引爆！', 'error', 3000);
        break;
      }

      case 'bomb_dropped': {
        this.ui.showToast('炸弹已掉落！', 'warning', 2200);
        break;
      }

      case 'bomb_pickup': {
        if (event.playerId === this.selfId) {
          this.ui.showToast('你捡起了炸弹 (C4)', 'info', 2200);
        }
        break;
      }

      case 'match_start': {
        this.ensureMapLoaded(event.mapId);
        this.scene.clearMatchEntities();
        this.matchEndedShown = false;
        this.resetTacticalClientState();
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
          timeRemainingSec: 0,
          scoreLimit: this.currentRoom.scoreLimit,
          scores: this.latestMatch?.scores ?? { ct: 0, t: 0 },
          winner: event.winner,
          winnerPlayerId: event.winnerPlayerId,
          winnerPlayerName: event.winnerPlayerName,
        });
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

  private isBombMode(): boolean {
    return this.currentRoom?.mode === 'bomb';
  }

  private resetTacticalClientState(): void {
    this.localPoseHistory = [];
    this.lastPoseSampleMs = 0;
    this.clearTacticalReplayState();
    this.localRecoilTrack = createRecoilTrack();
    this.prevSpectatorJump = false;
    this.prevSpectatorFire = false;
  }

  private clearTacticalReplayState(): void {
    this.replayActive = false;
    this.replayFrames = [];
    this.replayStartMs = 0;
    this.spectateTargetId = null;
    this.spectateCycleRequested = false;
  }

  private startKillReplay(nowMs: number): void {
    if (!this.isBombMode()) return;
    const frames = this.localPoseHistory.filter((f) => f.t >= nowMs - REPLAY_WINDOW_MS);
    if (frames.length >= 2) {
      this.replayFrames = frames.map((f) => ({ ...f }));
      this.replayStartMs = nowMs;
      this.replayActive = true;
    }
    this.spectateTargetId = null;
    this.spectateCycleRequested = false;
  }

  private recordPoseSample(nowMs: number, pos: Vec3, yaw: number, pitch: number, crouched: boolean): void {
    if (nowMs - this.lastPoseSampleMs < POSE_SAMPLE_INTERVAL_MS) return;
    this.lastPoseSampleMs = nowMs;
    this.localPoseHistory.push({
      t: nowMs,
      x: pos.x,
      y: pos.y,
      z: pos.z,
      yaw,
      pitch,
      crouched,
    });
    const cutoff = nowMs - REPLAY_WINDOW_MS - 100;
    while (this.localPoseHistory.length > 0 && this.localPoseHistory[0].t < cutoff) {
      this.localPoseHistory.shift();
    }
  }

  private sampleReplayPose(nowMs: number): PoseSample | null {
    if (!this.replayActive || this.replayFrames.length < 2) return null;
    const first = this.replayFrames[0];
    const last = this.replayFrames[this.replayFrames.length - 1];
    const duration = last.t - first.t;
    const elapsed = nowMs - this.replayStartMs;
    if (elapsed >= duration) {
      this.replayActive = false;
      this.replayFrames = [];
      return null;
    }
    const targetT = first.t + elapsed;
    for (let i = 0; i < this.replayFrames.length - 1; i++) {
      const a = this.replayFrames[i];
      const b = this.replayFrames[i + 1];
      if (targetT >= a.t && targetT <= b.t) {
        const span = b.t - a.t;
        const alpha = span > 1e-3 ? (targetT - a.t) / span : 1;
        return {
          t: targetT,
          x: a.x + (b.x - a.x) * alpha,
          y: a.y + (b.y - a.y) * alpha,
          z: a.z + (b.z - a.z) * alpha,
          yaw: lerpAngle(a.yaw, b.yaw, alpha),
          pitch: a.pitch + (b.pitch - a.pitch) * alpha,
          crouched: alpha < 0.5 ? a.crouched : b.crouched,
        };
      }
    }
    return last;
  }

  private pickSpectatePose(
    localSnap: PlayerSnapshot | null,
    remotePlayers: InterpolatedPlayerState[],
    localTeam: Team,
  ): { pos: Vec3; yaw: number; pitch: number; crouched: boolean; name: string } | null {
    const candidates = remotePlayers.filter((p) => p.alive && p.team === localTeam);
    if (candidates.length === 0) {
      this.spectateTargetId = null;
      return null;
    }
    let idx = candidates.findIndex((p) => p.id === this.spectateTargetId);
    if (idx < 0) {
      idx = 0;
    } else if (this.spectateCycleRequested) {
      idx = (idx + 1) % candidates.length;
    }
    this.spectateCycleRequested = false;
    const target = candidates[idx];
    this.spectateTargetId = target.id;
    if (!localSnap) return null;
    return {
      pos: { x: target.x, y: target.y, z: target.z },
      yaw: target.yaw,
      pitch: target.pitch,
      crouched: target.crouched,
      name: target.name,
    };
  }

  private stepFixedSimulation(localSnap: PlayerSnapshot | null): void {
    if (!this.currentRoom || !this.currentMap || !this.net.isConnected()) return;

    const packet = this.controls.sampleInput(FIXED_SIM_DT);
    const isPlaying = this.latestMatch?.phase === 'playing';
    const isAlive = Boolean(localSnap?.alive);
    const bombPhase =
      this.latestMatch?.mode === 'bomb' ? this.latestMatch.bomb?.roundPhase : undefined;
    const frozenByBuyPhase =
      bombPhase === 'warmup' || bombPhase === 'buy' || bombPhase === 'round_end';
    const canAct = isPlaying && isAlive && !frozenByBuyPhase;

    // Bomb mode: dead players can cycle spectator targets with click / Space
    if (this.isBombMode() && isPlaying && !isAlive && !this.replayActive) {
      if ((packet.jump && !this.prevSpectatorJump) || (packet.fire && !this.prevSpectatorFire)) {
        this.spectateCycleRequested = true;
      }
      this.prevSpectatorJump = packet.jump;
      this.prevSpectatorFire = packet.fire;
    }

    if (!canAct) {
      // Send neutral input when dead / menu / buy-phase so server keeps state clean
      if (isPlaying) {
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
          interact: false,
        });
      }
      return;
    }

    const activeWeapon = getEffectiveWeapon(localSnap!.weaponId, this.currentRoom.mode);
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
        this.simAccumulator = Math.min(this.simAccumulator + dt, FIXED_SIM_DT * MAX_SIM_STEPS_PER_FRAME);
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

    const activeWeaponId = localSnap?.weaponId ?? this.ui.getLoadout().primary;
    const weaponDef = getEffectiveWeapon(activeWeaponId, this.currentRoom.mode);

    // Recoil recovery: undo 70% of accumulated recoil within 0.35s of stopping fire
    if (localSnap?.alive && !this.replayActive) {
      const rec = stepRecoilRecovery(this.localRecoilTrack, activeWeaponId, dt);
      if (rec.pitchDeg !== 0 || rec.yawDeg !== 0) {
        this.controls.applyRecoil(-rec.pitchDeg * (Math.PI / 180), -rec.yawDeg * (Math.PI / 180));
      }
    }

    let localPos: Vec3 = { x: 0, y: 0, z: 0 };
    let localYaw = this.controls.getYaw();
    let localPitch = this.controls.getPitch();
    let crouched = false;
    let onGround = true;
    let horizSpeed = 0;

    if (this.net.predictor.isInitialized() && localSnap?.alive) {
      localPos = this.net.predictor.getRenderPosition();
      const st = this.net.predictor.getState();
      crouched = st.crouched;
      onGround = st.onGround;
      horizSpeed = Math.hypot(st.vx, st.vz);
    } else if (localSnap) {
      localPos = { x: localSnap.x, y: localSnap.y, z: localSnap.z };
      localYaw = localSnap.yaw;
      localPitch = localSnap.pitch;
      crouched = localSnap.crouched;
      onGround = localSnap.onGround;
      horizSpeed = 0;
    }

    const bombMode = this.isBombMode();
    if (bombMode && localSnap?.alive && this.latestMatch?.phase === 'playing') {
      this.recordPoseSample(nowMs, localPos, localYaw, localPitch, crouched);
    }

    // Footstep sound when running on ground (silent while walking/crouching/scoped)
    if (localSnap?.alive && onGround && !crouched && horizSpeed > 3.55) {
      this.footstepDistAccum += horizSpeed * dt;
      if (this.footstepDistAccum >= FOOTSTEP_DISTANCE_M) {
        this.footstepDistAccum -= FOOTSTEP_DISTANCE_M;
        this.audio.playFootstep();
      }
    } else if (!onGround || horizSpeed < 1.0) {
      this.footstepDistAccum = Math.min(this.footstepDistAccum, FOOTSTEP_DISTANCE_M * 0.65);
    }

    const remotePlayers = this.net.getRemotePlayers(nowMs);

    // --- Bomb mode: death replay, then free first-person spectate of living teammates ---
    let replayOrSpectate = false;
    let spectateBadge: string | null = null;
    if (bombMode && localSnap && !localSnap.alive && this.latestMatch?.phase === 'playing') {
      const replayPose = this.sampleReplayPose(nowMs);
      if (replayPose) {
        replayOrSpectate = true;
        spectateBadge = '击杀回放 · 死亡前 3 秒';
        localPos = { x: replayPose.x, y: replayPose.y, z: replayPose.z };
        localYaw = replayPose.yaw;
        localPitch = replayPose.pitch;
        crouched = replayPose.crouched;
        onGround = true;
        horizSpeed = 0;
      } else {
        const spec = this.pickSpectatePose(localSnap, remotePlayers, localSnap.team);
        if (spec) {
          replayOrSpectate = true;
          spectateBadge = `观战：${spec.name} · 点击 / Space 切换队友`;
          localPos = spec.pos;
          localYaw = spec.yaw;
          localPitch = spec.pitch;
          crouched = spec.crouched;
          onGround = true;
          horizSpeed = 0;
        }
      }
    } else if (!bombMode || localSnap?.alive) {
      this.clearTacticalReplayState();
    }
    this.ui.setSpectateBadge(spectateBadge);

    const isScoped = Boolean(
      localSnap?.alive &&
        !replayOrSpectate &&
        this.controls.isScoped() &&
        weaponDef.canScope &&
        !localSnap.reloading,
    );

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

    // Reload progress [0..1]
    const reloadDuration = weaponDef.reloadTimeSec > 0 ? weaponDef.reloadTimeSec : 1;
    const reloadProgress = localSnap?.reloading
      ? clamp(1 - localSnap.reloadRemainingSec / reloadDuration, 0, 1)
      : 0;

    // Update 3D camera, viewmodel, remote players, grenades & render
    this.scene.updateLocalCamera(
      localPos,
      localYaw,
      localPitch,
      crouched,
      isScoped,
      weaponDef.scopeFov,
      dt,
    );

    this.scene.updateViewmodel(
      activeWeaponId,
      localSnap?.team ?? 'ct',
      horizSpeed,
      onGround,
      isScoped,
      Boolean(localSnap?.reloading),
      reloadProgress,
      Boolean(localSnap?.alive) && !replayOrSpectate,
      dt,
      localSnap?.knifeSkin,
    );

    this.scene.syncRemotePlayers(
      remotePlayers,
      localSnap?.team ?? 'ffa',
      this.currentRoom.mode,
      dt,
    );

    const grenades = this.net.getInterpolatedGrenades(nowMs);
    this.scene.syncGrenades(grenades);

    this.scene.render(dt);

    // Update HUD & live scoreboard (keep HUD scope synchronized with local camera/viewmodel without snapshot lag)
    const spawnProtected = Boolean(localSnap?.alive && nowMs < this.spawnProtectUntilMs);
    const hudLocalPlayer = localSnap ? { ...localSnap, scoped: isScoped } : null;
    this.ui.updateHud({
      match: this.latestMatch,
      localPlayer: hudLocalPlayer,
      players: this.latestSnapshot?.players ?? [],
      localPos,
      localYaw,
      spread,
      loadout: this.ui.getLoadout(),
      spawnProtected,
      pingMs: this.net.getRttMs(),
      dt,
    });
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
