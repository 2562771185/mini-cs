import { getBombSiteAt, getCalloutAt, getMap, isInBuyZone, isMapId } from '../shared/maps';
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
  BOMB_BLAST_RADIUS,
  BOMB_DEFUSE_REWARD,
  BOMB_DEFUSE_TIME_SEC,
  BOMB_FUSE_TIME_SEC,
  BOMB_PLANT_REWARD,
  BOMB_PLANT_TIME_SEC,
  DEFAULT_SNAPSHOT_RATE,
  DEFAULT_TICK_RATE,
  DEFUSE_BUY_TIME_SEC,
  DEFUSE_ROUND_END_SEC,
  DEFUSE_ROUND_TIME_SEC,
  MAX_PLAYER_ARMOR,
  MAX_PLAYER_HP,
  ROUND_LOSS_BASE_REWARD,
  ROUND_LOSS_STREAK_BONUS,
  ROUND_WIN_REWARD,
  isGameMode,
  isRadioCode,
} from '../shared/protocol';
import type {
  BombSnapshot,
  BombState,
  GameEvent,
  GameMode,
  GrenadeSnapshot,
  InputPacket,
  Loadout,
  MatchPhase,
  MatchState,
  PlayerSnapshot,
  RadioCode,
  RoomDetail,
  RoomPlayerInfo,
  RoomSummary,
  RoundEndReason,
  RoundPhase,
  ServerMessage,
  SmokeSnapshot,
  Team,
} from '../shared/protocol';
import {
  GUN_GAME_LADDER,
  HELMET_UPGRADE_PRICE,
  KEVLAR_HELMET_PRICE,
  KEVLAR_PRICE,
  MAX_MONEY,
  START_MONEY,
  WEAPONS,
  WEAPON_PRESETS,
  calculateDamageWithArmor,
  getDefaultLoadoutForTeam,
  getDefaultSlotForPreset,
  getFireIntervalSec,
  getSprayOffset,
  getWeaponBySlot,
  isBuyableItem,
  isGrenadeWeapon,
  isPrimaryWeapon,
  isSecondaryWeapon,
  isSlotAllowedByPreset,
  isWeaponPreset,
} from '../shared/weapons';
import type {
  BuyableItem,
  GrenadeWeaponId,
  WeaponId,
  WeaponPreset,
  WeaponSlot,
} from '../shared/weapons';
import type { StatsStore } from './statsStore';

export interface ClientConnection {
  id: string;
  name: string;
  pingMs: number;
  roomId: string | null;
  send(msg: ServerMessage): void;
  sendRaw?(raw: string): void;
}

export interface GameRoomConfig {
  id: string;
  name: string;
  mapId: MapId;
  mode: GameMode;
  weaponPreset?: WeaponPreset;
  maxPlayers: number;
  scoreLimit: number;
  timeLimitSec: number;
  persistent?: boolean;
  statsStore?: StatsStore;
  respawnDelaySec?: number;
  spawnProtectionSec?: number;
  matchEndDelaySec?: number;
  defuseBuyTimeSec?: number;
  defuseRoundTimeSec?: number;
  defuseRoundEndSec?: number;
  bombPlantTimeSec?: number;
  bombDefuseTimeSec?: number;
  bombFuseTimeSec?: number;
  smokeDurationSec?: number;
  gunGameLadder?: readonly WeaponId[];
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
  armor: number;
  hasHelmet: boolean;
  money: number;
  hasPrimary: boolean;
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
  hasSmoke: boolean;
  hasC4: boolean;
  flashBlindSec: number;
  recoilBloom: number;
  sprayShotIndex: number;
  timeSinceLastShotSec: number;
  fireCooldowns: Map<WeaponId, number>;
  prevFireHeld: boolean;
  useHeld: boolean;
  bombActionInterrupted: boolean;
  diedThisRound: boolean;
  kills: number;
  deaths: number;
  headshots: number;
  gunGameLevel: number;
  killStreak: number;
  spectatingTargetId: string | null;
  lastInspectMs: number;
  lastRadioMs: number;
  inputQueue: InputPacket[];
  highestReceivedSeq: number;
  lastProcessedInputSeq: number;
  inputTimeBudgetSec: number;
  lastInputTick: number;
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

interface ActiveSmoke {
  id: string;
  ownerId: string;
  team: Team;
  x: number;
  y: number;
  z: number;
  radius: number;
  remainingSec: number;
  maxDurationSec: number;
}

interface ActiveBomb {
  state: BombState;
  carrierId: string | null;
  x: number;
  y: number;
  z: number;
  site: 'A' | 'B' | null;
  fuseRemainingSec: number;
  plantElapsedSec: number;
  defuseElapsedSec: number;
  planterId: string | null;
  defuserId: string | null;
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
const MAX_ROOM_NAME_LENGTH = 40;
const BOMB_PICKUP_RADIUS = 1.6;
const BOMB_DEFUSE_RADIUS = 2.2;
const BOMB_ACTION_MAX_HORIZ_SPEED = 0.6;
const BOMB_CENTER_DAMAGE = 400;
const INSPECT_COOLDOWN_MS = 1500;
const RADIO_COOLDOWN_MS = 1000;
const MAX_LOSS_STREAK_BONUS_STEPS = 4;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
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

function createAmmoForWeapon(weaponId: WeaponId, reserveMult = 1): WeaponAmmoState {
  const def = WEAPONS[weaponId];
  return {
    mag: def.magSize,
    reserve: def.reserveAmmo * reserveMult,
  };
}

function effectivePresetForMode(mode: GameMode, requested?: WeaponPreset): WeaponPreset {
  if (mode === 'defuse' || mode === 'gungame') return 'all';
  return requested && isWeaponPreset(requested) ? requested : 'all';
}

export class GameRoom {
  public readonly id: string;
  public name: string;
  public mapId: MapId;
  public mode: GameMode;
  public weaponPreset: WeaponPreset;
  public readonly maxPlayers: number;
  public scoreLimit: number;
  public timeLimitSec: number;
  public readonly persistent: boolean;

  private map: MapDef;
  private hostId = '';
  private phase: MatchPhase = 'lobby';
  private timeRemainingSec: number;
  private roundNumber = 1;
  private roundPhase: RoundPhase = 'live';
  private roundTimerSec = 0;
  private buyTimeRemainingSec = 0;
  private ctLossStreak = 0;
  private tLossStreak = 0;
  private roundStartedWithCt = false;
  private roundStartedWithT = false;
  private scores: { ct: number; t: number } = { ct: 0, t: 0 };
  private winner: Team | 'draw' | null = null;
  private winnerPlayerId: string | null = null;
  private winnerPlayerName: string | null = null;
  private matchEndCountdownSec = 0;

  private readonly statsStore?: StatsStore;
  private readonly respawnDelaySec: number;
  private readonly spawnProtectionSec: number;
  private readonly matchEndDelaySec: number;
  private readonly defuseBuyTimeSec: number;
  private readonly defuseRoundTimeSec: number;
  private readonly defuseRoundEndSec: number;
  private readonly bombPlantTimeSec: number;
  private readonly bombDefuseTimeSec: number;
  private readonly bombFuseTimeSec: number;
  private readonly smokeDurationSecOverride?: number;
  private readonly gunGameLadder: readonly WeaponId[];
  private readonly tickRate: number;
  private readonly fixedDt: number;
  private readonly snapshotIntervalTicks: number;
  private readonly onSummaryChange?: () => void;

  private readonly players = new Map<string, RoomPlayer>();
  private grenades: ActiveGrenade[] = [];
  private smokes: ActiveSmoke[] = [];
  private bomb: ActiveBomb | null = null;
  private grenadeSeq = 0;
  private smokeSeq = 0;

  private tickNumber = 0;
  private loopTimer: NodeJS.Timeout | null = null;
  private lastLoopMs = 0;
  private nextTickAtPerfMs = 0;
  private loopEpochMs = 0;
  private lastBroadcastServerTimeMs = 0;
  private accumulatorSec = 0;
  private snapshotDirty = false;
  private destroyed = false;

  constructor(config: GameRoomConfig) {
    this.id = config.id;
    this.name = config.name;
    this.mapId = config.mapId;
    this.map = getMap(config.mapId);
    this.mode = config.mode;
    this.weaponPreset = effectivePresetForMode(config.mode, config.weaponPreset);
    this.maxPlayers = config.maxPlayers;
    this.gunGameLadder =
      config.gunGameLadder && config.gunGameLadder.length > 0
        ? config.gunGameLadder
        : GUN_GAME_LADDER;
    this.scoreLimit =
      config.mode === 'gungame' ? this.gunGameLadder.length : config.scoreLimit;
    this.timeLimitSec = config.timeLimitSec;
    this.timeRemainingSec = config.timeLimitSec;
    this.persistent = Boolean(config.persistent);
    this.statsStore = config.statsStore;
    this.respawnDelaySec = config.respawnDelaySec ?? DEFAULT_ROOM_RESPAWN_DELAY_SEC;
    this.spawnProtectionSec = config.spawnProtectionSec ?? DEFAULT_ROOM_SPAWN_PROTECTION_SEC;
    this.matchEndDelaySec = config.matchEndDelaySec ?? DEFAULT_MATCH_END_DELAY_SEC;
    this.defuseBuyTimeSec = config.defuseBuyTimeSec ?? DEFUSE_BUY_TIME_SEC;
    this.defuseRoundTimeSec = config.defuseRoundTimeSec ?? DEFUSE_ROUND_TIME_SEC;
    this.defuseRoundEndSec = config.defuseRoundEndSec ?? DEFUSE_ROUND_END_SEC;
    this.bombPlantTimeSec = config.bombPlantTimeSec ?? BOMB_PLANT_TIME_SEC;
    this.bombDefuseTimeSec = config.bombDefuseTimeSec ?? BOMB_DEFUSE_TIME_SEC;
    this.bombFuseTimeSec = config.bombFuseTimeSec ?? BOMB_FUSE_TIME_SEC;
    this.smokeDurationSecOverride = config.smokeDurationSec;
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

  public hasPlayer(playerId: string): boolean {
    return this.players.has(playerId);
  }

  public getMaxRounds(): number {
    if (this.mode === 'defuse') {
      return Math.max(1, this.scoreLimit * 2 - 1);
    }
    return 1;
  }

  public getSummary(): RoomSummary {
    return {
      id: this.id,
      name: this.name,
      mapId: this.mapId,
      mode: this.mode,
      weaponPreset: this.weaponPreset,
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
      weaponPreset: this.weaponPreset,
      timeRemainingSec: Math.max(0, round2(this.timeRemainingSec)),
      scoreLimit: this.scoreLimit,
      roundNumber: this.roundNumber,
      maxRounds: this.getMaxRounds(),
      roundPhase: this.roundPhase,
      roundTimerSec: Math.max(0, round2(this.roundTimerSec)),
      buyTimeRemainingSec: Math.max(0, round2(this.buyTimeRemainingSec)),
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
    const defaultLoadout = this.createInitialLoadout(team);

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
      hp: team === 'spec' ? 0 : MAX_PLAYER_HP,
      armor: this.mode === 'defuse' || team === 'spec' ? 0 : MAX_PLAYER_ARMOR,
      hasHelmet: this.mode !== 'defuse' && team !== 'spec',
      money: this.mode === 'defuse' ? START_MONEY : 0,
      hasPrimary: this.mode !== 'defuse' && isSlotAllowedByPreset(this.weaponPreset, 1),
      alive: team !== 'spec',
      respawnTimerSec: 0,
      spawnProtectionSec: this.mode === 'defuse' ? 0 : this.spawnProtectionSec,
      activeSlot: 1,
      lastWeaponSlot: 1,
      primaryAmmo: createAmmoForWeapon(defaultLoadout.primary),
      secondaryAmmo: createAmmoForWeapon(defaultLoadout.secondary),
      reloading: false,
      reloadRemainingSec: 0,
      scoped: false,
      hasHe: false,
      hasFlash: false,
      hasSmoke: false,
      hasC4: false,
      flashBlindSec: 0,
      recoilBloom: 0,
      sprayShotIndex: 0,
      timeSinceLastShotSec: 1,
      fireCooldowns: new Map(),
      prevFireHeld: false,
      useHeld: false,
      bombActionInterrupted: false,
      diedThisRound: false,
      kills: 0,
      deaths: 0,
      headshots: 0,
      gunGameLevel: this.mode === 'gungame' && team !== 'spec' ? 1 : 0,
      killStreak: 0,
      spectatingTargetId: null,
      lastInspectMs: 0,
      lastRadioMs: 0,
      inputQueue: [],
      highestReceivedSeq: 0,
      lastProcessedInputSeq: 0,
      inputTimeBudgetSec: INITIAL_INPUT_BUDGET_SEC,
      lastInputTick: this.tickNumber,
    };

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
      this.smokes = [];
      this.bomb = null;
      this.roundNumber = 1;
      this.ctLossStreak = 0;
      this.tLossStreak = 0;
      this.roundStartedWithCt = false;
      this.roundStartedWithT = false;
      this.roundPhase = this.mode === 'defuse' ? 'buy' : 'live';
      this.roundTimerSec = this.mode === 'defuse' ? this.defuseRoundTimeSec : this.timeLimitSec;
      this.buyTimeRemainingSec = this.mode === 'defuse' ? this.defuseBuyTimeSec : 0;
      startedMatch = true;
    }

    this.players.set(client.id, player);
    client.roomId = this.id;

    let spawnedNow = false;
    if (team === 'spec') {
      this.enterSpectatorState(player);
    } else if (this.mode === 'defuse') {
      const teamWasMissing =
        (team === 'ct' && !this.roundStartedWithCt) ||
        (team === 't' && !this.roundStartedWithT);
      if (startedMatch || this.roundPhase === 'buy' || teamWasMissing) {
        this.spawnPlayer(player, false, { freshDefuseGear: true });
        spawnedNow = true;
        if (team === 'ct') this.roundStartedWithCt = true;
        if (team === 't') {
          this.roundStartedWithT = true;
          if (!this.bomb) {
            this.assignBombToCarrier(player);
          }
        }
      } else {
        // Mid-round join during live/round_end in defuse: spectate until next round
        this.enterDeadSpectateState(player);
      }
    } else {
      this.spawnPlayer(player, false);
      spawnedNow = true;
    }

    const detail = this.getDetail();
    client.send({ type: 'room_joined', room: detail, selfId: client.id });
    if (this.players.size > 1) {
      const updatedMsg: ServerMessage = { type: 'room_updated', room: detail };
      let updatedRaw: string | null = null;
      for (const other of this.players.values()) {
        if (other.client.id !== client.id) {
          if (other.client.sendRaw) {
            if (updatedRaw === null) updatedRaw = JSON.stringify(updatedMsg);
            other.client.sendRaw(updatedRaw);
          } else {
            other.client.send(updatedMsg);
          }
        }
      }
    }

    if (startedMatch) {
      this.broadcastEvent({ kind: 'match_start', mapId: this.mapId, mode: this.mode });
      if (this.mode === 'defuse') {
        this.broadcastEvent({
          kind: 'round_start',
          roundNumber: this.roundNumber,
          maxRounds: this.getMaxRounds(),
          buyTimeSec: this.defuseBuyTimeSec,
        });
      }
    }

    if (spawnedNow) {
      this.broadcastEvent({
        kind: 'respawn',
        playerId: player.client.id,
        x: player.physics.x,
        y: player.physics.y,
        z: player.physics.z,
        yaw: player.physics.yaw,
      });
    }

    client.send({ type: 'match_state', match: this.getMatchState() });
    this.refreshAllSpectators();
    this.broadcastSnapshot();
    this.startLoop();
    this.onSummaryChange?.();
    return true;
  }

  public removePlayer(playerId: string): boolean {
    const player = this.players.get(playerId);
    if (!player) return false;

    if (player.hasC4) {
      this.dropBombFromPlayer(player);
    }
    this.cancelBombActionForPlayer(playerId);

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

    this.refreshAllSpectators();
    this.broadcastRoomUpdated();
    if (this.mode === 'defuse' && this.phase === 'playing') {
      this.checkDefuseElimination();
    }
    this.markSnapshotDirty();
    this.onSummaryChange?.();
    return true;
  }

  public resetWhenEmpty(): void {
    this.stopLoop();
    this.hostId = '';
    this.phase = 'lobby';
    this.timeRemainingSec = this.timeLimitSec;
    this.roundNumber = 1;
    this.roundPhase = this.mode === 'defuse' ? 'buy' : 'live';
    this.roundTimerSec = this.mode === 'defuse' ? this.defuseRoundTimeSec : this.timeLimitSec;
    this.buyTimeRemainingSec = this.mode === 'defuse' ? this.defuseBuyTimeSec : 0;
    this.ctLossStreak = 0;
    this.tLossStreak = 0;
    this.roundStartedWithCt = false;
    this.roundStartedWithT = false;
    this.scores = { ct: 0, t: 0 };
    this.winner = null;
    this.winnerPlayerId = null;
    this.winnerPlayerName = null;
    this.matchEndCountdownSec = 0;
    this.grenades = [];
    this.smokes = [];
    this.bomb = null;
    this.tickNumber = 0;
    this.loopEpochMs = 0;
    this.snapshotDirty = false;
  }

  public handlePlayerNameChanged(playerId: string): void {
    if (!this.players.has(playerId)) return;
    this.broadcastRoomUpdated();
  }

  public handleSelectTeam(playerId: string, requestedTeam: Team): void {
    const player = this.players.get(playerId);
    if (!player) return;

    if (requestedTeam === 'spec') {
      if (player.team === 'spec') return;
      if (player.hasC4) {
        this.dropBombFromPlayer(player);
      }
      player.team = 'spec';
      this.enterSpectatorState(player);
      this.refreshAllSpectators();
      this.broadcastRoomUpdated();
      if (this.mode === 'defuse' && this.phase === 'playing') {
        this.checkDefuseElimination();
      }
      this.markSnapshotDirty();
      return;
    }

    if (this.mode === 'ffa' || this.mode === 'gungame') {
      if (requestedTeam !== 'ffa') {
        player.client.send({
          type: 'error',
          code: 'INVALID_TEAM',
          message: 'This mode only supports "ffa" or "spec".',
        });
        return;
      }
      if (player.team === 'ffa') return;
      player.team = 'ffa';
      if (this.mode === 'gungame' && player.gunGameLevel <= 0) {
        player.gunGameLevel = 1;
      }
      this.spawnPlayer(player, true);
      this.refreshAllSpectators();
      this.broadcastRoomUpdated();
      this.markSnapshotDirty();
      return;
    }

    // Team modes: tdm / defuse
    if (requestedTeam !== 'ct' && requestedTeam !== 't') {
      player.client.send({
        type: 'error',
        code: 'INVALID_TEAM',
        message: 'Team must be "ct", "t", or "spec" in team modes.',
      });
      return;
    }

    if (player.team === requestedTeam) {
      return;
    }

    const activePlayers = this.countActivePlayers();
    const { ct, t } = this.countTeams(playerId);
    const targetCount = requestedTeam === 'ct' ? ct : t;
    const otherCount = requestedTeam === 'ct' ? t : ct;
    if (activePlayers >= 4 && targetCount - otherCount >= 2) {
      player.client.send({
        type: 'error',
        code: 'TEAM_FULL',
        message: 'Target team already has too many players.',
      });
      return;
    }

    if (player.hasC4) {
      this.dropBombFromPlayer(player);
    }
    this.cancelBombActionForPlayer(playerId);

    const wasSpec = player.team === 'spec';
    const wasFullHpAlive = player.alive && player.hp >= MAX_PLAYER_HP;

    player.team = requestedTeam;

    if (this.mode === 'defuse') {
      if (player.money <= 0) {
        player.money = START_MONEY;
      }
      const teamWasMissing =
        (requestedTeam === 'ct' && !this.roundStartedWithCt) ||
        (requestedTeam === 't' && !this.roundStartedWithT);
      const canSpawnThisRound =
        !player.diedThisRound &&
        ((this.roundPhase === 'buy' && (wasSpec || wasFullHpAlive)) || teamWasMissing);
      if (canSpawnThisRound) {
        this.spawnPlayer(player, true, { freshDefuseGear: true });
        if (requestedTeam === 'ct') this.roundStartedWithCt = true;
        if (requestedTeam === 't') {
          this.roundStartedWithT = true;
          if (!this.bomb) {
            this.assignBombToCarrier(player);
          }
        }
      } else {
        this.enterDeadSpectateState(player);
      }
      this.checkDefuseElimination();
    } else {
      this.spawnPlayer(player, true);
    }

    this.refreshAllSpectators();
    this.broadcastRoomUpdated();
    this.markSnapshotDirty();
  }

  public handleSelectLoadout(playerId: string, loadout: Loadout): void {
    const player = this.players.get(playerId);
    if (!player) return;

    if (this.mode === 'defuse' || this.mode === 'gungame') {
      player.client.send({
        type: 'error',
        code: 'LOADOUT_DISABLED',
        message: 'Loadout selection is disabled in this mode.',
      });
      return;
    }

    if (!isPrimaryWeapon(loadout.primary) || !isSecondaryWeapon(loadout.secondary)) {
      player.client.send({
        type: 'error',
        code: 'INVALID_LOADOUT',
        message: 'Invalid primary or secondary weapon selection.',
      });
      return;
    }

    const presetDef = WEAPON_PRESETS[this.weaponPreset];
    const nextLoadout: Loadout = {
      primary: presetDef.forcedPrimary ?? loadout.primary,
      secondary: presetDef.forcedSecondary ?? loadout.secondary,
    };

    const applyImmediately =
      player.team === 'spec' || !player.alive || player.spawnProtectionSec > 0;
    if (applyImmediately) {
      this.applyLoadoutToPlayer(player, nextLoadout);
      player.pendingLoadout = null;
      this.broadcastRoomUpdated();
      this.markSnapshotDirty();
    } else {
      player.pendingLoadout = nextLoadout;
      this.broadcastRoomUpdated();
    }
  }

  public handleBuyItem(playerId: string, item: BuyableItem): void {
    const player = this.players.get(playerId);
    if (!player) return;

    if (this.mode !== 'defuse') {
      player.client.send({
        type: 'error',
        code: 'BUY_NOT_AVAILABLE',
        message: 'Buy menu is only available in Defuse mode.',
      });
      return;
    }

    if (
      this.phase !== 'playing' ||
      !player.alive ||
      (player.team !== 'ct' && player.team !== 't')
    ) {
      player.client.send({
        type: 'error',
        code: 'CANNOT_BUY',
        message: 'You must be alive on CT or T to buy items.',
      });
      return;
    }

    if (this.buyTimeRemainingSec <= 0 || this.roundPhase !== 'buy') {
      player.client.send({
        type: 'error',
        code: 'BUY_TIME_EXPIRED',
        message: 'Buy time has expired for this round.',
      });
      return;
    }

    if (!isInBuyZone(this.map, player.team, player.physics)) {
      player.client.send({
        type: 'error',
        code: 'OUTSIDE_BUY_ZONE',
        message: 'You must be inside your team buy zone to purchase items.',
      });
      return;
    }

    if (!isBuyableItem(item)) {
      player.client.send({
        type: 'error',
        code: 'INVALID_ITEM',
        message: `Unknown buyable item: ${String(item)}`,
      });
      return;
    }

    if (item === 'kevlar') {
      if (player.armor >= MAX_PLAYER_ARMOR) {
        player.client.send({
          type: 'error',
          code: 'ALREADY_OWNED',
          message: 'Armor is already full.',
        });
        return;
      }
      if (player.money < KEVLAR_PRICE) {
        player.client.send({
          type: 'error',
          code: 'INSUFFICIENT_FUNDS',
          message: 'Not enough money for Kevlar.',
        });
        return;
      }
      player.money -= KEVLAR_PRICE;
      player.armor = MAX_PLAYER_ARMOR;
      this.markSnapshotDirty();
      return;
    }

    if (item === 'kevlar_helmet') {
      if (player.armor >= MAX_PLAYER_ARMOR && player.hasHelmet) {
        player.client.send({
          type: 'error',
          code: 'ALREADY_OWNED',
          message: 'You already own full Kevlar and Helmet.',
        });
        return;
      }
      let cost: number;
      if (player.armor >= MAX_PLAYER_ARMOR && !player.hasHelmet) {
        cost = HELMET_UPGRADE_PRICE;
      } else if (player.hasHelmet && player.armor < MAX_PLAYER_ARMOR) {
        cost = KEVLAR_PRICE;
      } else {
        cost = KEVLAR_HELMET_PRICE;
      }
      if (player.money < cost) {
        player.client.send({
          type: 'error',
          code: 'INSUFFICIENT_FUNDS',
          message: 'Not enough money for Kevlar + Helmet.',
        });
        return;
      }
      player.money -= cost;
      player.armor = MAX_PLAYER_ARMOR;
      player.hasHelmet = true;
      this.markSnapshotDirty();
      return;
    }

    if (isGrenadeWeapon(item)) {
      if (
        (item === 'he' && player.hasHe) ||
        (item === 'flash' && player.hasFlash) ||
        (item === 'smoke' && player.hasSmoke)
      ) {
        player.client.send({
          type: 'error',
          code: 'ALREADY_OWNED',
          message: 'You already carry this grenade.',
        });
        return;
      }
      const price = WEAPONS[item].price;
      if (player.money < price) {
        player.client.send({
          type: 'error',
          code: 'INSUFFICIENT_FUNDS',
          message: 'Not enough money for this grenade.',
        });
        return;
      }
      player.money -= price;
      if (item === 'he') player.hasHe = true;
      else if (item === 'flash') player.hasFlash = true;
      else player.hasSmoke = true;
      this.markSnapshotDirty();
      return;
    }

    if (isPrimaryWeapon(item)) {
      const def = WEAPONS[item];
      if (
        player.hasPrimary &&
        player.loadout.primary === item &&
        player.primaryAmmo.mag >= def.magSize &&
        player.primaryAmmo.reserve >= def.reserveAmmo
      ) {
        player.client.send({
          type: 'error',
          code: 'ALREADY_OWNED',
          message: 'You already hold this primary weapon with full ammo.',
        });
        return;
      }
      if (player.money < def.price) {
        player.client.send({
          type: 'error',
          code: 'INSUFFICIENT_FUNDS',
          message: 'Not enough money for this weapon.',
        });
        return;
      }
      player.money -= def.price;
      player.loadout.primary = item;
      player.hasPrimary = true;
      player.primaryAmmo = createAmmoForWeapon(item);
      player.activeSlot = 1;
      player.lastWeaponSlot = 1;
      player.reloading = false;
      player.reloadRemainingSec = 0;
      player.scoped = false;
      player.sprayShotIndex = 0;
      this.broadcastRoomUpdated();
      this.markSnapshotDirty();
      return;
    }

    if (isSecondaryWeapon(item)) {
      const def = WEAPONS[item];
      if (
        player.loadout.secondary === item &&
        player.secondaryAmmo.mag >= def.magSize &&
        player.secondaryAmmo.reserve >= def.reserveAmmo
      ) {
        player.client.send({
          type: 'error',
          code: 'ALREADY_OWNED',
          message: 'You already hold this sidearm with full ammo.',
        });
        return;
      }
      if (player.money < def.price) {
        player.client.send({
          type: 'error',
          code: 'INSUFFICIENT_FUNDS',
          message: 'Not enough money for this sidearm.',
        });
        return;
      }
      player.money -= def.price;
      player.loadout.secondary = item;
      player.secondaryAmmo = createAmmoForWeapon(item);
      if (!player.hasPrimary) {
        player.activeSlot = 2;
        player.lastWeaponSlot = 2;
      }
      player.reloading = false;
      player.reloadRemainingSec = 0;
      player.scoped = false;
      player.sprayShotIndex = 0;
      this.broadcastRoomUpdated();
      this.markSnapshotDirty();
    }
  }

  public handleRadio(playerId: string, code: RadioCode): void {
    const player = this.players.get(playerId);
    if (!player) return;

    if (!isRadioCode(code)) {
      player.client.send({
        type: 'error',
        code: 'INVALID_RADIO',
        message: 'Unknown radio command.',
      });
      return;
    }

    const now = Date.now();
    if (now - player.lastRadioMs < RADIO_COOLDOWN_MS) {
      return;
    }
    player.lastRadioMs = now;

    const callout = getCalloutAt(this.map, player.physics) ?? undefined;
    const msg: ServerMessage = {
      type: 'game_event',
      event: {
        kind: 'radio',
        senderId: player.client.id,
        senderName: player.client.name,
        senderTeam: player.team,
        code,
        x: player.physics.x,
        y: player.physics.y,
        z: player.physics.z,
        callout,
      },
    };

    const isTeamMode = this.mode === 'tdm' || this.mode === 'defuse';
    if (isTeamMode && (player.team === 'ct' || player.team === 't')) {
      let raw: string | null = null;
      for (const recipient of this.players.values()) {
        if (recipient.team === player.team || recipient.team === 'spec') {
          if (recipient.client.sendRaw) {
            if (raw === null) raw = JSON.stringify(msg);
            recipient.client.sendRaw(raw);
          } else {
            recipient.client.send(msg);
          }
        }
      }
    } else {
      this.broadcast(msg);
    }
  }

  public handleSpectateTarget(
    playerId: string,
    targetId: string | 'next' | 'prev' | null,
  ): void {
    const player = this.players.get(playerId);
    if (!player) return;

    if (player.team !== 'spec' && player.alive) {
      return;
    }

    const candidates = this.getSpectateCandidates(player);
    if (targetId === null || candidates.length === 0) {
      player.spectatingTargetId = candidates.length > 0 ? candidates[0] : null;
      this.markSnapshotDirty();
      return;
    }

    if (targetId === 'next' || targetId === 'prev') {
      const currIdx = player.spectatingTargetId
        ? candidates.indexOf(player.spectatingTargetId)
        : -1;
      if (currIdx === -1) {
        player.spectatingTargetId = candidates[0];
      } else {
        const delta = targetId === 'next' ? 1 : -1;
        const nextIdx = (currIdx + delta + candidates.length) % candidates.length;
        player.spectatingTargetId = candidates[nextIdx];
      }
      this.markSnapshotDirty();
      return;
    }

    if (candidates.includes(targetId)) {
      player.spectatingTargetId = targetId;
      this.markSnapshotDirty();
    }
  }

  public handleUpdateSettings(
    playerId: string,
    settings: {
      name?: string;
      mapId?: MapId;
      mode?: GameMode;
      weaponPreset?: WeaponPreset;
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

    if (settings.mode !== undefined && !isGameMode(settings.mode)) {
      player.client.send({
        type: 'error',
        code: 'INVALID_MODE',
        message: 'Invalid game mode.',
      });
      return;
    }

    if (settings.weaponPreset !== undefined && !isWeaponPreset(settings.weaponPreset)) {
      player.client.send({
        type: 'error',
        code: 'INVALID_PRESET',
        message: 'Invalid weapon preset.',
      });
      return;
    }

    if (
      settings.scoreLimit !== undefined &&
      (!Number.isFinite(settings.scoreLimit) ||
        settings.scoreLimit < 1 ||
        settings.scoreLimit > 200)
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
    const nextMode = settings.mode ?? this.mode;
    const nextPreset = effectivePresetForMode(
      nextMode,
      settings.weaponPreset ?? this.weaponPreset,
    );
    const presetChanged = nextPreset !== this.weaponPreset;

    if (typeof settings.name === 'string') {
      const cleaned = settings.name.replace(/\s+/g, ' ').trim().slice(0, MAX_ROOM_NAME_LENGTH);
      if (cleaned) this.name = cleaned;
    }
    if (settings.mapId !== undefined) {
      this.mapId = settings.mapId;
      this.map = getMap(this.mapId);
    }
    this.mode = nextMode;
    this.weaponPreset = nextPreset;

    if (this.mode === 'gungame') {
      this.scoreLimit = this.gunGameLadder.length;
    } else if (settings.scoreLimit !== undefined) {
      this.scoreLimit = Math.floor(settings.scoreLimit);
    } else if (modeChanged && this.mode === 'defuse') {
      this.scoreLimit = 8;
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

    if (mapChanged || modeChanged || presetChanged) {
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
    player.lastInputTick = this.tickNumber;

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
   * Positions a player deterministically (used by integration tests for controlled scenarios).
   */
  public setPlayerPose(
    playerId: string,
    x: number,
    y: number,
    z: number,
    yaw = 0,
    pitch = 0,
    options?: {
      clearSpawnProtection?: boolean;
      crouched?: boolean;
      armor?: number;
      hasHelmet?: boolean;
      money?: number;
      hp?: number;
    },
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
    if (options?.armor !== undefined) {
      player.armor = clamp(Math.round(options.armor), 0, MAX_PLAYER_ARMOR);
    }
    if (options?.hasHelmet !== undefined) {
      player.hasHelmet = options.hasHelmet;
    }
    if (options?.money !== undefined) {
      player.money = clamp(Math.round(options.money), 0, MAX_MONEY);
    }
    if (options?.hp !== undefined) {
      player.hp = clamp(Math.round(options.hp), 1, MAX_PLAYER_HP);
    }
    if (this.bomb && this.bomb.state === 'carried' && this.bomb.carrierId === playerId) {
      this.bomb.x = x;
      this.bomb.y = y;
      this.bomb.z = z;
    }
    this.markSnapshotDirty();
    return true;
  }

  public getPlayerSnapshot(playerId: string): PlayerSnapshot | null {
    const p = this.players.get(playerId);
    return p ? this.buildPlayerSnapshot(p) : null;
  }

  public getBombSnapshot(): BombSnapshot | null {
    return this.buildBombSnapshot();
  }

  public getSmokeSnapshots(): SmokeSnapshot[] {
    return this.smokes.map((s) => ({
      id: s.id,
      ownerId: s.ownerId,
      team: s.team,
      x: s.x,
      y: s.y,
      z: s.z,
      radius: s.radius,
      remainingSec: Math.max(0, round2(s.remainingSec)),
      maxDurationSec: s.maxDurationSec,
    }));
  }

  public destroy(): void {
    this.destroyed = true;
    this.stopLoop();
    for (const p of this.players.values()) {
      p.client.roomId = null;
    }
    this.players.clear();
    this.grenades = [];
    this.smokes = [];
    this.bomb = null;
  }

  private startLoop(): void {
    if (this.loopTimer || this.destroyed) return;
    const nowPerf = performance.now();
    this.lastLoopMs = nowPerf;
    this.nextTickAtPerfMs = nowPerf + this.fixedDt * 1000;
    this.accumulatorSec = 0;
    if (this.loopEpochMs === 0) {
      this.loopEpochMs = Date.now() - this.tickNumber * this.fixedDt * 1000;
    }
    this.scheduleNextLoopTick();
  }

  private scheduleNextLoopTick(): void {
    if (this.destroyed || this.players.size === 0) {
      this.stopLoop();
      return;
    }
    const nowPerf = performance.now();
    const delayMs = Math.max(0, Math.round(this.nextTickAtPerfMs - nowPerf));
    this.loopTimer = setTimeout(() => {
      this.loopTimer = null;
      if (this.destroyed || this.players.size === 0) return;

      const tickPerf = performance.now();
      const elapsedSec = Math.min(
        MAX_FRAME_ACCUM_SEC,
        Math.max(0, (tickPerf - this.lastLoopMs) / 1000),
      );
      this.lastLoopMs = tickPerf;
      this.accumulatorSec += elapsedSec;

      if (this.accumulatorSec < this.fixedDt && tickPerf + 0.5 >= this.nextTickAtPerfMs) {
        this.accumulatorSec = this.fixedDt;
      }

      while (this.accumulatorSec >= this.fixedDt) {
        this.stepTick(this.fixedDt);
        this.accumulatorSec -= this.fixedDt;
        if (this.destroyed || this.players.size === 0) {
          this.stopLoop();
          return;
        }
      }

      const stepMs = this.fixedDt * 1000;
      this.nextTickAtPerfMs += stepMs;
      if (this.nextTickAtPerfMs < tickPerf - stepMs * 2) {
        this.nextTickAtPerfMs = tickPerf + stepMs;
      }
      this.scheduleNextLoopTick();
    }, delayMs);
  }

  private stopLoop(): void {
    if (this.loopTimer) {
      clearTimeout(this.loopTimer);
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
        if (this.snapshotDirty) {
          this.broadcastSnapshot();
        }
        return;
      }
      for (const p of this.players.values()) {
        while (p.inputQueue.length > 0) {
          const pkt = p.inputQueue.shift()!;
          p.lastProcessedInputSeq = pkt.seq;
        }
      }
      if (this.snapshotDirty || this.tickNumber % this.snapshotIntervalTicks === 0) {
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
        break;
      }
    }

    // 2. Step grenades & active smokes
    if (this.phase === 'playing') {
      this.stepGrenades(dt);
      this.stepSmokes(dt);
    }

    // 3. Defuse mode round clock & C4 mechanics
    if (this.phase === 'playing' && this.mode === 'defuse') {
      this.stepDefuseRound(dt);
    } else if (this.phase === 'playing') {
      // Non-defuse match clock
      this.timeRemainingSec = Math.max(0, this.timeRemainingSec - dt);
      this.roundTimerSec = this.timeRemainingSec;
      if (this.timeRemainingSec <= 0) {
        this.finishMatchByTimeLimit();
      }
    }

    // 4. Coalesced end-of-tick snapshot flush (dirty state or scheduled 20Hz cadence)
    if (this.snapshotDirty || this.tickNumber % this.snapshotIntervalTicks === 0) {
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

    player.timeSinceLastShotSec += dt;
    if (player.sprayShotIndex > 0) {
      const weaponId = this.getActiveWeaponId(player);
      const fireInterval = getFireIntervalSec(weaponId);
      if (player.timeSinceLastShotSec >= Math.max(0.32, fireInterval * 1.6)) {
        player.sprayShotIndex = Math.max(0, player.sprayShotIndex - dt * 16);
      }
    }

    for (const [wid, cd] of player.fireCooldowns.entries()) {
      const next = cd - dt;
      if (next <= 0) {
        player.fireCooldowns.delete(wid);
      } else {
        player.fireCooldowns.set(wid, next);
      }
    }

    if (player.team === 'spec') {
      return;
    }

    if (!player.alive) {
      // Dead players in defuse do NOT respawn until next round
      if (this.mode === 'defuse') {
        return;
      }
      player.respawnTimerSec = Math.max(0, player.respawnTimerSec - dt);
      if (player.respawnTimerSec <= 0) {
        this.spawnPlayer(player, true);
        this.markSnapshotDirty();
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
    if (player.team === 'spec' || !player.alive) {
      player.useHeld = false;
      while (player.inputQueue.length > 0) {
        const pkt = player.inputQueue.shift()!;
        player.lastProcessedInputSeq = pkt.seq;
      }
      return;
    }

    if (player.inputQueue.length === 0) {
      const idleTicks = this.tickNumber - player.lastInputTick;
      if (
        idleTicks >= IDLE_PHYSICS_THRESHOLD_TICKS &&
        (!player.physics.onGround ||
          Math.abs(player.physics.vx) > 1e-4 ||
          Math.abs(player.physics.vz) > 1e-4)
      ) {
        const weapon = WEAPONS[this.getActiveWeaponId(player)];
        const speedMult =
          player.scoped && weapon.scopeMoveSpeedMult !== undefined
            ? weapon.scopeMoveSpeedMult
            : weapon.moveSpeedMult;
        player.inputTimeBudgetSec = Math.max(0, player.inputTimeBudgetSec - tickDt);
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

    player.lastInputTick = this.tickNumber;

    let processed = 0;
    while (
      player.inputQueue.length > 0 &&
      processed < 6 &&
      player.alive &&
      this.phase === 'playing'
    ) {
      const pkt = player.inputQueue.shift()!;
      processed += 1;

      // 1. Track Use key (plant / defuse C4) and interrupt active plant/defuse on movement/combat actions
      player.useHeld = Boolean(pkt.use);

      const activeBeforeSwitch = WEAPONS[this.getActiveWeaponId(player)];
      const isSwitchingSlot =
        pkt.switchSlot >= 1 && pkt.switchSlot <= 7 && pkt.switchSlot !== player.activeSlot;
      const isC4PlantClick =
        Boolean(pkt.fire) && !isSwitchingSlot && activeBeforeSwitch.kind === 'c4';
      const interruptsBombAction =
        Boolean(pkt.jump) ||
        (Boolean(pkt.fire) && !isC4PlantClick) ||
        Boolean(pkt.reload) ||
        (isSwitchingSlot && this.isPlayerPerformingBombAction(player.client.id));
      if (interruptsBombAction) {
        player.bombActionInterrupted = true;
        this.cancelBombActionForPlayer(player.client.id);
      }

      // 2. Weapon slot switch
      if (pkt.switchSlot >= 1 && pkt.switchSlot <= 7) {
        this.trySwitchSlot(player, pkt.switchSlot as WeaponSlot);
      }

      // 3. Throttled weapon inspect broadcast
      if (pkt.inspect) {
        const now = Date.now();
        if (now - player.lastInspectMs >= INSPECT_COOLDOWN_MS) {
          player.lastInspectMs = now;
          this.broadcastEvent({
            kind: 'inspect',
            playerId: player.client.id,
            weaponId: this.getActiveWeaponId(player),
          });
        }
      }

      const activeWeaponId = this.getActiveWeaponId(player);
      const weapon = WEAPONS[activeWeaponId];
      const activeCooldown = player.fireCooldowns.get(activeWeaponId) ?? 0;

      // 4. Scope state
      if (weapon.canScope && !player.reloading && activeCooldown <= 0) {
        player.scoped = Boolean(pkt.scope);
      } else if (!weapon.canScope || player.reloading) {
        player.scoped = false;
      }

      // 5. Movement physics (slow slightly while actively planting/defusing)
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

      // 6. Manual reload
      if (pkt.reload) {
        this.tryStartReload(player);
      }

      // 7. Firing / melee / grenade throw (also allow left-click with C4 equipped to hold plant)
      const fireHeld = Boolean(pkt.fire);
      if (fireHeld) {
        const currentWeapon = WEAPONS[this.getActiveWeaponId(player)];
        if (currentWeapon.kind === 'c4') {
          player.useHeld = true;
        } else {
          const canTrigger = currentWeapon.automatic || !player.prevFireHeld;
          if (canTrigger) {
            this.tryFire(player);
          }
        }
      }
      player.prevFireHeld = fireHeld;

      player.lastProcessedInputSeq = pkt.seq;
    }
  }

  private trySwitchSlot(player: RoomPlayer, slot: WeaponSlot): void {
    if (slot === player.activeSlot) return;

    if (this.mode === 'gungame') {
      const targetWeapon = this.getGunGameWeapon(player.gunGameLevel);
      if (slot !== WEAPONS[targetWeapon].slot) return;
    } else if (this.mode === 'defuse') {
      if (slot === 1 && !player.hasPrimary) return;
      if (slot === 4 && !player.hasHe) return;
      if (slot === 5 && !player.hasFlash) return;
      if (slot === 6 && !player.hasSmoke) return;
      if (slot === 7 && !player.hasC4) return;
    } else {
      // TDM / FFA: enforce weapon preset
      if (!isSlotAllowedByPreset(this.weaponPreset, slot)) return;
      if (slot === 1 && !player.hasPrimary) return;
      if (slot === 4 && !player.hasHe) return;
      if (slot === 5 && !player.hasFlash) return;
      if (slot === 6 && !player.hasSmoke) return;
      if (slot === 7) return;
    }

    player.activeSlot = slot;
    if (slot === 1 || slot === 2 || slot === 3) {
      player.lastWeaponSlot = slot;
    }
    player.reloading = false;
    player.reloadRemainingSec = 0;
    player.scoped = false;
    player.prevFireHeld = false;
    player.sprayShotIndex = 0;
  }

  private getAmmoStateForActiveSlot(player: RoomPlayer): WeaponAmmoState | null {
    if (player.activeSlot === 1) return player.primaryAmmo;
    if (player.activeSlot === 2) return player.secondaryAmmo;
    return null;
  }

  private getActiveWeaponId(player: RoomPlayer): WeaponId {
    if (this.mode === 'gungame' && player.team !== 'spec') {
      return this.getGunGameWeapon(player.gunGameLevel);
    }
    return getWeaponBySlot(player.loadout, player.activeSlot);
  }

  private getGunGameWeapon(level: number): WeaponId {
    const idx = clamp(level - 1, 0, this.gunGameLadder.length - 1);
    return this.gunGameLadder[idx];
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
    player.sprayShotIndex = 0;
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
    // Keep GunGame reserve topped up so players never run dry mid-ladder
    if (this.mode === 'gungame' && ammo.reserve < weapon.magSize * 2) {
      ammo.reserve = weapon.reserveAmmo * 2;
    }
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
        this.tryStartReload(player);
        return;
      }

      player.spawnProtectionSec = 0;

      const wasScoped = player.scoped && weapon.canScope;
      ammo.mag -= 1;
      player.fireCooldowns.set(weaponId, getFireIntervalSec(weaponId));

      // Compute deterministic spray pattern offset + dynamic spread
      const shotIdx = Math.floor(player.sprayShotIndex);
      const spray = getSprayOffset(weaponId, shotIdx);
      const aimedYaw = normalizeYaw(player.physics.yaw + spray.yawOffsetRad);
      const aimedPitch = clampPitch(player.physics.pitch + spray.pitchOffsetRad);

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
      const baseLookDir = getLookDirection(aimedYaw, aimedPitch);

      player.sprayShotIndex += 1;
      player.timeSinceLastShotSec = 0;
      player.recoilBloom = Math.min(0.08, player.recoilBloom + weapon.recoilPitch * 0.65);
      if (weapon.canScope) {
        player.scoped = false;
      }

      const pellets = Math.max(1, weapon.pellets);
      const pelletSpread = spread + (weapon.pelletSpread ?? 0);
      const targets = this.buildHostileTargets(player);

      // Accumulate damage across all pellets so shotguns emit one consolidated hit/kill per victim
      const victimHits = new Map<
        string,
        { hpDamage: number; headshot: boolean }
      >();

      for (let i = 0; i < pellets; i++) {
        const shotDir = applySpread(baseLookDir, pellets > 1 ? pelletSpread : spread);
        const worldHit = raycastMap(origin, shotDir, weapon.range, this.map);
        const maxPlayerDist = worldHit ? worldHit.distance : weapon.range;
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
            pelletIndex: i,
          });

          if (victim && victim.alive && victim.spawnProtectionSec <= 0) {
            const rawDmg = headshot ? weapon.headDamage : weapon.damage;
            const { hpDamage, armorLoss } = calculateDamageWithArmor(
              rawDmg,
              headshot,
              weapon.armorPen,
              victim.armor,
              victim.hasHelmet,
            );
            victim.armor = Math.max(0, victim.armor - armorLoss);
            const existing = victimHits.get(victim.client.id);
            if (existing) {
              existing.hpDamage += hpDamage;
              existing.headshot = existing.headshot || headshot;
            } else {
              victimHits.set(victim.client.id, { hpDamage, headshot });
            }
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
            pelletIndex: i,
          });
        }
      }

      for (const [victimId, agg] of victimHits.entries()) {
        if (this.phase !== 'playing') break;
        const victim = this.players.get(victimId);
        if (victim && victim.alive && agg.hpDamage > 0) {
          this.applyResolvedDamage(player, victim, weaponId, agg.hpDamage, agg.headshot);
        }
      }

      if (ammo.mag <= 0 && ammo.reserve > 0 && player.alive && this.phase === 'playing') {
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
          pelletIndex: 0,
        });

        if (victim && victim.alive && victim.spawnProtectionSec <= 0) {
          const rawDmg = headshot ? weapon.headDamage : weapon.damage;
          this.applyDamageWithArmor(player, victim, weaponId, rawDmg, headshot);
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
          pelletIndex: 0,
        });
      }
      return;
    }

    if (weapon.kind === 'grenade' && weapon.grenadeType) {
      const gKind = weapon.grenadeType;
      if (gKind === 'he' && !player.hasHe) return;
      if (gKind === 'flash' && !player.hasFlash) return;
      if (gKind === 'smoke' && !player.hasSmoke) return;

      player.spawnProtectionSec = 0;
      player.fireCooldowns.set(weaponId, getFireIntervalSec(weaponId));

      if (gKind === 'he') {
        player.hasHe = false;
      } else if (gKind === 'flash') {
        player.hasFlash = false;
      } else {
        player.hasSmoke = false;
      }

      const eye = getEyePosition(player.physics, player.physics.crouched);
      const look = getLookDirection(player.physics.yaw, player.physics.pitch);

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

      // Switch cleanly back to a carried weapon slot
      player.activeSlot = this.pickFallbackWeaponSlot(player);
      player.scoped = false;
      player.reloading = false;
      player.reloadRemainingSec = 0;
    }
  }

  private pickFallbackWeaponSlot(player: RoomPlayer): WeaponSlot {
    if (player.lastWeaponSlot === 1 && player.hasPrimary) return 1;
    if (player.lastWeaponSlot === 2 && isSlotAllowedByPreset(this.weaponPreset, 2)) return 2;
    if (player.hasPrimary && isSlotAllowedByPreset(this.weaponPreset, 1)) return 1;
    if (isSlotAllowedByPreset(this.weaponPreset, 2)) return 2;
    return 3;
  }

  private buildHostileTargets(shooter: RoomPlayer): PlayerHitTarget[] {
    const targets: PlayerHitTarget[] = [];
    const isTeamMode = this.mode === 'tdm' || this.mode === 'defuse';
    for (const p of this.players.values()) {
      if (p.client.id === shooter.client.id || !p.alive || p.team === 'spec') continue;
      if (isTeamMode && p.team === shooter.team) continue;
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

  private stepSmokes(dt: number): void {
    if (this.smokes.length === 0) return;

    const remaining: ActiveSmoke[] = [];
    for (const s of this.smokes) {
      s.remainingSec -= dt;
      if (s.remainingSec > 0) {
        remaining.push(s);
      }
    }
    this.smokes = remaining;
  }

  private detonateGrenade(g: ActiveGrenade): void {
    const def = WEAPONS[g.kind];
    const radius =
      g.kind === 'smoke'
        ? (def.smokeRadius ?? 4.5)
        : (def.blastRadius ?? (g.kind === 'he' ? 6.5 : 14.0));
    const point: Vec3 = { x: g.x, y: g.y, z: g.z };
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

    if (g.kind === 'smoke') {
      const durationSec = this.smokeDurationSecOverride ?? def.smokeDurationSec ?? 15;
      const smokeId = `smk_${++this.smokeSeq}`;
      const smoke: ActiveSmoke = {
        id: smokeId,
        ownerId: g.ownerId,
        team: g.team,
        x: point.x,
        y: point.y,
        z: point.z,
        radius,
        remainingSec: durationSec,
        maxDurationSec: durationSec,
      };
      this.smokes.push(smoke);
      this.broadcastEvent({
        kind: 'smoke_deploy',
        smokeId,
        ownerId: g.ownerId,
        team: g.team,
        point,
        radius,
        durationSec,
      });
      this.markSnapshotDirty();
      return;
    }

    const owner = this.players.get(g.ownerId) ?? null;
    const isTeamMode = this.mode === 'tdm' || this.mode === 'defuse';

    if (g.kind === 'he') {
      for (const victim of this.players.values()) {
        if (!victim.alive || victim.team === 'spec' || this.phase !== 'playing') continue;
        const isSelf = victim.client.id === g.ownerId;
        if (!isSelf && isTeamMode && victim.team === g.team) continue;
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
        const rawDmg = def.damage * falloff;
        if (rawDmg > 0) {
          this.applyDamageWithArmor(owner, victim, 'he', rawDmg, false);
        }
      }
      return;
    }

    // Flashbang
    const maxBlindSec = def.maxBlindDurationSec ?? 3.2;
    for (const victim of this.players.values()) {
      if (!victim.alive || victim.team === 'spec') continue;
      const isSelf = victim.client.id === g.ownerId;
      if (!isSelf && isTeamMode && victim.team === g.team) continue;

      const eye = getEyePosition(victim.physics, victim.physics.crouched);
      const dx = losOrigin.x - eye.x;
      const dy = losOrigin.y - eye.y;
      const dz = losOrigin.z - eye.z;
      const distance = Math.hypot(dx, dy, dz);
      if (distance >= radius) continue;

      if (!hasLineOfSight(losOrigin, eye, this.map)) continue;

      const lookDir = getLookDirection(victim.physics.yaw, victim.physics.pitch);
      const toFlash =
        distance > 1e-5 ? { x: dx / distance, y: dy / distance, z: dz / distance } : lookDir;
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

      const intensity = round3(clamp(distFactor * angleFactor, 0, 1));
      const durationSec = round2(maxBlindSec * intensity);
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

  private applyDamageWithArmor(
    attacker: RoomPlayer | null,
    victim: RoomPlayer,
    weaponId: WeaponId,
    rawDamage: number,
    headshot: boolean,
  ): void {
    if (this.phase !== 'playing' || !victim.alive || rawDamage <= 0) return;
    const armorPen = WEAPONS[weaponId].armorPen;
    const { hpDamage, armorLoss } = calculateDamageWithArmor(
      rawDamage,
      headshot,
      armorPen,
      victim.armor,
      victim.hasHelmet,
    );
    victim.armor = Math.max(0, victim.armor - armorLoss);
    this.applyResolvedDamage(attacker, victim, weaponId, hpDamage, headshot);
  }

  private applyResolvedDamage(
    attacker: RoomPlayer | null,
    victim: RoomPlayer,
    weaponId: WeaponId,
    hpDamage: number,
    headshot: boolean,
  ): void {
    if (this.phase !== 'playing' || !victim.alive || hpDamage <= 0) return;

    victim.hp = Math.max(0, victim.hp - hpDamage);

    const attackerId = attacker ? attacker.client.id : victim.client.id;
    this.broadcastEvent({
      kind: 'hit',
      attackerId,
      victimId: victim.client.id,
      weaponId,
      damage: hpDamage,
      headshot,
      remainingHp: victim.hp,
    });

    if (victim.hp > 0) return;

    // Victim eliminated
    if (victim.hasC4) {
      this.dropBombFromPlayer(victim);
    }
    this.cancelBombActionForPlayer(victim.client.id);

    victim.alive = false;
    victim.diedThisRound = true;
    victim.hp = 0;
    victim.physics.vx = 0;
    victim.physics.vy = 0;
    victim.physics.vz = 0;
    victim.scoped = false;
    victim.reloading = false;
    victim.reloadRemainingSec = 0;
    victim.useHeld = false;
    victim.killStreak = 0;
    victim.respawnTimerSec = this.mode === 'defuse' ? 0 : this.respawnDelaySec;
    victim.deaths += 1;

    if (this.mode === 'defuse') {
      victim.hasPrimary = false;
      victim.armor = 0;
      victim.hasHelmet = false;
      victim.hasHe = false;
      victim.hasFlash = false;
      victim.hasSmoke = false;
      this.assignSpectateTarget(victim);
    }

    const isSelfKill = !attacker || attacker.client.id === victim.client.id;
    let killerStreak = 0;
    if (!isSelfKill && attacker) {
      attacker.kills += 1;
      attacker.killStreak += 1;
      killerStreak = attacker.killStreak;
      if (headshot) {
        attacker.headshots += 1;
      }
      if (this.mode === 'tdm') {
        if (attacker.team === 'ct') {
          this.scores.ct += 1;
        } else if (attacker.team === 't') {
          this.scores.t += 1;
        }
      } else if (this.mode === 'defuse') {
        const reward = WEAPONS[weaponId].killReward;
        attacker.money = Math.min(MAX_MONEY, attacker.money + reward);
      }
      this.statsStore?.recordKill(attacker.client.name, victim.client.name, headshot);
    } else {
      this.statsStore?.recordKill(victim.client.name, victim.client.name, false);
    }

    const attackerPos: Vec3 = attacker
      ? { x: attacker.physics.x, y: attacker.physics.y, z: attacker.physics.z }
      : { x: victim.physics.x, y: victim.physics.y, z: victim.physics.z };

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
      killerStreak,
      attackerPos,
    });

    // GunGame progression: killing with current ladder weapon levels up or wins on final knife kill
    if (this.mode === 'gungame' && !isSelfKill && attacker && attacker.team !== 'spec') {
      const currentLadderWeapon = this.getGunGameWeapon(attacker.gunGameLevel);
      if (weaponId === currentLadderWeapon) {
        if (attacker.gunGameLevel >= this.gunGameLadder.length) {
          this.broadcastRoomUpdated();
          this.endMatch('ffa', attacker.client.id, attacker.client.name);
          return;
        }
        attacker.gunGameLevel += 1;
        this.equipGunGameWeapon(attacker);
        const nextWeapon = this.getGunGameWeapon(attacker.gunGameLevel);
        this.broadcastEvent({
          kind: 'gun_game_level_up',
          playerId: attacker.client.id,
          playerName: attacker.client.name,
          level: attacker.gunGameLevel,
          maxLevel: this.gunGameLadder.length,
          weaponId: nextWeapon,
        });
      }
    }

    this.refreshAllSpectators();
    this.broadcastRoomUpdated();
    this.broadcastMatchState();

    if (this.mode === 'defuse') {
      this.checkDefuseElimination();
    } else {
      this.checkWinCondition();
    }

    if (this.phase === 'playing') {
      this.markSnapshotDirty();
    }
  }

  private stepDefuseRound(dt: number): void {
    this.timeRemainingSec = Math.max(0, this.timeRemainingSec - dt);

    if (this.roundPhase === 'round_end') {
      this.roundTimerSec = Math.max(0, this.roundTimerSec - dt);
      if (this.roundTimerSec <= 0) {
        if (
          this.scores.ct >= this.scoreLimit ||
          this.scores.t >= this.scoreLimit ||
          this.roundNumber >= this.getMaxRounds()
        ) {
          this.finishDefuseMatch();
        } else {
          this.startDefuseRound(this.roundNumber + 1);
        }
      }
      return;
    }

    // Buy phase countdown (players can still move & fight freely)
    if (this.roundPhase === 'buy') {
      this.buyTimeRemainingSec = Math.max(0, this.buyTimeRemainingSec - dt);
      if (this.buyTimeRemainingSec <= 0) {
        this.roundPhase = 'live';
        this.broadcastMatchState();
      }
    }

    // Update C4 state (carried / dropped / planting / planted / defusing / exploded)
    const roundEndedByBomb = this.stepBomb(dt);
    if (roundEndedByBomb || this.phase !== 'playing') {
      return;
    }

    // Round timer (suspended once bomb is planted — fuse timer takes over)
    if (this.bomb?.state === 'planted') {
      this.roundTimerSec = Math.max(0, this.bomb.fuseRemainingSec);
      return;
    }

    this.roundTimerSec = Math.max(0, this.roundTimerSec - dt);
    if (this.roundTimerSec <= 0) {
      this.endDefuseRound('ct', 'time_expired');
    }
  }

  private isPlayerPerformingBombAction(playerId: string): boolean {
    if (!this.bomb) return false;
    return (
      (this.bomb.planterId === playerId && this.bomb.plantElapsedSec > 0) ||
      (this.bomb.defuserId === playerId && this.bomb.defuseElapsedSec > 0)
    );
  }

  private cancelBombActionForPlayer(playerId: string): void {
    if (!this.bomb) return;
    let cancelled = false;
    if (this.bomb.planterId === playerId) {
      if (this.bomb.plantElapsedSec > 0) cancelled = true;
      this.bomb.planterId = null;
      this.bomb.plantElapsedSec = 0;
      if (this.bomb.state === 'carried') {
        this.bomb.site = null;
      }
    }
    if (this.bomb.defuserId === playerId) {
      if (this.bomb.defuseElapsedSec > 0) cancelled = true;
      this.bomb.defuserId = null;
      this.bomb.defuseElapsedSec = 0;
    }
    if (cancelled) {
      this.markSnapshotDirty();
    }
  }

  private clearBombActionInterruptFlags(): void {
    for (const p of this.players.values()) {
      p.bombActionInterrupted = false;
    }
  }

  private stepBomb(dt: number): boolean {
    if (!this.bomb) {
      this.clearBombActionInterruptFlags();
      return false;
    }

    try {
      if (this.bomb.state === 'carried') {
        const carrier = this.bomb.carrierId ? this.players.get(this.bomb.carrierId) : undefined;
        if (!carrier || !carrier.alive || carrier.team !== 't') {
          if (carrier) {
            this.dropBombFromPlayer(carrier);
          } else {
            this.bomb.state = 'dropped';
            this.bomb.carrierId = null;
            this.bomb.planterId = null;
            this.bomb.plantElapsedSec = 0;
          }
          return false;
        }

        this.bomb.x = carrier.physics.x;
        this.bomb.y = carrier.physics.y;
        this.bomb.z = carrier.physics.z;

        const site = getBombSiteAt(this.map, carrier.physics);
        const carrierHorizSpeed = Math.hypot(carrier.physics.vx, carrier.physics.vz);
        const carrierFiringNonC4 =
          carrier.prevFireHeld && WEAPONS[this.getActiveWeaponId(carrier)].kind !== 'c4';
        const canPlant =
          carrier.useHeld &&
          site !== null &&
          carrier.physics.onGround &&
          carrierHorizSpeed <= BOMB_ACTION_MAX_HORIZ_SPEED &&
          !carrier.bombActionInterrupted &&
          !carrierFiringNonC4;
        if (canPlant && site) {
          this.bomb.planterId = carrier.client.id;
          this.bomb.site = site.id;
          this.bomb.plantElapsedSec += dt;
          if (this.bomb.plantElapsedSec >= this.bombPlantTimeSec) {
            this.completeBombPlant(carrier, site.id);
          }
        } else {
          this.bomb.planterId = null;
          this.bomb.plantElapsedSec = 0;
          this.bomb.site = null;
        }
        return false;
      }

      if (this.bomb.state === 'dropped') {
        const bombPos: Vec3 = { x: this.bomb.x, y: this.bomb.y, z: this.bomb.z };
        for (const p of this.players.values()) {
          if (!p.alive || p.team !== 't') continue;
          if (dist3(p.physics, bombPos) <= BOMB_PICKUP_RADIUS) {
            this.bomb.state = 'carried';
            this.bomb.carrierId = p.client.id;
            this.bomb.planterId = null;
            this.bomb.plantElapsedSec = 0;
            this.bomb.site = null;
            p.hasC4 = true;
            this.broadcastEvent({
              kind: 'bomb_picked_up',
              carrierId: p.client.id,
              carrierName: p.client.name,
            });
            this.markSnapshotDirty();
            break;
          }
        }
        return false;
      }

      if (this.bomb.state === 'planted') {
        this.bomb.fuseRemainingSec = Math.max(0, this.bomb.fuseRemainingSec - dt);
        const bombPos: Vec3 = { x: this.bomb.x, y: this.bomb.y, z: this.bomb.z };

        const canPlayerDefuse = (p: RoomPlayer): boolean =>
          p.alive &&
          p.team === 'ct' &&
          p.useHeld &&
          p.physics.onGround &&
          Math.hypot(p.physics.vx, p.physics.vz) <= BOMB_ACTION_MAX_HORIZ_SPEED &&
          !p.bombActionInterrupted &&
          !p.prevFireHeld &&
          dist3(p.physics, bombPos) <= BOMB_DEFUSE_RADIUS;

        // Check existing or new CT defuser within 2.2m holding Use while stationary
        let defuser: RoomPlayer | null = null;
        if (this.bomb.defuserId) {
          const existing = this.players.get(this.bomb.defuserId);
          if (existing && canPlayerDefuse(existing)) {
            defuser = existing;
          }
        }

        if (!defuser) {
          for (const p of this.players.values()) {
            if (canPlayerDefuse(p)) {
              defuser = p;
              break;
            }
          }
        }

        if (defuser) {
          if (this.bomb.defuserId !== defuser.client.id) {
            this.bomb.defuserId = defuser.client.id;
            this.bomb.defuseElapsedSec = 0;
          }
          this.bomb.defuseElapsedSec += dt;
          if (this.bomb.defuseElapsedSec >= this.bombDefuseTimeSec) {
            this.completeBombDefuse(defuser);
            return true;
          }
        } else {
          this.bomb.defuserId = null;
          this.bomb.defuseElapsedSec = 0;
        }

        if (this.bomb.fuseRemainingSec <= 0) {
          this.detonateBomb();
          return true;
        }
      }

      return false;
    } finally {
      this.clearBombActionInterruptFlags();
    }
  }

  private assignBombToCarrier(carrier: RoomPlayer): void {
    for (const p of this.players.values()) {
      p.hasC4 = false;
    }
    carrier.hasC4 = true;
    this.bomb = {
      state: 'carried',
      carrierId: carrier.client.id,
      x: carrier.physics.x,
      y: carrier.physics.y,
      z: carrier.physics.z,
      site: null,
      fuseRemainingSec: this.bombFuseTimeSec,
      plantElapsedSec: 0,
      defuseElapsedSec: 0,
      planterId: null,
      defuserId: null,
    };
  }

  private dropBombFromPlayer(player: RoomPlayer): void {
    player.hasC4 = false;
    if (!this.bomb || this.bomb.state !== 'carried' || this.bomb.carrierId !== player.client.id) {
      return;
    }
    this.bomb.state = 'dropped';
    this.bomb.carrierId = null;
    this.bomb.planterId = null;
    this.bomb.plantElapsedSec = 0;
    this.bomb.site = null;
    this.bomb.x = player.physics.x;
    this.bomb.y = player.physics.y;
    this.bomb.z = player.physics.z;

    if (player.activeSlot === 7) {
      player.activeSlot = this.pickFallbackWeaponSlot(player);
    }

    this.broadcastEvent({
      kind: 'bomb_dropped',
      dropperId: player.client.id,
      point: { x: this.bomb.x, y: this.bomb.y, z: this.bomb.z },
    });
  }

  private completeBombPlant(planter: RoomPlayer, site: 'A' | 'B'): void {
    if (!this.bomb) return;
    planter.hasC4 = false;
    planter.money = Math.min(MAX_MONEY, planter.money + BOMB_PLANT_REWARD);
    if (planter.activeSlot === 7) {
      planter.activeSlot = this.pickFallbackWeaponSlot(planter);
    }

    this.bomb.state = 'planted';
    this.bomb.carrierId = null;
    this.bomb.planterId = null;
    this.bomb.plantElapsedSec = this.bombPlantTimeSec;
    this.bomb.site = site;
    this.bomb.x = planter.physics.x;
    this.bomb.y = planter.physics.y;
    this.bomb.z = planter.physics.z;
    this.bomb.fuseRemainingSec = this.bombFuseTimeSec;

    if (this.roundPhase === 'buy') {
      this.roundPhase = 'live';
      this.buyTimeRemainingSec = 0;
    }
    this.roundTimerSec = this.bombFuseTimeSec;

    this.broadcastEvent({
      kind: 'bomb_planted',
      planterId: planter.client.id,
      planterName: planter.client.name,
      site,
      point: { x: this.bomb.x, y: this.bomb.y, z: this.bomb.z },
      fuseSec: this.bombFuseTimeSec,
    });
    this.broadcastMatchState();
    this.markSnapshotDirty();
  }

  private completeBombDefuse(defuser: RoomPlayer): void {
    if (!this.bomb) return;
    const site = this.bomb.site ?? 'A';
    const point: Vec3 = { x: this.bomb.x, y: this.bomb.y, z: this.bomb.z };
    this.bomb.state = 'defused';
    this.bomb.defuseElapsedSec = this.bombDefuseTimeSec;
    this.bomb.defuserId = null;
    defuser.money = Math.min(MAX_MONEY, defuser.money + BOMB_DEFUSE_REWARD);

    this.broadcastEvent({
      kind: 'bomb_defused',
      defuserId: defuser.client.id,
      defuserName: defuser.client.name,
      site,
      point,
    });

    this.endDefuseRound('ct', 'bomb_defused');
  }

  private detonateBomb(): void {
    if (!this.bomb) return;
    const site = this.bomb.site ?? 'A';
    const point: Vec3 = { x: this.bomb.x, y: this.bomb.y, z: this.bomb.z };
    this.bomb.state = 'exploded';
    this.bomb.defuserId = null;
    this.bomb.fuseRemainingSec = 0;

    this.broadcastEvent({
      kind: 'bomb_exploded',
      site,
      point,
      radius: BOMB_BLAST_RADIUS,
    });

    // Apply heavy C4 explosion damage to players within blast radius
    for (const victim of this.players.values()) {
      if (!victim.alive || victim.team === 'spec') continue;
      const d = dist3(victim.physics, point);
      if (d >= BOMB_BLAST_RADIUS) continue;
      const dmg = Math.round(BOMB_CENTER_DAMAGE * (1 - d / BOMB_BLAST_RADIUS));
      if (dmg > 0) {
        victim.hp = Math.max(0, victim.hp - dmg);
        if (victim.hp <= 0) {
          victim.alive = false;
          victim.diedThisRound = true;
          victim.deaths += 1;
          victim.hasPrimary = false;
          victim.armor = 0;
          victim.hasHelmet = false;
          victim.hasHe = false;
          victim.hasFlash = false;
          victim.hasSmoke = false;
          victim.killStreak = 0;
        }
      }
    }

    this.endDefuseRound('t', 'bomb_exploded');
  }

  private checkDefuseElimination(): void {
    if (
      this.mode !== 'defuse' ||
      this.phase !== 'playing' ||
      this.roundPhase === 'round_end'
    ) {
      return;
    }

    // Critical guard: only check team elimination when BOTH teams started the round with >= 1 player
    if (!this.roundStartedWithCt || !this.roundStartedWithT) {
      return;
    }

    let aliveCt = 0;
    let aliveT = 0;
    for (const p of this.players.values()) {
      if (!p.alive) continue;
      if (p.team === 'ct') aliveCt += 1;
      else if (p.team === 't') aliveT += 1;
    }

    const bombPlanted = this.bomb?.state === 'planted';

    if (aliveCt === 0 && aliveT === 0) {
      if (bombPlanted) {
        this.endDefuseRound('t', 'elimination');
      } else {
        this.endDefuseRound('ct', 'elimination');
      }
      return;
    }

    if (aliveCt === 0) {
      this.endDefuseRound('t', 'elimination');
      return;
    }

    if (aliveT === 0 && !bombPlanted) {
      this.endDefuseRound('ct', 'elimination');
    }
  }

  private endDefuseRound(winner: 'ct' | 't' | 'draw', reason: RoundEndReason): void {
    if (this.roundPhase === 'round_end' || this.phase !== 'playing') return;

    this.roundPhase = 'round_end';
    this.buyTimeRemainingSec = 0;
    this.roundTimerSec = this.defuseRoundEndSec;

    if (winner === 'ct') {
      this.scores.ct += 1;
      const tLossBonus =
        ROUND_LOSS_BASE_REWARD +
        Math.min(MAX_LOSS_STREAK_BONUS_STEPS, this.tLossStreak) * ROUND_LOSS_STREAK_BONUS;
      this.ctLossStreak = 0;
      this.tLossStreak = Math.min(MAX_LOSS_STREAK_BONUS_STEPS, this.tLossStreak + 1);
      for (const p of this.players.values()) {
        if (p.team === 'ct') {
          p.money = Math.min(MAX_MONEY, p.money + ROUND_WIN_REWARD);
        } else if (p.team === 't') {
          p.money = Math.min(MAX_MONEY, p.money + tLossBonus);
        }
      }
    } else if (winner === 't') {
      this.scores.t += 1;
      const ctLossBonus =
        ROUND_LOSS_BASE_REWARD +
        Math.min(MAX_LOSS_STREAK_BONUS_STEPS, this.ctLossStreak) * ROUND_LOSS_STREAK_BONUS;
      this.tLossStreak = 0;
      this.ctLossStreak = Math.min(MAX_LOSS_STREAK_BONUS_STEPS, this.ctLossStreak + 1);
      for (const p of this.players.values()) {
        if (p.team === 't') {
          p.money = Math.min(MAX_MONEY, p.money + ROUND_WIN_REWARD);
        } else if (p.team === 'ct') {
          p.money = Math.min(MAX_MONEY, p.money + ctLossBonus);
        }
      }
    }

    this.broadcastEvent({
      kind: 'round_end',
      roundNumber: this.roundNumber,
      winner,
      reason,
      scores: { ct: this.scores.ct, t: this.scores.t },
    });

    if (
      this.scores.ct >= this.scoreLimit ||
      this.scores.t >= this.scoreLimit ||
      this.roundNumber >= this.getMaxRounds()
    ) {
      this.finishDefuseMatch();
      return;
    }

    this.broadcastMatchState();
    this.broadcastRoomUpdated();
    this.markSnapshotDirty();
  }

  private finishDefuseMatch(): void {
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
  }

  private startDefuseRound(nextRoundNumber: number): void {
    this.roundNumber = nextRoundNumber;
    this.roundPhase = 'buy';
    this.buyTimeRemainingSec = this.defuseBuyTimeSec;
    this.roundTimerSec = this.defuseRoundTimeSec;
    this.grenades = [];
    this.smokes = [];
    this.bomb = null;

    const aliveTPlayers: RoomPlayer[] = [];
    let ctCount = 0;
    let tCount = 0;

    for (const p of this.players.values()) {
      p.hasC4 = false;
      p.killStreak = 0;
      p.diedThisRound = false;
      p.bombActionInterrupted = false;
      if (p.team === 'spec') {
        this.enterSpectatorState(p);
        continue;
      }

      const survived = p.alive && nextRoundNumber > 1;
      if (p.team === 'ct') ctCount += 1;
      else if (p.team === 't') tCount += 1;

      this.spawnPlayer(p, true, { freshDefuseGear: !survived });
      if (p.team === 't') {
        aliveTPlayers.push(p);
      }
    }

    this.roundStartedWithCt = ctCount > 0;
    this.roundStartedWithT = tCount > 0;

    if (aliveTPlayers.length > 0) {
      const carrier = aliveTPlayers[Math.floor(Math.random() * aliveTPlayers.length)];
      this.assignBombToCarrier(carrier);
    }

    this.refreshAllSpectators();
    this.broadcastEvent({
      kind: 'round_start',
      roundNumber: this.roundNumber,
      maxRounds: this.getMaxRounds(),
      buyTimeSec: this.defuseBuyTimeSec,
    });
    this.broadcastMatchState();
    this.broadcastRoomUpdated();
    this.markSnapshotDirty();
  }

  private checkWinCondition(): void {
    if (this.phase !== 'playing' || this.mode === 'defuse') return;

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

    if (this.mode === 'ffa') {
      for (const p of this.players.values()) {
        if (p.team !== 'spec' && p.kills >= this.scoreLimit) {
          this.endMatch('ffa', p.client.id, p.client.name);
          return;
        }
      }
    }
  }

  private finishMatchByTimeLimit(): void {
    if (this.mode === 'tdm' || this.mode === 'defuse') {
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

    // FFA / GunGame
    const ranked = Array.from(this.players.values())
      .filter((p) => p.team !== 'spec')
      .sort((a, b) => {
        if (this.mode === 'gungame' && b.gunGameLevel !== a.gunGameLevel) {
          return b.gunGameLevel - a.gunGameLevel;
        }
        if (b.kills !== a.kills) return b.kills - a.kills;
        return a.deaths - b.deaths;
      });
    if (ranked.length === 0) {
      this.endMatch('draw', null, null);
    } else if (
      ranked.length >= 2 &&
      ranked[0].gunGameLevel === ranked[1].gunGameLevel &&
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
      if (p.team === 'spec') continue;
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
    this.roundTimerSec = this.matchEndCountdownSec;
    this.buyTimeRemainingSec = 0;
    this.grenades = [];
    this.smokes = [];

    // Persist match participation & win stats
    const participants: Array<{ name: string; won: boolean }> = [];
    for (const p of this.players.values()) {
      if (p.team === 'spec') continue;
      let won = false;
      if (this.mode === 'tdm' || this.mode === 'defuse') {
        won = winner === p.team;
      } else {
        won = winnerPlayerId !== null && p.client.id === winnerPlayerId;
      }
      participants.push({ name: p.client.name, won });
    }
    this.statsStore?.recordMatchResult(participants);

    this.broadcastEvent({
      kind: 'match_end',
      winner,
      winnerPlayerId,
      winnerPlayerName,
    });
    this.broadcastMatchState();
    this.broadcastRoomUpdated();
    this.markSnapshotDirty();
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
    this.smokes = [];
    this.bomb = null;
    this.ctLossStreak = 0;
    this.tLossStreak = 0;

    for (const p of this.players.values()) {
      p.kills = 0;
      p.deaths = 0;
      p.headshots = 0;
      p.killStreak = 0;
      p.hasC4 = false;
      p.diedThisRound = false;
      p.bombActionInterrupted = false;
      p.gunGameLevel = this.mode === 'gungame' && p.team !== 'spec' ? 1 : 0;
      if (this.mode === 'defuse') {
        p.money = START_MONEY;
      }
    }

    if (this.mode === 'defuse') {
      this.broadcastEvent({
        kind: 'match_start',
        mapId: this.mapId,
        mode: this.mode,
      });
      this.startDefuseRound(1);
      this.onSummaryChange?.();
      return;
    }

    this.roundNumber = 1;
    this.roundPhase = 'live';
    this.roundTimerSec = this.timeLimitSec;
    this.buyTimeRemainingSec = 0;

    for (const p of this.players.values()) {
      if (p.team === 'spec') {
        this.enterSpectatorState(p);
      } else {
        this.spawnPlayer(p, true);
      }
    }

    this.refreshAllSpectators();
    this.broadcastEvent({
      kind: 'match_start',
      mapId: this.mapId,
      mode: this.mode,
    });
    this.broadcastMatchState();
    this.broadcastRoomUpdated();
    this.markSnapshotDirty();
    this.onSummaryChange?.();
  }

  private createInitialLoadout(team: Team): Loadout {
    const base = getDefaultLoadoutForTeam(team);
    if (this.mode === 'defuse') {
      return { primary: base.primary, secondary: 'usp' };
    }
    const presetDef = WEAPON_PRESETS[this.weaponPreset];
    return {
      primary: presetDef.forcedPrimary ?? base.primary,
      secondary: presetDef.forcedSecondary ?? base.secondary,
    };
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
      player.sprayShotIndex = 0;
    }
  }

  private equipGunGameWeapon(player: RoomPlayer): void {
    const weaponId = this.getGunGameWeapon(player.gunGameLevel);
    const def = WEAPONS[weaponId];

    if (isPrimaryWeapon(weaponId)) {
      player.loadout.primary = weaponId;
      player.hasPrimary = true;
      player.primaryAmmo = createAmmoForWeapon(weaponId, 2);
      player.activeSlot = 1;
      player.lastWeaponSlot = 1;
    } else if (isSecondaryWeapon(weaponId)) {
      player.loadout.secondary = weaponId;
      player.hasPrimary = false;
      player.secondaryAmmo = createAmmoForWeapon(weaponId, 2);
      player.activeSlot = 2;
      player.lastWeaponSlot = 2;
    } else {
      player.hasPrimary = false;
      player.activeSlot = 3;
      player.lastWeaponSlot = 3;
    }

    player.reloading = false;
    player.reloadRemainingSec = 0;
    player.scoped = false;
    player.sprayShotIndex = 0;
    player.fireCooldowns.delete(weaponId);
    // Keep activeSlot aligned with weapon def slot
    player.activeSlot = def.slot;
  }

  private spawnPlayer(
    player: RoomPlayer,
    emitEvent: boolean,
    options?: { freshDefuseGear?: boolean },
  ): void {
    if (player.team === 'spec') {
      this.enterSpectatorState(player);
      return;
    }

    let loadoutChanged = false;
    if (player.pendingLoadout && this.mode !== 'defuse' && this.mode !== 'gungame') {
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
    player.flashBlindSec = 0;
    player.recoilBloom = 0;
    player.sprayShotIndex = 0;
    player.timeSinceLastShotSec = 1;
    player.reloading = false;
    player.reloadRemainingSec = 0;
    player.scoped = false;
    player.fireCooldowns.clear();
    player.prevFireHeld = false;
    player.useHeld = false;
    player.spectatingTargetId = null;
    player.inputQueue = [];
    player.inputTimeBudgetSec = INITIAL_INPUT_BUDGET_SEC;
    player.lastInputTick = this.tickNumber;

    if (this.mode === 'defuse') {
      player.spawnProtectionSec = 0;
      if (options?.freshDefuseGear !== false) {
        player.hasPrimary = false;
        player.loadout.secondary = 'usp';
        player.armor = 0;
        player.hasHelmet = false;
        player.hasHe = false;
        player.hasFlash = false;
        player.hasSmoke = false;
      }
      player.primaryAmmo = createAmmoForWeapon(player.loadout.primary);
      player.secondaryAmmo = createAmmoForWeapon(player.loadout.secondary);
      player.activeSlot = player.hasPrimary ? 1 : 2;
      player.lastWeaponSlot = player.hasPrimary ? 1 : 2;
    } else if (this.mode === 'gungame') {
      player.spawnProtectionSec = this.spawnProtectionSec;
      player.armor = MAX_PLAYER_ARMOR;
      player.hasHelmet = true;
      player.hasHe = false;
      player.hasFlash = false;
      player.hasSmoke = false;
      player.hasC4 = false;
      if (player.gunGameLevel <= 0) {
        player.gunGameLevel = 1;
      }
      this.equipGunGameWeapon(player);
    } else {
      // TDM / FFA with WeaponPreset enforcement
      const presetDef = WEAPON_PRESETS[this.weaponPreset];
      if (presetDef.forcedPrimary) {
        player.loadout.primary = presetDef.forcedPrimary;
      }
      if (presetDef.forcedSecondary) {
        player.loadout.secondary = presetDef.forcedSecondary;
      }
      player.spawnProtectionSec = this.spawnProtectionSec;
      player.armor = MAX_PLAYER_ARMOR;
      player.hasHelmet = true;
      player.hasPrimary = isSlotAllowedByPreset(this.weaponPreset, 1);
      player.primaryAmmo = createAmmoForWeapon(player.loadout.primary);
      player.secondaryAmmo = createAmmoForWeapon(player.loadout.secondary);
      const startSlot = getDefaultSlotForPreset(this.weaponPreset);
      player.activeSlot = startSlot;
      player.lastWeaponSlot = (startSlot === 1 || startSlot === 2 || startSlot === 3
        ? startSlot
        : 3) as 1 | 2 | 3;
      player.hasHe = presetDef.allowGrenades;
      player.hasFlash = presetDef.allowGrenades;
      player.hasSmoke = presetDef.allowGrenades;
      player.hasC4 = false;
    }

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

  private enterSpectatorState(player: RoomPlayer): void {
    player.alive = false;
    player.hp = 0;
    player.armor = 0;
    player.hasHelmet = false;
    player.hasC4 = false;
    player.respawnTimerSec = 0;
    player.spawnProtectionSec = 0;
    player.scoped = false;
    player.reloading = false;
    player.reloadRemainingSec = 0;
    player.useHeld = false;
    player.physics.vx = 0;
    player.physics.vy = 0;
    player.physics.vz = 0;
    this.assignSpectateTarget(player);
  }

  private enterDeadSpectateState(player: RoomPlayer): void {
    player.alive = false;
    player.hp = 0;
    player.respawnTimerSec = 0;
    player.spawnProtectionSec = 0;
    player.scoped = false;
    player.reloading = false;
    player.reloadRemainingSec = 0;
    player.useHeld = false;
    this.assignSpectateTarget(player);
  }

  private getSpectateCandidates(viewer: RoomPlayer): string[] {
    const teammates: string[] = [];
    const others: string[] = [];
    for (const p of this.players.values()) {
      if (p.client.id === viewer.client.id || p.team === 'spec' || !p.alive) continue;
      if (this.mode === 'defuse' && viewer.team !== 'spec' && p.team === viewer.team) {
        teammates.push(p.client.id);
      } else {
        others.push(p.client.id);
      }
    }
    if (this.mode === 'defuse' && viewer.team !== 'spec' && teammates.length > 0) {
      return teammates;
    }
    return [...teammates, ...others];
  }

  private assignSpectateTarget(viewer: RoomPlayer): void {
    const candidates = this.getSpectateCandidates(viewer);
    if (candidates.length === 0) {
      viewer.spectatingTargetId = null;
      return;
    }
    if (viewer.spectatingTargetId && candidates.includes(viewer.spectatingTargetId)) {
      return;
    }
    viewer.spectatingTargetId = candidates[0];
  }

  private refreshAllSpectators(): void {
    for (const p of this.players.values()) {
      if (p.team === 'spec' || (!p.alive && this.mode === 'defuse')) {
        this.assignSpectateTarget(p);
      } else if (p.alive) {
        p.spectatingTargetId = null;
      }
    }
  }

  private pickSpawnPoint(player: RoomPlayer): SpawnPoint {
    const isTeamMode = this.mode === 'tdm' || this.mode === 'defuse';
    const pool = !isTeamMode
      ? this.map.spawns.ffa
      : player.team === 'ct'
        ? this.map.spawns.ct
        : this.map.spawns.t;

    const livingEnemies: RoomPlayer[] = [];
    const allLivingOthers: RoomPlayer[] = [];
    for (const other of this.players.values()) {
      if (other.client.id === player.client.id || !other.alive || other.team === 'spec') continue;
      allLivingOthers.push(other);
      if (!isTeamMode || other.team !== player.team) {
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
        const d = Math.hypot(
          sp.x - other.physics.x,
          sp.y - other.physics.y,
          sp.z - other.physics.z,
        );
        if (d < minAnyDist) minAnyDist = d;
      }

      let minEnemyDist = Infinity;
      for (const enemy of livingEnemies) {
        const d = Math.hypot(
          sp.x - enemy.physics.x,
          sp.y - enemy.physics.y,
          sp.z - enemy.physics.z,
        );
        if (d < minEnemyDist) minEnemyDist = d;
      }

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

  private countActivePlayers(): number {
    let count = 0;
    for (const p of this.players.values()) {
      if (p.team !== 'spec') count += 1;
    }
    return count;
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
    if (requestedTeam === 'spec') return 'spec';
    if (this.mode === 'ffa' || this.mode === 'gungame') return 'ffa';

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
    if (this.mode === 'ffa' || this.mode === 'gungame') {
      for (const p of this.players.values()) {
        if (p.team !== 'spec') {
          p.team = 'ffa';
        }
      }
      return;
    }
    let idx = 0;
    for (const p of this.players.values()) {
      if (p.team === 'spec') continue;
      p.team = idx % 2 === 0 ? 'ct' : 't';
      idx += 1;
    }
  }

  private buildBombSnapshot(): BombSnapshot | null {
    if (this.mode !== 'defuse' || !this.bomb) return null;
    return {
      state: this.bomb.state,
      carrierId: this.bomb.carrierId,
      x: this.bomb.x,
      y: this.bomb.y,
      z: this.bomb.z,
      site: this.bomb.site,
      fuseRemainingSec: Math.max(0, round2(this.bomb.fuseRemainingSec)),
      plantProgress: round3(clamp(this.bomb.plantElapsedSec / this.bombPlantTimeSec, 0, 1)),
      defuseProgress: round3(clamp(this.bomb.defuseElapsedSec / this.bombDefuseTimeSec, 0, 1)),
      planterId: this.bomb.planterId,
      defuserId: this.bomb.defuserId,
    };
  }

  private buildPlayerSnapshot(p: RoomPlayer): PlayerSnapshot {
    const weaponId = this.getActiveWeaponId(p);
    let ammoInMag = 0;
    let ammoReserve = 0;
    if (p.activeSlot === 1 && p.hasPrimary) {
      ammoInMag = p.primaryAmmo.mag;
      ammoReserve = p.primaryAmmo.reserve;
    } else if (p.activeSlot === 2) {
      ammoInMag = p.secondaryAmmo.mag;
      ammoReserve = p.secondaryAmmo.reserve;
    } else if (p.activeSlot === 4) {
      ammoInMag = p.hasHe ? 1 : 0;
    } else if (p.activeSlot === 5) {
      ammoInMag = p.hasFlash ? 1 : 0;
    } else if (p.activeSlot === 6) {
      ammoInMag = p.hasSmoke ? 1 : 0;
    } else if (p.activeSlot === 7) {
      ammoInMag = p.hasC4 ? 1 : 0;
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
      armor: p.armor,
      hasHelmet: p.hasHelmet,
      money: p.money,
      alive: p.alive,
      respawnTimerSec: round2(p.respawnTimerSec),
      activeSlot: p.activeSlot,
      weaponId,
      ammoInMag,
      ammoReserve,
      reloading: p.reloading,
      reloadRemainingSec: round2(p.reloadRemainingSec),
      scoped: p.scoped,
      hasPrimary: p.hasPrimary,
      hasHe: p.hasHe,
      hasFlash: p.hasFlash,
      hasSmoke: p.hasSmoke,
      hasC4: p.hasC4,
      flashBlindSec: round2(p.flashBlindSec),
      kills: p.kills,
      deaths: p.deaths,
      gunGameLevel: p.gunGameLevel,
      killStreak: p.killStreak,
      spectatingTargetId: p.spectatingTargetId,
      lastProcessedInputSeq: p.lastProcessedInputSeq,
    };
  }

  private markSnapshotDirty(): void {
    this.snapshotDirty = true;
  }

  private getSimServerTimeMs(): number {
    if (this.loopEpochMs === 0) {
      this.loopEpochMs = Date.now() - this.tickNumber * this.fixedDt * 1000;
    }
    const simMs = Math.round(this.loopEpochMs + this.tickNumber * this.fixedDt * 1000);
    if (simMs <= this.lastBroadcastServerTimeMs) {
      this.lastBroadcastServerTimeMs += 1;
      return this.lastBroadcastServerTimeMs;
    }
    this.lastBroadcastServerTimeMs = simMs;
    return simMs;
  }

  private broadcastSnapshot(): void {
    this.snapshotDirty = false;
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
      fuseRemainingSec: Math.max(0, round2(g.fuseRemainingSec)),
    }));

    this.broadcast({
      type: 'snapshot',
      tick: this.tickNumber,
      serverTime: this.getSimServerTimeMs(),
      match: this.getMatchState(),
      players,
      grenades,
      smokes: this.getSmokeSnapshots(),
      bomb: this.buildBombSnapshot(),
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
    if (this.players.size === 0) return;
    let raw: string | null = null;
    for (const p of this.players.values()) {
      if (p.client.sendRaw) {
        if (raw === null) raw = JSON.stringify(msg);
        p.client.sendRaw(raw);
      } else {
        p.client.send(msg);
      }
    }
  }
}
