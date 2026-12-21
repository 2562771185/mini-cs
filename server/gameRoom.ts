import { getMap, isMapId } from '../shared/maps';
import type { MapDef, MapId, SpawnPoint, Vec3 } from '../shared/maps';
import {
  BASE_SPEED,
  clampPitch,
  getEyePosition,
  getLookDirection,
  getPlayerHeight,
  hasLineOfSight,
  normalizeYaw,
  raycastMap,
  raycastPlayers,
  stepGrenade,
  stepPlayerPhysics,
} from '../shared/physics';
import type { PlayerHitTarget, PlayerPhysicsState } from '../shared/physics';
import {
  DEFAULT_SNAPSHOT_RATE,
  DEFAULT_TICK_RATE,
  MAX_PLAYER_HP,
} from '../shared/protocol';
import type {
  GameEvent,
  GameMode,
  GrenadeSnapshot,
  InputPacket,
  Loadout,
  MatchPhase,
  MatchState,
  PlayerSnapshot,
  RoomDetail,
  RoomPlayerInfo,
  RoomSummary,
  ServerMessage,
  Team,
} from '../shared/protocol';
import {
  WEAPONS,
  getDefaultLoadoutForTeam,
  getFireIntervalSec,
  getWeaponBySlot,
  isPrimaryWeapon,
  isSecondaryWeapon,
} from '../shared/weapons';
import type { GrenadeWeaponId, WeaponId, WeaponSlot } from '../shared/weapons';

export interface ClientConnection {
  id: string;
  name: string;
  pingMs: number;
  roomId: string | null;
  send(msg: ServerMessage): void;
}

export interface GameRoomConfig {
  id: string;
  name: string;
  mapId: MapId;
  mode: GameMode;
  maxPlayers: number;
  scoreLimit: number;
  timeLimitSec: number;
  persistent?: boolean;
  respawnDelaySec?: number;
  spawnProtectionSec?: number;
  matchEndDelaySec?: number;
  tickRate?: number;
  snapshotRate?: number;
  onSummaryChange?: () => void;
}

interface WeaponAmmoState {
  mag: number;
  reserve: number;
}

interface RoomPlayer {
  client: ClientConnection;
  team: Team;
  loadout: Loadout;
  pendingLoadout: Loadout | null;
  physics: PlayerPhysicsState;
  hp: number;
  alive: boolean;
  respawnTimerSec: number;
  spawnProtectionSec: number;
  activeSlot: WeaponSlot;
  lastWeaponSlot: 1 | 2 | 3;
  primaryAmmo: WeaponAmmoState;
  secondaryAmmo: WeaponAmmoState;
  reloading: boolean;
  reloadRemainingSec: number;
  scoped: boolean;
  hasHe: boolean;
  hasFlash: boolean;
  flashBlindSec: number;
  recoilBloom: number;
  fireCooldowns: Map<WeaponId, number>;
  prevFireHeld: boolean;
  kills: number;
  deaths: number;
  headshots: number;
  inputQueue: InputPacket[];
  highestReceivedSeq: number;
  lastProcessedInputSeq: number;
  inputTimeBudgetSec: number;
  ticksSinceLastInput: number;
}

interface ActiveGrenade {
  id: string;
  ownerId: string;
  team: Team;
  kind: GrenadeWeaponId;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  fuseRemainingSec: number;
}

const DEFAULT_ROOM_RESPAWN_DELAY_SEC = 2.5;
const DEFAULT_ROOM_SPAWN_PROTECTION_SEC = 1.5;
const DEFAULT_MATCH_END_DELAY_SEC = 8.0;
const MAX_INPUT_DT = 0.1;
const MAX_INPUT_QUEUE_SIZE = 30;
const MAX_INPUT_BUDGET_SEC = 0.35;
const INITIAL_INPUT_BUDGET_SEC = 0.25;
const IDLE_PHYSICS_THRESHOLD_TICKS = 4;
const MAX_FRAME_ACCUM_SEC = 0.1;
const MAX_CHAT_LENGTH = 200;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function normalize3(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len < 1e-8) return { x: 0, y: 0, z: -1 };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function applySpread(dir: Vec3, spreadRad: number): Vec3 {
  if (spreadRad <= 1e-6) return dir;

  // Build an orthonormal basis (right, up) perpendicular to dir
  const upRef: Vec3 = Math.abs(dir.y) < 0.99 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const right = normalize3({
    x: dir.y * upRef.z - dir.z * upRef.y,
    y: dir.z * upRef.x - dir.x * upRef.z,
    z: dir.x * upRef.y - dir.y * upRef.x,
  });
  const up: Vec3 = {
    x: right.y * dir.z - right.z * dir.y,
    y: right.z * dir.x - right.x * dir.z,
    z: right.x * dir.y - right.y * dir.x,
  };

  const r = Math.sqrt(Math.random()) * spreadRad;
  const theta = Math.random() * Math.PI * 2;
  const rx = r * Math.cos(theta);
  const ry = r * Math.sin(theta);

  return normalize3({
    x: dir.x + right.x * rx + up.x * ry,
    y: dir.y + right.y * rx + up.y * ry,
    z: dir.z + right.z * rx + up.z * ry,
  });
}

function createAmmoForWeapon(weaponId: WeaponId): WeaponAmmoState {
  const def = WEAPONS[weaponId];
  return {
    mag: def.magSize,
    reserve: def.reserveAmmo,
  };
}

export class GameRoom {
  public readonly id: string;
  public name: string;
  public mapId: MapId;
  public mode: GameMode;
  public readonly maxPlayers: number;
  public scoreLimit: number;
  public timeLimitSec: number;
  public readonly persistent: boolean;

  private map: MapDef;
  private hostId = '';
  private phase: MatchPhase = 'lobby';
  private timeRemainingSec: number;
  private scores: { ct: number; t: number } = { ct: 0, t: 0 };
  private winner: Team | 'draw' | null = null;
  private winnerPlayerId: string | null = null;
  private winnerPlayerName: string | null = null;
  private matchEndCountdownSec = 0;

  private readonly respawnDelaySec: number;
  private readonly spawnProtectionSec: number;
  private readonly matchEndDelaySec: number;
  private readonly tickRate: number;
  private readonly fixedDt: number;
  private readonly snapshotIntervalTicks: number;
  private readonly onSummaryChange?: () => void;

  private readonly players = new Map<string, RoomPlayer>();
  private grenades: ActiveGrenade[] = [];
  private grenadeSeq = 0;

  private tickNumber = 0;
  private loopTimer: NodeJS.Timeout | null = null;
  private lastLoopMs = 0;
  private accumulatorSec = 0;
  private destroyed = false;

  constructor(config: GameRoomConfig) {
    this.id = config.id;
    this.name = config.name;
    this.mapId = config.mapId;
    this.map = getMap(config.mapId);
    this.mode = config.mode;
    this.maxPlayers = config.maxPlayers;
    this.scoreLimit = config.scoreLimit;
    this.timeLimitSec = config.timeLimitSec;
    this.timeRemainingSec = config.timeLimitSec;
    this.persistent = Boolean(config.persistent);
    this.respawnDelaySec = config.respawnDelaySec ?? DEFAULT_ROOM_RESPAWN_DELAY_SEC;
    this.spawnProtectionSec = config.spawnProtectionSec ?? DEFAULT_ROOM_SPAWN_PROTECTION_SEC;
    this.matchEndDelaySec = config.matchEndDelaySec ?? DEFAULT_MATCH_END_DELAY_SEC;
    this.tickRate = config.tickRate ?? DEFAULT_TICK_RATE;
    this.fixedDt = 1 / this.tickRate;
    const snapshotRate = config.snapshotRate ?? DEFAULT_SNAPSHOT_RATE;
    this.snapshotIntervalTicks = Math.max(1, Math.round(this.tickRate / snapshotRate));
    this.onSummaryChange = config.onSummaryChange;
  }

  public get playerCount(): number {
    return this.players.size;
  }

  public getHostId(): string {
    return this.hostId;
  }

  public getPhase(): MatchPhase {
    return this.phase;
  }

  public getSummary(): RoomSummary {
    return {
      id: this.id,
      name: this.name,
      mapId: this.mapId,
      mode: this.mode,
      phase: this.phase,
      playerCount: this.players.size,
      maxPlayers: this.maxPlayers,
      scoreLimit: this.scoreLimit,
      timeLimitSec: this.timeLimitSec,
      hostId: this.hostId,
    };
  }

  public getDetail(): RoomDetail {
    const players: RoomPlayerInfo[] = [];
    for (const p of this.players.values()) {
      players.push({
        id: p.client.id,
        name: p.client.name,
        team: p.team,
        loadout: p.pendingLoadout ? { ...p.pendingLoadout } : { ...p.loadout },
        kills: p.kills,
        deaths: p.deaths,
        pingMs: p.client.pingMs,
        isHost: p.client.id === this.hostId,
      });
    }
    return {
      ...this.getSummary(),
      players,
    };
  }

  public getMatchState(): MatchState {
    return {
      phase: this.phase,
      mode: this.mode,
      mapId: this.mapId,
      timeRemainingSec: Math.max(0, Number(this.timeRemainingSec.toFixed(2))),
      scoreLimit: this.scoreLimit,
      scores: { ct: this.scores.ct, t: this.scores.t },
      winner: this.winner,
      winnerPlayerId: this.winnerPlayerId,
      winnerPlayerName: this.winnerPlayerName,
    };
  }

  public addPlayer(client: ClientConnection, requestedTeam?: Team): boolean {
    if (this.destroyed || this.players.size >= this.maxPlayers) {
      return false;
    }
    if (this.players.has(client.id)) {
      client.send({ type: 'room_joined', room: this.getDetail(), selfId: client.id });
      return true;
    }

    const wasEmpty = this.players.size === 0;
    if (!this.hostId) {
      this.hostId = client.id;
    }

    const team = this.chooseTeamOnJoin(requestedTeam);
    const defaultLoadout = getDefaultLoadoutForTeam(team);

    const player: RoomPlayer = {
      client,
      team,
      loadout: { ...defaultLoadout },
      pendingLoadout: null,
      physics: {
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        yaw: 0,
        pitch: 0,
        onGround: true,
        crouched: false,
      },
      hp: MAX_PLAYER_HP,
      alive: true,
      respawnTimerSec: 0,
      spawnProtectionSec: this.spawnProtectionSec,
      activeSlot: 1,
      lastWeaponSlot: 1,
      primaryAmmo: createAmmoForWeapon(defaultLoadout.primary),
      secondaryAmmo: createAmmoForWeapon(defaultLoadout.secondary),
      reloading: false,
      reloadRemainingSec: 0,
      scoped: false,
      hasHe: true,
      hasFlash: true,
      flashBlindSec: 0,
      recoilBloom: 0,
      fireCooldowns: new Map(),
      prevFireHeld: false,
      kills: 0,
      deaths: 0,
      headshots: 0,
      inputQueue: [],
      highestReceivedSeq: 0,
      lastProcessedInputSeq: 0,
      inputTimeBudgetSec: INITIAL_INPUT_BUDGET_SEC,
      ticksSinceLastInput: 0,
    };

    // Instant drop-in: ensure match is active as soon as a player enters
    let startedMatch = false;
    if (wasEmpty || this.phase === 'lobby') {
      this.phase = 'playing';
      this.timeRemainingSec = this.timeLimitSec;
      this.scores = { ct: 0, t: 0 };
      this.winner = null;
      this.winnerPlayerId = null;
      this.winnerPlayerName = null;
      this.matchEndCountdownSec = 0;
      this.grenades = [];
      startedMatch = true;
    }

    this.players.set(client.id, player);
    client.roomId = this.id;

    // Spawn player immediately at safe spawn point
    this.spawnPlayer(player, false);

    // Send room_joined to joining client, room_updated to everyone else
    const detail = this.getDetail();
    client.send({ type: 'room_joined', room: detail, selfId: client.id });
    for (const other of this.players.values()) {
      if (other.client.id !== client.id) {
        other.client.send({ type: 'room_updated', room: detail });
      }
    }

    if (startedMatch) {
      this.broadcastEvent({ kind: 'match_start', mapId: this.mapId, mode: this.mode });
    }

    this.broadcastEvent({
      kind: 'respawn',
      playerId: player.client.id,
      x: player.physics.x,
      y: player.physics.y,
      z: player.physics.z,
      yaw: player.physics.yaw,
    });

    client.send({ type: 'match_state', match: this.getMatchState() });
    this.broadcastSnapshot();
    this.startLoop();
    this.onSummaryChange?.();
    return true;
  }

  public removePlayer(playerId: string): boolean {
    const player = this.players.get(playerId);
    if (!player) return false;

    this.players.delete(playerId);
    player.client.roomId = null;

    if (this.players.size === 0) {
      if (this.persistent) {
        this.resetWhenEmpty();
      } else {
        this.stopLoop();
        this.hostId = '';
      }
      this.onSummaryChange?.();
      return true;
    }

    if (this.hostId === playerId) {
      const next = this.players.values().next().value as RoomPlayer | undefined;
      this.hostId = next ? next.client.id : '';
    }

    this.broadcastRoomUpdated();
    this.broadcastSnapshot();
    this.onSummaryChange?.();
    return true;
  }

  public resetWhenEmpty(): void {
    this.stopLoop();
    this.hostId = '';
    this.phase = 'lobby';
    this.timeRemainingSec = this.timeLimitSec;
    this.scores = { ct: 0, t: 0 };
    this.winner = null;
    this.winnerPlayerId = null;
    this.winnerPlayerName = null;
    this.matchEndCountdownSec = 0;
    this.grenades = [];
    this.tickNumber = 0;
  }

  public handlePlayerNameChanged(playerId: string): void {
    if (!this.players.has(playerId)) return;
    this.broadcastRoomUpdated();
  }

  public handleSelectTeam(playerId: string, requestedTeam: Team): void {
    const player = this.players.get(playerId);
    if (!player) return;

    if (this.mode === 'ffa') {
      if (requestedTeam !== 'ffa') {
        player.client.send({
          type: 'error',
          code: 'INVALID_TEAM',
          message: 'Free-For-All mode does not use CT/T teams.',
        });
      }
      return;
    }

    if (requestedTeam !== 'ct' && requestedTeam !== 't') {
      player.client.send({
        type: 'error',
        code: 'INVALID_TEAM',
        message: 'Team must be "ct" or "t" in TDM mode.',
      });
      return;
    }

    if (player.team === requestedTeam) {
      return;
    }

    // Prevent severe stacking in larger rooms while still allowing small-group team switches
    const { ct, t } = this.countTeams(playerId);
    const targetCount = requestedTeam === 'ct' ? ct : t;
    const otherCount = requestedTeam === 'ct' ? t : ct;
    if (this.players.size >= 4 && targetCount - otherCount >= 2) {
      player.client.send({
        type: 'error',
        code: 'TEAM_FULL',
        message: 'Target team already has too many players.',
      });
      return;
    }

    player.team = requestedTeam;
    this.spawnPlayer(player, true);
    this.broadcastRoomUpdated();
    this.broadcastSnapshot();
  }

  public handleSelectLoadout(playerId: string, loadout: Loadout): void {
    const player = this.players.get(playerId);
    if (!player) return;

    if (!isPrimaryWeapon(loadout.primary) || !isSecondaryWeapon(loadout.secondary)) {
      player.client.send({
        type: 'error',
        code: 'INVALID_LOADOUT',
        message: 'Invalid primary or secondary weapon selection.',
      });
      return;
    }

    const nextLoadout: Loadout = {
      primary: loadout.primary,
      secondary: loadout.secondary,
    };

    const applyImmediately = !player.alive || player.spawnProtectionSec > 0;
    if (applyImmediately) {
      this.applyLoadoutToPlayer(player, nextLoadout);
      player.pendingLoadout = null;
      this.broadcastRoomUpdated();
      this.broadcastSnapshot();
    } else {
      player.pendingLoadout = nextLoadout;
      this.broadcastRoomUpdated();
    }
  }

  public handleUpdateSettings(
    playerId: string,
    settings: {
      mapId?: MapId;
      mode?: GameMode;
      scoreLimit?: number;
      timeLimitSec?: number;
    },
  ): void {
    const player = this.players.get(playerId);
    if (!player) return;

    if (this.hostId && playerId !== this.hostId) {
      player.client.send({
        type: 'error',
        code: 'NOT_HOST',
        message: 'Only the room host can update room settings.',
      });
      return;
    }

    if (settings.mapId !== undefined && !isMapId(settings.mapId)) {
      player.client.send({
        type: 'error',
        code: 'INVALID_MAP',
        message: 'Unknown mapId.',
      });
      return;
    }

    if (settings.mode !== undefined && settings.mode !== 'tdm' && settings.mode !== 'ffa') {
      player.client.send({
        type: 'error',
        code: 'INVALID_MODE',
        message: 'Invalid game mode.',
      });
      return;
    }

    if (
      settings.scoreLimit !== undefined &&
      (!Number.isFinite(settings.scoreLimit) || settings.scoreLimit < 1 || settings.scoreLimit > 200)
    ) {
      player.client.send({
        type: 'error',
        code: 'INVALID_ROOM_SETTINGS',
        message: 'scoreLimit must be between 1 and 200.',
      });
      return;
    }

    if (
      settings.timeLimitSec !== undefined &&
      (!Number.isFinite(settings.timeLimitSec) ||
        settings.timeLimitSec < 30 ||
        settings.timeLimitSec > 3600)
    ) {
      player.client.send({
        type: 'error',
        code: 'INVALID_ROOM_SETTINGS',
        message: 'timeLimitSec must be between 30 and 3600.',
      });
      return;
    }

    const mapChanged = settings.mapId !== undefined && settings.mapId !== this.mapId;
    const modeChanged = settings.mode !== undefined && settings.mode !== this.mode;

    if (settings.mapId !== undefined) {
      this.mapId = settings.mapId;
      this.map = getMap(this.mapId);
    }
    if (settings.mode !== undefined) {
      this.mode = settings.mode;
    }
    if (settings.scoreLimit !== undefined) {
      this.scoreLimit = Math.floor(settings.scoreLimit);
    }
    if (settings.timeLimitSec !== undefined) {
      this.timeLimitSec = Math.floor(settings.timeLimitSec);
      if (this.phase === 'playing') {
        this.timeRemainingSec = Math.min(this.timeRemainingSec, this.timeLimitSec);
      }
    }

    if (modeChanged) {
      this.reassignTeamsForMode();
    }

    if (mapChanged || modeChanged) {
      this.resetMatch();
    } else {
      this.broadcastRoomUpdated();
      this.broadcastMatchState();
      this.checkWinCondition();
    }

    this.onSummaryChange?.();
  }

  public handleStartMatch(playerId: string): void {
    const player = this.players.get(playerId);
    if (!player) return;

    if (this.hostId && playerId !== this.hostId) {
      player.client.send({
        type: 'error',
        code: 'NOT_HOST',
        message: 'Only the room host can start the match.',
      });
      return;
    }

    if (this.phase !== 'playing') {
      this.resetMatch();
    } else {
      this.broadcastMatchState();
    }
  }

  public handleRestartMatch(playerId: string): void {
    const player = this.players.get(playerId);
    if (!player) return;

    if (this.hostId && playerId !== this.hostId) {
      player.client.send({
        type: 'error',
        code: 'NOT_HOST',
        message: 'Only the room host can restart the match.',
      });
      return;
    }

    this.resetMatch();
  }

  public handleInput(playerId: string, packet: InputPacket): void {
    const player = this.players.get(playerId);
    if (!player) return;

    if (!Number.isFinite(packet.seq) || packet.seq <= player.highestReceivedSeq) {
      return;
    }
    player.highestReceivedSeq = packet.seq;

    if (player.inputQueue.length >= MAX_INPUT_QUEUE_SIZE) {
      player.inputQueue.shift();
    }
    player.inputQueue.push(packet);
  }

  public handleChat(playerId: string, rawText: string): void {
    const player = this.players.get(playerId);
    if (!player) return;

    const text = rawText.trim().slice(0, MAX_CHAT_LENGTH);
    if (!text) return;

    this.broadcast({
      type: 'chat',
      senderId: player.client.id,
      senderName: player.client.name,
      team: player.team,
      text,
      timestamp: Date.now(),
    });
  }

  /**
   * Positions a player deterministically (used by integration tests for controlled combat scenarios).
   */
  public setPlayerPose(
    playerId: string,
    x: number,
    y: number,
    z: number,
    yaw = 0,
    pitch = 0,
    options?: { clearSpawnProtection?: boolean; crouched?: boolean },
  ): boolean {
    const player = this.players.get(playerId);
    if (!player) return false;
    player.physics = {
      ...player.physics,
      x,
      y,
      z,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw: normalizeYaw(yaw),
      pitch: clampPitch(pitch),
      onGround: true,
      crouched: options?.crouched ?? false,
    };
    if (options?.clearSpawnProtection) {
      player.spawnProtectionSec = 0;
    }
    this.broadcastSnapshot();
    return true;
  }

  public getPlayerSnapshot(playerId: string): PlayerSnapshot | null {
    const p = this.players.get(playerId);
    return p ? this.buildPlayerSnapshot(p) : null;
  }

  public destroy(): void {
    this.destroyed = true;
    this.stopLoop();
    for (const p of this.players.values()) {
      p.client.roomId = null;
    }
    this.players.clear();
    this.grenades = [];
  }

  private startLoop(): void {
    if (this.loopTimer || this.destroyed) return;
    this.lastLoopMs = performance.now();
    this.accumulatorSec = 0;
    const intervalMs = Math.max(4, Math.floor(1000 / this.tickRate));
    this.loopTimer = setInterval(() => {
      const now = performance.now();
      const elapsedSec = Math.min(MAX_FRAME_ACCUM_SEC, Math.max(0, (now - this.lastLoopMs) / 1000));
      this.lastLoopMs = now;
      this.accumulatorSec += elapsedSec;

      while (this.accumulatorSec >= this.fixedDt) {
        this.stepTick(this.fixedDt);
        this.accumulatorSec -= this.fixedDt;
        if (this.destroyed || this.players.size === 0) {
          this.stopLoop();
          break;
        }
      }
    }, intervalMs);
  }

  private stopLoop(): void {
    if (this.loopTimer) {
      clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
  }

  private stepTick(dt: number): void {
    this.tickNumber += 1;

    if (this.phase === 'ended') {
      this.matchEndCountdownSec = Math.max(0, this.matchEndCountdownSec - dt);
      this.timeRemainingSec = this.matchEndCountdownSec;
      if (this.matchEndCountdownSec <= 0) {
        this.resetMatch();
        return;
      }
      // Keep consuming incoming seqs gently so clients don't stall, without movement/combat
      for (const p of this.players.values()) {
        while (p.inputQueue.length > 0) {
          const pkt = p.inputQueue.shift()!;
          p.lastProcessedInputSeq = pkt.seq;
        }
      }
      if (this.tickNumber % this.snapshotIntervalTicks === 0) {
        this.broadcastSnapshot();
      }
      return;
    }

    if (this.phase !== 'playing') {
      return;
    }

    // 1. Update player timers & process queued inputs
    for (const player of this.players.values()) {
      this.updatePlayerTimers(player, dt);
      this.processPlayerInputs(player, dt);
      if (this.phase !== 'playing') {
        // Match ended mid-tick via killLimit
        break;
      }
    }

    // 2. Step grenades (bounce & fuse detonation)
    if (this.phase === 'playing') {
      this.stepGrenades(dt);
    }

    // 3. Advance match clock
    if (this.phase === 'playing') {
      this.timeRemainingSec = Math.max(0, this.timeRemainingSec - dt);
      if (this.timeRemainingSec <= 0) {
        this.finishMatchByTimeLimit();
      }
    }

    // 4. Broadcast snapshot at target snapshot rate (20Hz default)
    if (this.tickNumber % this.snapshotIntervalTicks === 0) {
      this.broadcastSnapshot();
    }
  }

  private updatePlayerTimers(player: RoomPlayer, dt: number): void {
    player.inputTimeBudgetSec = Math.min(
      MAX_INPUT_BUDGET_SEC,
      player.inputTimeBudgetSec + dt * 1.15,
    );

    if (player.flashBlindSec > 0) {
      player.flashBlindSec = Math.max(0, player.flashBlindSec - dt);
    }

    if (player.recoilBloom > 0) {
      player.recoilBloom = Math.max(0, player.recoilBloom - 0.14 * dt);
    }

    for (const [wid, cd] of player.fireCooldowns.entries()) {
      const next = cd - dt;
      if (next <= 0) {
        player.fireCooldowns.delete(wid);
      } else {
        player.fireCooldowns.set(wid, next);
      }
    }

    if (!player.alive) {
      player.respawnTimerSec = Math.max(0, player.respawnTimerSec - dt);
      if (player.respawnTimerSec <= 0) {
        this.spawnPlayer(player, true);
        this.broadcastSnapshot();
      }
      return;
    }

    if (player.spawnProtectionSec > 0) {
      player.spawnProtectionSec = Math.max(0, player.spawnProtectionSec - dt);
    }

    if (player.reloading) {
      player.reloadRemainingSec = Math.max(0, player.reloadRemainingSec - dt);
      if (player.reloadRemainingSec <= 0) {
        this.completeReload(player);
      }
    }
  }

  private processPlayerInputs(player: RoomPlayer, tickDt: number): void {
    if (!player.alive) {
      while (player.inputQueue.length > 0) {
        const pkt = player.inputQueue.shift()!;
        player.lastProcessedInputSeq = pkt.seq;
      }
      return;
    }

    if (player.inputQueue.length === 0) {
      player.ticksSinceLastInput += 1;
      if (
        player.ticksSinceLastInput >= IDLE_PHYSICS_THRESHOLD_TICKS &&
        (!player.physics.onGround ||
          Math.abs(player.physics.vx) > 1e-4 ||
          Math.abs(player.physics.vz) > 1e-4)
      ) {
        const weapon = WEAPONS[this.getActiveWeaponId(player)];
        const speedMult =
          player.scoped && weapon.scopeMoveSpeedMult !== undefined
            ? weapon.scopeMoveSpeedMult
            : weapon.moveSpeedMult;
        player.physics = stepPlayerPhysics(
          player.physics,
          {
            forward: 0,
            right: 0,
            jump: false,
            crouch: player.physics.crouched,
            walk: false,
            yaw: player.physics.yaw,
            pitch: player.physics.pitch,
            speedMult,
          },
          tickDt,
          this.map,
        );
      }
      return;
    }

    player.ticksSinceLastInput = 0;

    // Process up to 6 queued inputs per tick to keep latency low without stalling
    let processed = 0;
    while (player.inputQueue.length > 0 && processed < 6 && player.alive && this.phase === 'playing') {
      const pkt = player.inputQueue.shift()!;
      processed += 1;

      // 1. Handle weapon slot switch first so movement speed & combat use the newly selected slot
      if (pkt.switchSlot >= 1 && pkt.switchSlot <= 5) {
        this.trySwitchSlot(player, pkt.switchSlot as WeaponSlot);
      }

      const activeWeaponId = this.getActiveWeaponId(player);
      const weapon = WEAPONS[activeWeaponId];
      const activeCooldown = player.fireCooldowns.get(activeWeaponId) ?? 0;

      // 2. Scope state (only valid on canScope weapons, outside reload & bolt cooldown)
      if (weapon.canScope && !player.reloading && activeCooldown <= 0) {
        player.scoped = Boolean(pkt.scope);
      } else if (!weapon.canScope || player.reloading) {
        player.scoped = false;
      }

      // 3. Movement physics with clamped dt and anti-speedhack budget
      const rawDt = Number.isFinite(pkt.dt) ? pkt.dt : tickDt;
      const clampedDt = clamp(rawDt, 0, Math.min(MAX_INPUT_DT, player.inputTimeBudgetSec));
      player.inputTimeBudgetSec = Math.max(0, player.inputTimeBudgetSec - clampedDt);

      const speedMult =
        player.scoped && weapon.scopeMoveSpeedMult !== undefined
          ? weapon.scopeMoveSpeedMult
          : weapon.moveSpeedMult;

      player.physics = stepPlayerPhysics(
        player.physics,
        {
          forward: clamp(pkt.forward, -1, 1),
          right: clamp(pkt.right, -1, 1),
          jump: Boolean(pkt.jump),
          crouch: Boolean(pkt.crouch),
          walk: Boolean(pkt.walk),
          yaw: Number.isFinite(pkt.yaw) ? pkt.yaw : player.physics.yaw,
          pitch: Number.isFinite(pkt.pitch) ? pkt.pitch : player.physics.pitch,
          speedMult,
        },
        clampedDt,
        this.map,
      );

      // 4. Manual reload
      if (pkt.reload) {
        this.tryStartReload(player);
      }

      // 5. Firing / melee / grenade throw
      const fireHeld = Boolean(pkt.fire);
      if (fireHeld) {
        const currentWeapon = WEAPONS[this.getActiveWeaponId(player)];
        const canTrigger = currentWeapon.automatic || !player.prevFireHeld;
        if (canTrigger) {
          this.tryFire(player);
        }
      }
      player.prevFireHeld = fireHeld;

      player.lastProcessedInputSeq = pkt.seq;
    }
  }

  private trySwitchSlot(player: RoomPlayer, slot: WeaponSlot): void {
    if (slot === player.activeSlot) return;
    if (slot === 4 && !player.hasHe) return;
    if (slot === 5 && !player.hasFlash) return;

    player.activeSlot = slot;
    if (slot === 1 || slot === 2 || slot === 3) {
      player.lastWeaponSlot = slot;
    }
    player.reloading = false;
    player.reloadRemainingSec = 0;
    player.scoped = false;
    player.prevFireHeld = false;
  }

  private getAmmoStateForActiveSlot(player: RoomPlayer): WeaponAmmoState | null {
    if (player.activeSlot === 1) return player.primaryAmmo;
    if (player.activeSlot === 2) return player.secondaryAmmo;
    return null;
  }

  private getActiveWeaponId(player: RoomPlayer): WeaponId {
    return getWeaponBySlot(player.loadout, player.activeSlot);
  }

  private tryStartReload(player: RoomPlayer): boolean {
    if (player.reloading) return false;
    const weaponId = this.getActiveWeaponId(player);
    const weapon = WEAPONS[weaponId];
    if (weapon.kind !== 'hitscan') return false;

    const ammo = this.getAmmoStateForActiveSlot(player);
    if (!ammo || ammo.mag >= weapon.magSize || ammo.reserve <= 0) return false;

    player.reloading = true;
    player.reloadRemainingSec = weapon.reloadTimeSec;
    player.scoped = false;
    return true;
  }

  private completeReload(player: RoomPlayer): void {
    player.reloading = false;
    player.reloadRemainingSec = 0;

    const weaponId = this.getActiveWeaponId(player);
    const weapon = WEAPONS[weaponId];
    const ammo = this.getAmmoStateForActiveSlot(player);
    if (!ammo || weapon.kind !== 'hitscan') return;

    const needed = Math.min(weapon.magSize - ammo.mag, ammo.reserve);
    ammo.mag += needed;
    ammo.reserve -= needed;
  }

  private tryFire(player: RoomPlayer): void {
    if (!player.alive || this.phase !== 'playing') return;

    const weaponId = this.getActiveWeaponId(player);
    const weapon = WEAPONS[weaponId];
    if (player.reloading) return;

    const cd = player.fireCooldowns.get(weaponId) ?? 0;
    if (cd > 0) return;

    if (weapon.kind === 'hitscan') {
      const ammo = this.getAmmoStateForActiveSlot(player);
      if (!ammo) return;
      if (ammo.mag <= 0) {
        // Auto-reload when firing empty mag
        this.tryStartReload(player);
        return;
      }

      // Cancel spawn protection immediately on firing
      player.spawnProtectionSec = 0;

      const wasScoped = player.scoped && weapon.canScope;
      ammo.mag -= 1;
      player.fireCooldowns.set(weaponId, getFireIntervalSec(weaponId));

      // Compute spread (base + moving + airborne + recoil bloom, scaled by crouch & scope)
      const horizSpeed = Math.hypot(player.physics.vx, player.physics.vz);
      const speedFrac = Math.min(1, horizSpeed / BASE_SPEED);
      let spread = weapon.baseSpread + weapon.moveSpread * speedFrac + player.recoilBloom;
      if (!player.physics.onGround) {
        spread += weapon.airSpread;
      }
      if (player.physics.crouched) {
        spread *= weapon.crouchSpreadMult;
      }
      if (wasScoped && weapon.scopeSpreadMult !== undefined) {
        spread *= weapon.scopeSpreadMult;
      }

      const origin = getEyePosition(player.physics, player.physics.crouched);
      const lookDir = getLookDirection(player.physics.yaw, player.physics.pitch);
      const shotDir = applySpread(lookDir, spread);

      // Update recoil bloom and unscope bolt-action weapons after shot
      player.recoilBloom = Math.min(0.08, player.recoilBloom + weapon.recoilPitch * 0.65);
      if (weapon.canScope) {
        player.scoped = false;
      }

      const worldHit = raycastMap(origin, shotDir, weapon.range, this.map);
      const maxPlayerDist = worldHit ? worldHit.distance : weapon.range;
      const targets = this.buildHostileTargets(player);
      const playerHit = raycastPlayers(origin, shotDir, maxPlayerDist, targets, player.client.id);

      if (playerHit) {
        const victim = this.players.get(playerHit.playerId);
        const headshot = playerHit.hitbox === 'head';
        this.broadcastEvent({
          kind: 'shot',
          shooterId: player.client.id,
          weaponId,
          origin,
          endPoint: playerHit.point,
          hitSurface: false,
          hitPlayerId: playerHit.playerId,
          headshot,
        });

        if (victim && victim.alive && victim.spawnProtectionSec <= 0) {
          const dmg = headshot ? weapon.headDamage : weapon.damage;
          this.applyDamage(player, victim, weaponId, dmg, headshot);
        }
      } else {
        const endPoint: Vec3 = worldHit
          ? worldHit.point
          : {
              x: origin.x + shotDir.x * weapon.range,
              y: origin.y + shotDir.y * weapon.range,
              z: origin.z + shotDir.z * weapon.range,
            };
        this.broadcastEvent({
          kind: 'shot',
          shooterId: player.client.id,
          weaponId,
          origin,
          endPoint,
          hitSurface: worldHit !== null,
          hitPlayerId: null,
          headshot: false,
        });
      }

      // Auto-reload when magazine hits 0 and reserve ammo remains
      if (ammo.mag <= 0 && ammo.reserve > 0 && player.alive) {
        this.tryStartReload(player);
      }
      return;
    }

    if (weapon.kind === 'melee') {
      player.spawnProtectionSec = 0;
      player.fireCooldowns.set(weaponId, getFireIntervalSec(weaponId));

      const origin = getEyePosition(player.physics, player.physics.crouched);
      const dir = getLookDirection(player.physics.yaw, player.physics.pitch);
      const worldHit = raycastMap(origin, dir, weapon.range, this.map);
      const maxDist = worldHit ? worldHit.distance : weapon.range;
      const targets = this.buildHostileTargets(player);
      const playerHit = raycastPlayers(origin, dir, maxDist, targets, player.client.id);

      if (playerHit) {
        const victim = this.players.get(playerHit.playerId);
        const headshot = playerHit.hitbox === 'head';
        this.broadcastEvent({
          kind: 'shot',
          shooterId: player.client.id,
          weaponId,
          origin,
          endPoint: playerHit.point,
          hitSurface: false,
          hitPlayerId: playerHit.playerId,
          headshot,
        });

        if (victim && victim.alive && victim.spawnProtectionSec <= 0) {
          const dmg = headshot ? weapon.headDamage : weapon.damage;
          this.applyDamage(player, victim, weaponId, dmg, headshot);
        }
      } else {
        const endPoint: Vec3 = worldHit
          ? worldHit.point
          : {
              x: origin.x + dir.x * weapon.range,
              y: origin.y + dir.y * weapon.range,
              z: origin.z + dir.z * weapon.range,
            };
        this.broadcastEvent({
          kind: 'shot',
          shooterId: player.client.id,
          weaponId,
          origin,
          endPoint,
          hitSurface: worldHit !== null,
          hitPlayerId: null,
          headshot: false,
        });
      }
      return;
    }

    if (weapon.kind === 'grenade' && weapon.grenadeType) {
      const gKind = weapon.grenadeType;
      if (gKind === 'he' && !player.hasHe) return;
      if (gKind === 'flash' && !player.hasFlash) return;

      player.spawnProtectionSec = 0;
      player.fireCooldowns.set(weaponId, getFireIntervalSec(weaponId));

      if (gKind === 'he') {
        player.hasHe = false;
      } else {
        player.hasFlash = false;
      }

      const eye = getEyePosition(player.physics, player.physics.crouched);
      const look = getLookDirection(player.physics.yaw, player.physics.pitch);

      // Spawn slightly forward of eye without clipping into a wall
      const wallAhead = raycastMap(eye, look, 0.45, this.map);
      const spawnDist = wallAhead ? Math.max(0.05, wallAhead.distance - 0.15) : 0.35;
      const origin: Vec3 = {
        x: eye.x + look.x * spawnDist,
        y: eye.y + look.y * spawnDist,
        z: eye.z + look.z * spawnDist,
      };

      const loftDir = normalize3({ x: look.x, y: look.y + 0.16, z: look.z });
      const speed = weapon.throwSpeed ?? 18;
      const grenade: ActiveGrenade = {
        id: `g_${++this.grenadeSeq}`,
        ownerId: player.client.id,
        team: player.team,
        kind: gKind,
        x: origin.x,
        y: origin.y,
        z: origin.z,
        vx: loftDir.x * speed + player.physics.vx * 0.35,
        vy: loftDir.y * speed + player.physics.vy * 0.2,
        vz: loftDir.z * speed + player.physics.vz * 0.35,
        fuseRemainingSec: weapon.fuseTimeSec ?? (gKind === 'he' ? 1.8 : 1.5),
      };

      this.grenades.push(grenade);

      this.broadcastEvent({
        kind: 'grenade_throw',
        grenadeId: grenade.id,
        ownerId: player.client.id,
        grenadeKind: gKind,
        origin,
      });

      // Auto-switch back to previous gun/knife slot
      player.activeSlot = player.lastWeaponSlot;
      player.scoped = false;
      player.reloading = false;
      player.reloadRemainingSec = 0;
    }
  }

  private buildHostileTargets(shooter: RoomPlayer): PlayerHitTarget[] {
    const targets: PlayerHitTarget[] = [];
    for (const p of this.players.values()) {
      if (p.client.id === shooter.client.id || !p.alive) continue;
      // Friendly fire OFF in TDM
      if (this.mode === 'tdm' && p.team === shooter.team) continue;
      targets.push({
        id: p.client.id,
        x: p.physics.x,
        y: p.physics.y,
        z: p.physics.z,
        crouched: p.physics.crouched,
        alive: p.alive,
      });
    }
    return targets;
  }

  private stepGrenades(dt: number): void {
    if (this.grenades.length === 0) return;

    const remaining: ActiveGrenade[] = [];
    for (const g of this.grenades) {
      const next = stepGrenade(g, dt, this.map);
      g.x = next.x;
      g.y = next.y;
      g.z = next.z;
      g.vx = next.vx;
      g.vy = next.vy;
      g.vz = next.vz;

      if (next.bounced) {
        this.broadcastEvent({
          kind: 'grenade_bounce',
          grenadeId: g.id,
          grenadeKind: g.kind,
          point: { x: g.x, y: g.y, z: g.z },
        });
      }

      g.fuseRemainingSec -= dt;
      if (g.fuseRemainingSec <= 0) {
        this.detonateGrenade(g);
      } else {
        remaining.push(g);
      }
    }

    this.grenades = remaining;
  }

  private detonateGrenade(g: ActiveGrenade): void {
    const def = WEAPONS[g.kind];
    const radius = def.blastRadius ?? (g.kind === 'he' ? 6.5 : 14.0);
    const point: Vec3 = { x: g.x, y: g.y, z: g.z };
    // Lift LOS origin slightly above floor so ground-resting grenades aren't clipped by the ground plane
    const losOrigin: Vec3 = {
      x: point.x,
      y: Math.min(this.map.bounds.maxY - 0.1, point.y + 0.08),
      z: point.z,
    };

    this.broadcastEvent({
      kind: 'grenade_explode',
      grenadeId: g.id,
      ownerId: g.ownerId,
      grenadeKind: g.kind,
      point,
      radius,
    });

    const owner = this.players.get(g.ownerId) ?? null;

    if (g.kind === 'he') {
      for (const victim of this.players.values()) {
        if (!victim.alive || this.phase !== 'playing') continue;
        const isSelf = victim.client.id === g.ownerId;
        // Self-damage allowed; TDM friendly fire OFF
        if (!isSelf && this.mode === 'tdm' && victim.team === g.team) continue;
        if (!isSelf && victim.spawnProtectionSec > 0) continue;

        const center: Vec3 = {
          x: victim.physics.x,
          y: victim.physics.y + getPlayerHeight(victim.physics.crouched) * 0.5,
          z: victim.physics.z,
        };
        const eye = getEyePosition(victim.physics, victim.physics.crouched);
        const distance = Math.min(dist3(point, center), dist3(point, eye));
        if (distance >= radius) continue;

        const visible =
          hasLineOfSight(losOrigin, center, this.map) || hasLineOfSight(losOrigin, eye, this.map);
        if (!visible) continue;

        const falloff = 1 - distance / radius;
        const dmg = Math.round(def.damage * falloff);
        if (dmg > 0) {
          this.applyDamage(owner, victim, 'he', dmg, false);
        }
      }
      return;
    }

    // Flashbang
    const maxBlindSec = def.maxBlindDurationSec ?? 3.2;
    for (const victim of this.players.values()) {
      if (!victim.alive) continue;
      const isSelf = victim.client.id === g.ownerId;
      // Avoid team-flashing teammates in TDM while allowing self-flash and enemy flash
      if (!isSelf && this.mode === 'tdm' && victim.team === g.team) continue;

      const eye = getEyePosition(victim.physics, victim.physics.crouched);
      const dx = losOrigin.x - eye.x;
      const dy = losOrigin.y - eye.y;
      const dz = losOrigin.z - eye.z;
      const distance = Math.hypot(dx, dy, dz);
      if (distance >= radius) continue;

      if (!hasLineOfSight(losOrigin, eye, this.map)) continue;

      const lookDir = getLookDirection(victim.physics.yaw, victim.physics.pitch);
      const toFlash = distance > 1e-5 ? { x: dx / distance, y: dy / distance, z: dz / distance } : lookDir;
      const dot = lookDir.x * toFlash.x + lookDir.y * toFlash.y + lookDir.z * toFlash.z;

      const distFactor = Math.max(0, 1 - distance / radius);
      let angleFactor: number;
      if (dot >= 0.5) {
        angleFactor = 1.0;
      } else if (dot >= 0) {
        angleFactor = 0.35 + (dot / 0.5) * 0.65;
      } else {
        angleFactor = 0.12;
      }

      const intensity = Number(clamp(distFactor * angleFactor, 0, 1).toFixed(3));
      const durationSec = Number((maxBlindSec * intensity).toFixed(2));
      if (intensity > 0.05 && durationSec > 0.1) {
        victim.flashBlindSec = Math.max(victim.flashBlindSec, durationSec);
        this.broadcastEvent({
          kind: 'flash_blind',
          victimId: victim.client.id,
          durationSec,
          intensity,
        });
      }
    }
  }

  private applyDamage(
    attacker: RoomPlayer | null,
    victim: RoomPlayer,
    weaponId: WeaponId,
    damage: number,
    headshot: boolean,
  ): void {
    if (this.phase !== 'playing' || !victim.alive || damage <= 0) return;

    victim.hp = Math.max(0, victim.hp - damage);

    const attackerId = attacker ? attacker.client.id : victim.client.id;
    this.broadcastEvent({
      kind: 'hit',
      attackerId,
      victimId: victim.client.id,
      weaponId,
      damage,
      headshot,
      remainingHp: victim.hp,
    });

    if (victim.hp > 0) return;

    // Victim eliminated
    victim.alive = false;
    victim.hp = 0;
    victim.physics.vx = 0;
    victim.physics.vy = 0;
    victim.physics.vz = 0;
    victim.scoped = false;
    victim.reloading = false;
    victim.reloadRemainingSec = 0;
    victim.respawnTimerSec = this.respawnDelaySec;
    victim.deaths += 1;

    const isSelfKill = !attacker || attacker.client.id === victim.client.id;
    if (!isSelfKill && attacker) {
      attacker.kills += 1;
      if (headshot) {
        attacker.headshots += 1;
      }
      if (this.mode === 'tdm') {
        if (attacker.team === 'ct') {
          this.scores.ct += 1;
        } else if (attacker.team === 't') {
          this.scores.t += 1;
        }
      }
    }

    this.broadcastEvent({
      kind: 'kill',
      killerId: attacker ? attacker.client.id : victim.client.id,
      killerName: attacker ? attacker.client.name : victim.client.name,
      killerTeam: attacker ? attacker.team : victim.team,
      victimId: victim.client.id,
      victimName: victim.client.name,
      victimTeam: victim.team,
      weaponId,
      headshot,
    });

    this.broadcastRoomUpdated();
    this.broadcastMatchState();
    this.checkWinCondition();
    if (this.phase === 'playing') {
      this.broadcastSnapshot();
    }
  }

  private checkWinCondition(): void {
    if (this.phase !== 'playing') return;

    if (this.mode === 'tdm') {
      if (this.scores.ct >= this.scoreLimit) {
        const mvp = this.findTopPlayer('ct');
        this.endMatch('ct', mvp?.client.id ?? null, mvp?.client.name ?? null);
      } else if (this.scores.t >= this.scoreLimit) {
        const mvp = this.findTopPlayer('t');
        this.endMatch('t', mvp?.client.id ?? null, mvp?.client.name ?? null);
      }
      return;
    }

    // FFA: check if any player reached scoreLimit
    for (const p of this.players.values()) {
      if (p.kills >= this.scoreLimit) {
        this.endMatch('ffa', p.client.id, p.client.name);
        return;
      }
    }
  }

  private finishMatchByTimeLimit(): void {
    if (this.mode === 'tdm') {
      if (this.scores.ct > this.scores.t) {
        const mvp = this.findTopPlayer('ct');
        this.endMatch('ct', mvp?.client.id ?? null, mvp?.client.name ?? null);
      } else if (this.scores.t > this.scores.ct) {
        const mvp = this.findTopPlayer('t');
        this.endMatch('t', mvp?.client.id ?? null, mvp?.client.name ?? null);
      } else {
        const mvp = this.findTopPlayer();
        this.endMatch('draw', mvp?.client.id ?? null, mvp?.client.name ?? null);
      }
      return;
    }

    // FFA
    const ranked = Array.from(this.players.values()).sort((a, b) => {
      if (b.kills !== a.kills) return b.kills - a.kills;
      return a.deaths - b.deaths;
    });
    if (ranked.length === 0) {
      this.endMatch('draw', null, null);
    } else if (
      ranked.length >= 2 &&
      ranked[0].kills === ranked[1].kills &&
      ranked[0].deaths === ranked[1].deaths
    ) {
      this.endMatch('draw', null, null);
    } else {
      this.endMatch('ffa', ranked[0].client.id, ranked[0].client.name);
    }
  }

  private findTopPlayer(team?: Team): RoomPlayer | null {
    let best: RoomPlayer | null = null;
    for (const p of this.players.values()) {
      if (team && p.team !== team) continue;
      if (
        !best ||
        p.kills > best.kills ||
        (p.kills === best.kills && p.deaths < best.deaths)
      ) {
        best = p;
      }
    }
    return best;
  }

  private endMatch(
    winner: Team | 'draw' | null,
    winnerPlayerId: string | null,
    winnerPlayerName: string | null,
  ): void {
    this.phase = 'ended';
    this.winner = winner;
    this.winnerPlayerId = winnerPlayerId;
    this.winnerPlayerName = winnerPlayerName;
    this.matchEndCountdownSec = this.matchEndDelaySec;
    this.timeRemainingSec = this.matchEndCountdownSec;
    this.grenades = [];

    this.broadcastEvent({
      kind: 'match_end',
      winner,
      winnerPlayerId,
      winnerPlayerName,
    });
    this.broadcastMatchState();
    this.broadcastRoomUpdated();
    this.broadcastSnapshot();
    this.onSummaryChange?.();
  }

  private resetMatch(): void {
    this.phase = 'playing';
    this.timeRemainingSec = this.timeLimitSec;
    this.scores = { ct: 0, t: 0 };
    this.winner = null;
    this.winnerPlayerId = null;
    this.winnerPlayerName = null;
    this.matchEndCountdownSec = 0;
    this.grenades = [];

    for (const p of this.players.values()) {
      p.kills = 0;
      p.deaths = 0;
      p.headshots = 0;
      this.spawnPlayer(p, true);
    }

    this.broadcastEvent({
      kind: 'match_start',
      mapId: this.mapId,
      mode: this.mode,
    });
    this.broadcastMatchState();
    this.broadcastRoomUpdated();
    this.broadcastSnapshot();
    this.onSummaryChange?.();
  }

  private applyLoadoutToPlayer(player: RoomPlayer, loadout: Loadout): void {
    const primaryChanged = player.loadout.primary !== loadout.primary;
    const secondaryChanged = player.loadout.secondary !== loadout.secondary;
    player.loadout = { ...loadout };
    player.primaryAmmo = createAmmoForWeapon(loadout.primary);
    player.secondaryAmmo = createAmmoForWeapon(loadout.secondary);

    if (
      (player.activeSlot === 1 && primaryChanged) ||
      (player.activeSlot === 2 && secondaryChanged)
    ) {
      player.reloading = false;
      player.reloadRemainingSec = 0;
      player.scoped = false;
    }
  }

  private spawnPlayer(player: RoomPlayer, emitEvent: boolean): void {
    let loadoutChanged = false;
    if (player.pendingLoadout) {
      player.loadout = { ...player.pendingLoadout };
      player.pendingLoadout = null;
      loadoutChanged = true;
    }

    const sp = this.pickSpawnPoint(player);
    player.physics = {
      x: sp.x,
      y: sp.y,
      z: sp.z,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw: normalizeYaw(sp.yaw),
      pitch: 0,
      onGround: true,
      crouched: false,
    };

    player.hp = MAX_PLAYER_HP;
    player.alive = true;
    player.respawnTimerSec = 0;
    player.spawnProtectionSec = this.spawnProtectionSec;
    player.activeSlot = 1;
    player.lastWeaponSlot = 1;
    player.primaryAmmo = createAmmoForWeapon(player.loadout.primary);
    player.secondaryAmmo = createAmmoForWeapon(player.loadout.secondary);
    player.reloading = false;
    player.reloadRemainingSec = 0;
    player.scoped = false;
    player.hasHe = true;
    player.hasFlash = true;
    player.flashBlindSec = 0;
    player.recoilBloom = 0;
    player.fireCooldowns.clear();
    player.prevFireHeld = false;
    player.inputQueue = [];
    player.inputTimeBudgetSec = INITIAL_INPUT_BUDGET_SEC;

    if (loadoutChanged) {
      this.broadcastRoomUpdated();
    }

    if (emitEvent) {
      this.broadcastEvent({
        kind: 'respawn',
        playerId: player.client.id,
        x: player.physics.x,
        y: player.physics.y,
        z: player.physics.z,
        yaw: player.physics.yaw,
      });
    }
  }

  private pickSpawnPoint(player: RoomPlayer): SpawnPoint {
    const pool =
      this.mode === 'ffa'
        ? this.map.spawns.ffa
        : player.team === 'ct'
          ? this.map.spawns.ct
          : this.map.spawns.t;

    const livingEnemies: RoomPlayer[] = [];
    const allLivingOthers: RoomPlayer[] = [];
    for (const other of this.players.values()) {
      if (other.client.id === player.client.id || !other.alive) continue;
      allLivingOthers.push(other);
      if (this.mode === 'ffa' || other.team !== player.team) {
        livingEnemies.push(other);
      }
    }

    if (allLivingOthers.length === 0) {
      return pool[Math.floor(Math.random() * pool.length)];
    }

    let bestSpawn = pool[0];
    let bestScore = -Infinity;

    for (const sp of pool) {
      let minAnyDist = Infinity;
      for (const other of allLivingOthers) {
        const d = Math.hypot(sp.x - other.physics.x, sp.y - other.physics.y, sp.z - other.physics.z);
        if (d < minAnyDist) minAnyDist = d;
      }

      let minEnemyDist = Infinity;
      for (const enemy of livingEnemies) {
        const d = Math.hypot(sp.x - enemy.physics.x, sp.y - enemy.physics.y, sp.z - enemy.physics.z);
        if (d < minEnemyDist) minEnemyDist = d;
      }

      // Strongly penalize spawns overlapping an existing living player
      const overlapPenalty = minAnyDist < 1.4 ? -1000 : 0;
      const primaryMetric = livingEnemies.length > 0 ? minEnemyDist : minAnyDist;
      const score = primaryMetric + overlapPenalty + Math.min(minAnyDist, 6) * 0.05;

      if (score > bestScore) {
        bestScore = score;
        bestSpawn = sp;
      }
    }

    return bestSpawn;
  }

  private countTeams(excludePlayerId?: string): { ct: number; t: number } {
    let ct = 0;
    let t = 0;
    for (const p of this.players.values()) {
      if (p.client.id === excludePlayerId) continue;
      if (p.team === 'ct') ct += 1;
      else if (p.team === 't') t += 1;
    }
    return { ct, t };
  }

  private chooseTeamOnJoin(requestedTeam?: Team): Team {
    if (this.mode === 'ffa') return 'ffa';

    const { ct, t } = this.countTeams();
    if (requestedTeam === 'ct' || requestedTeam === 't') {
      const targetCount = requestedTeam === 'ct' ? ct : t;
      const otherCount = requestedTeam === 'ct' ? t : ct;
      if (targetCount - otherCount < 2) {
        return requestedTeam;
      }
    }
    return ct <= t ? 'ct' : 't';
  }

  private reassignTeamsForMode(): void {
    if (this.mode === 'ffa') {
      for (const p of this.players.values()) {
        p.team = 'ffa';
      }
      return;
    }
    let idx = 0;
    for (const p of this.players.values()) {
      p.team = idx % 2 === 0 ? 'ct' : 't';
      idx += 1;
    }
  }

  private buildPlayerSnapshot(p: RoomPlayer): PlayerSnapshot {
    const weaponId = this.getActiveWeaponId(p);
    let ammoInMag = 0;
    let ammoReserve = 0;
    if (p.activeSlot === 1) {
      ammoInMag = p.primaryAmmo.mag;
      ammoReserve = p.primaryAmmo.reserve;
    } else if (p.activeSlot === 2) {
      ammoInMag = p.secondaryAmmo.mag;
      ammoReserve = p.secondaryAmmo.reserve;
    } else if (p.activeSlot === 4) {
      ammoInMag = p.hasHe ? 1 : 0;
    } else if (p.activeSlot === 5) {
      ammoInMag = p.hasFlash ? 1 : 0;
    }

    return {
      id: p.client.id,
      name: p.client.name,
      team: p.team,
      x: p.physics.x,
      y: p.physics.y,
      z: p.physics.z,
      vx: p.physics.vx,
      vy: p.physics.vy,
      vz: p.physics.vz,
      yaw: p.physics.yaw,
      pitch: p.physics.pitch,
      onGround: p.physics.onGround,
      crouched: p.physics.crouched,
      hp: p.hp,
      alive: p.alive,
      respawnTimerSec: Number(p.respawnTimerSec.toFixed(2)),
      activeSlot: p.activeSlot,
      weaponId,
      ammoInMag,
      ammoReserve,
      reloading: p.reloading,
      reloadRemainingSec: Number(p.reloadRemainingSec.toFixed(2)),
      scoped: p.scoped,
      hasHe: p.hasHe,
      hasFlash: p.hasFlash,
      flashBlindSec: Number(p.flashBlindSec.toFixed(2)),
      kills: p.kills,
      deaths: p.deaths,
      lastProcessedInputSeq: p.lastProcessedInputSeq,
    };
  }

  private broadcastSnapshot(): void {
    if (this.players.size === 0) return;

    const players: PlayerSnapshot[] = [];
    for (const p of this.players.values()) {
      players.push(this.buildPlayerSnapshot(p));
    }

    const grenades: GrenadeSnapshot[] = this.grenades.map((g) => ({
      id: g.id,
      ownerId: g.ownerId,
      team: g.team,
      kind: g.kind,
      x: g.x,
      y: g.y,
      z: g.z,
      vx: g.vx,
      vy: g.vy,
      vz: g.vz,
      fuseRemainingSec: Number(Math.max(0, g.fuseRemainingSec).toFixed(2)),
    }));

    this.broadcast({
      type: 'snapshot',
      tick: this.tickNumber,
      serverTime: Date.now(),
      match: this.getMatchState(),
      players,
      grenades,
    });
  }

  private broadcastEvent(event: GameEvent): void {
    this.broadcast({ type: 'game_event', event });
  }

  private broadcastRoomUpdated(): void {
    this.broadcast({ type: 'room_updated', room: this.getDetail() });
  }

  private broadcastMatchState(): void {
    this.broadcast({ type: 'match_state', match: this.getMatchState() });
  }

  private broadcast(msg: ServerMessage): void {
    for (const p of this.players.values()) {
      p.client.send(msg);
    }
  }
}
