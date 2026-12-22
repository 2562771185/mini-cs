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
  getBombDefaultLoadoutForTeam,
  getDefaultLoadoutForTeam,
  getWeaponBySlot,
  isPrimaryWeapon,
  isSecondaryWeapon,
} from '../shared/weapons';
import type { GrenadeWeaponId, WeaponId, WeaponSlot } from '../shared/weapons';
import {
  BUY_ITEMS,
  ECONOMY_CONFIG,
  GRENADE_CONFIG,
  MOVEMENT_CONFIG,
  ROUND_CONFIG,
  getEffectiveWeapon,
  getTacticalWeaponStats,
  setWeaponDebugOverride,
} from '../shared/config';
import type { BuyItemId, RoundConfig } from '../shared/config';
import {
  calculateDamage,
  createRecoilTrack,
  raycastPlayerParts,
  raycastWorldPenetrable,
  registerRecoilShot,
  stepRecoilRecovery,
} from '../shared/combat';
import type { RecoilTrack } from '../shared/combat';
import { getSourceEyePosition, stepSourcePhysics } from '../shared/movement';
import type { SourcePlayerState } from '../shared/movement';
import type {
  BombCarrierState,
  BombMatchInfo,
  BombRoundEndReason,
  BombRoundPhase,
} from '../shared/protocol';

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
  /** Optional overrides for bomb round timings (used by tests). */
  roundConfig?: Partial<RoundConfig>;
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
  hasSmoke: boolean;
  hasMolotov: boolean;
  hasIncendiary: boolean;
  hasDecoy: boolean;
  knifeSkin: string;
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
  // --- Bomb mode state ---
  money: number;
  armor: number;
  hasPrimary: boolean;
  hasDefuseKit: boolean;
  hasBomb: boolean;
  bombAction: 'plant' | 'defuse' | null;
  bombActionRemainingSec: number;
  bombActionTotalSec: number;
  recoilTrack: RecoilTrack;
}

interface BombRoundState {
  roundNumber: number;
  phase: BombRoundPhase;
  phaseRemainingSec: number;
  bombTimerSec: number;
  bombState: BombCarrierState;
  bombSite: 'A' | 'B' | null;
  bombPos: Vec3 | null;
  bombCarrierId: string | null;
  roundWinner: Team | null;
  roundEndReason: BombRoundEndReason;
  lossStreak: { ct: number; t: number };
  bombWasPlanted: boolean;
  planterId: string | null;
  defuserId: string | null;
}

function createInitialBombState(): BombRoundState {
  return {
    roundNumber: 1,
    phase: 'warmup',
    phaseRemainingSec: 0,
    bombTimerSec: 0,
    bombState: 'none',
    bombSite: null,
    bombPos: null,
    bombCarrierId: null,
    roundWinner: null,
    roundEndReason: null,
    lossStreak: { ct: 0, t: 0 },
    bombWasPlanted: false,
    planterId: null,
    defuserId: null,
  };
}

const DEG_TO_RAD = Math.PI / 180;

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

interface ActiveSmokeCloud {
  x: number;
  y: number;
  z: number;
  radius: number;
  remainingSec: number;
}

interface ActiveFireArea {
  ownerId: string;
  team: Team;
  weaponId: GrenadeWeaponId;
  x: number;
  y: number;
  z: number;
  radius: number;
  remainingSec: number;
  nextTickSec: number;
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
  private smokeClouds: ActiveSmokeCloud[] = [];
  private fireAreas: ActiveFireArea[] = [];
  private grenadeSeq = 0;
  private readonly roundCfg: RoundConfig;
  private bomb: BombRoundState = createInitialBombState();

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
    this.roundCfg = { ...ROUND_CONFIG, ...(config.roundConfig ?? {}) };
  }

  /** Effective weapon definition for the current mode (legacy WEAPONS unchanged for TDM/FFA). */
  private getWeaponDef(weaponId: WeaponId) {
    return getEffectiveWeapon(weaponId, this.mode);
  }

  private createAmmo(weaponId: WeaponId): WeaponAmmoState {
    const def = this.getWeaponDef(weaponId);
    return { mag: def.magSize, reserve: def.reserveAmmo };
  }

  private stepMovement(state: PlayerPhysicsState, input: Parameters<typeof stepPlayerPhysics>[1], dt: number): PlayerPhysicsState {
    if (this.mode === 'bomb') {
      return stepSourcePhysics(state as SourcePlayerState, input, dt, this.map);
    }
    return stepPlayerPhysics(state, input, dt, this.map);
  }

  private getBombSites() {
    if (this.map.bombSites && this.map.bombSites.length > 0) return this.map.bombSites;
    const cx = (this.map.bounds.minX + this.map.bounds.maxX) / 2;
    const cz = (this.map.bounds.minZ + this.map.bounds.maxZ) / 2;
    return [
      {
        name: 'A' as const,
        center: { x: cx, y: 0, z: cz },
        minX: cx - 8,
        maxX: cx + 8,
        minZ: cz - 8,
        maxZ: cz + 8,
        radiusM: 8,
      },
    ];
  }

  private findBombSiteAt(x: number, z: number): 'A' | 'B' | null {
    for (const site of this.getBombSites()) {
      if (x >= site.minX && x <= site.maxX && z >= site.minZ && z <= site.maxZ) {
        return site.name;
      }
    }
    return null;
  }

  private getBombMatchInfo(): BombMatchInfo {
    const b = this.bomb;
    return {
      roundNumber: b.roundNumber,
      roundPhase: b.phase,
      phaseRemainingSec: Math.max(0, Number(b.phaseRemainingSec.toFixed(2))),
      bombTimerSec: Math.max(0, Number(b.bombTimerSec.toFixed(2))),
      bombState: b.bombState,
      bombSite: b.bombSite,
      bombPos: b.bombPos ? { ...b.bombPos } : null,
      roundWinner: b.roundWinner,
      roundEndReason: b.roundEndReason,
      roundsToWin: this.roundCfg.roundsToWin,
      lossStreak: { ...b.lossStreak },
    };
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
    const state: MatchState = {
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
    if (this.mode === 'bomb') {
      state.bomb = this.getBombMatchInfo();
    }
    return state;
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
    const defaultLoadout =
      this.mode === 'bomb' ? getBombDefaultLoadoutForTeam(team) : getDefaultLoadoutForTeam(team);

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
      hasHe: false,
      hasFlash: false,
      hasSmoke: false,
      hasMolotov: false,
      hasIncendiary: false,
      hasDecoy: false,
      knifeSkin: 'default',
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
      money: ECONOMY_CONFIG.startMoney,
      armor: 0,
      hasPrimary: false,
      hasDefuseKit: false,
      hasBomb: false,
      bombAction: null,
      bombActionRemainingSec: 0,
      bombActionTotalSec: 0,
      recoilTrack: createRecoilTrack(),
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
      this.clearAreaEffects();
      startedMatch = true;
    }

    this.players.set(client.id, player);
    client.roomId = this.id;

    // Spawn player immediately at safe spawn point
    this.spawnPlayer(player, false);

    if (this.mode === 'bomb' && startedMatch) {
      this.initBombMatchState();
    } else if (
      this.mode === 'bomb' &&
      this.bomb.phase === 'warmup' &&
      this.bomb.bombState === 'none' &&
      team === 't'
    ) {
      // T joining after match start: nobody else can carry the C4.
      this.assignBombCarrier();
    }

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
      if (this.mode === 'bomb') {
        this.broadcastEvent({
          kind: 'round_start',
          roundNumber: this.bomb.roundNumber,
          scores: { ct: this.scores.ct, t: this.scores.t },
        });
      }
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

    if (this.mode === 'bomb' && player.hasBomb) {
      this.bomb.bombState = 'dropped';
      this.bomb.bombCarrierId = null;
      this.bomb.bombPos = { x: player.physics.x, y: player.physics.y, z: player.physics.z };
      this.broadcastEvent({ kind: 'bomb_dropped', pos: { ...this.bomb.bombPos } });
    }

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
    this.clearAreaEffects();
    this.tickNumber = 0;
    if (this.mode === 'bomb') {
      this.bomb = createInitialBombState();
    }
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
    if (this.mode === 'bomb') return; // Bomb mode equipment is bought with economy money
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

    if (
      settings.mode !== undefined &&
      settings.mode !== 'tdm' &&
      settings.mode !== 'ffa' &&
      settings.mode !== 'bomb'
    ) {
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

  /** Bomb mode: buy a weapon / armor / defuse kit during warmup or buy phase. */
  public handleBuy(playerId: string, item: string): void {
    const player = this.players.get(playerId);
    if (!player) return;

    if (this.mode !== 'bomb') {
      player.client.send({
        type: 'error',
        code: 'INVALID_MODE',
        message: 'Buying is only available in bomb mode.',
      });
      return;
    }
    if (
      this.phase !== 'playing' ||
      !(this.bomb.phase === 'warmup' || this.bomb.phase === 'buy')
    ) {
      player.client.send({
        type: 'error',
        code: 'BUY_CLOSED',
        message: '购买阶段已结束。',
      });
      return;
    }
    if (!player.alive) return;

    const def = BUY_ITEMS[item as BuyItemId];
    if (!def) {
      player.client.send({ type: 'error', code: 'INVALID_ITEM', message: 'Unknown buy item.' });
      return;
    }
    if (def.teamOnly && def.teamOnly !== player.team) {
      player.client.send({ type: 'error', code: 'WRONG_TEAM', message: '该装备不属于当前阵营。' });
      return;
    }
    if (player.money < def.price) {
      player.client.send({ type: 'error', code: 'NOT_ENOUGH_MONEY', message: '金钱不足。' });
      return;
    }
    if (def.kind === 'defuse' && player.hasDefuseKit) return;
    if (def.kind === 'armor' && player.armor >= 100) return;
    if (
      def.kind === 'primary' &&
      def.weaponId &&
      player.hasPrimary &&
      player.loadout.primary === def.weaponId
    ) {
      return;
    }
    if (
      def.kind === 'secondary' &&
      def.weaponId &&
      player.loadout.secondary === def.weaponId
    ) {
      return;
    }
    if (def.kind === 'grenade' && def.grenadeType && this.playerHasGrenade(player, def.grenadeType)) {
      return;
    }
    if (def.kind === 'knifeSkin' && def.knifeSkin && player.knifeSkin === def.knifeSkin) {
      return;
    }

    if (def.kind === 'defuse') {
      player.hasDefuseKit = true;
    } else if (def.kind === 'armor') {
      player.armor = 100;
    } else if (def.kind === 'primary' && def.weaponId) {
      player.loadout.primary = def.weaponId as Loadout['primary'];
      player.hasPrimary = true;
      player.primaryAmmo = this.createAmmo(def.weaponId);
      player.activeSlot = 1;
      player.lastWeaponSlot = 1;
      player.reloading = false;
      player.reloadRemainingSec = 0;
      player.scoped = false;
    } else if (def.kind === 'secondary' && def.weaponId) {
      player.loadout.secondary = def.weaponId as Loadout['secondary'];
      player.secondaryAmmo = this.createAmmo(def.weaponId);
      if (player.activeSlot === 2) {
        player.reloading = false;
        player.reloadRemainingSec = 0;
        player.scoped = false;
      }
    } else if (def.kind === 'grenade' && def.grenadeType) {
      this.setGrenadeOwned(player, def.grenadeType, true);
    } else if (def.kind === 'knifeSkin' && def.knifeSkin) {
      player.knifeSkin = def.knifeSkin;
    }

    player.money = Math.max(0, player.money - def.price);
    this.broadcastEvent({ kind: 'buy', playerId: player.client.id, item: def.id });
    this.broadcastRoomUpdated();
    this.broadcastSnapshot();
  }

  /** Debug panel: live-tune weapon damage / fire rate. Applies to all modes until reset. */
  public handleDebugSet(
    playerId: string,
    patch: {
      weaponId: string;
      damage?: number;
      fireRateRpm?: number;
      headshotMultiplier?: number;
      reloadTimeSec?: number;
      magSize?: number;
    },
  ): void {
    const player = this.players.get(playerId);
    if (!player) return;
    if (!(patch.weaponId in WEAPONS)) return;
    const weaponId = patch.weaponId as WeaponId;
    const next: {
      damage?: number;
      fireRateRpm?: number;
      headshotMultiplier?: number;
      reloadTimeSec?: number;
      magSize?: number;
    } = {};
    if (typeof patch.damage === 'number' && Number.isFinite(patch.damage)) {
      next.damage = clamp(patch.damage, 1, 1000);
    }
    if (typeof patch.fireRateRpm === 'number' && Number.isFinite(patch.fireRateRpm)) {
      next.fireRateRpm = clamp(patch.fireRateRpm, 10, 3000);
    }
    if (
      typeof patch.headshotMultiplier === 'number' &&
      Number.isFinite(patch.headshotMultiplier)
    ) {
      next.headshotMultiplier = clamp(patch.headshotMultiplier, 1, 10);
    }
    if (typeof patch.reloadTimeSec === 'number' && Number.isFinite(patch.reloadTimeSec)) {
      next.reloadTimeSec = clamp(patch.reloadTimeSec, 0.1, 10);
    }
    if (typeof patch.magSize === 'number' && Number.isFinite(patch.magSize)) {
      next.magSize = Math.round(clamp(patch.magSize, 1, 100));
    }
    setWeaponDebugOverride(weaponId, next);
    if (player.activeSlot === 1 || player.activeSlot === 2) {
      const ammo = this.getAmmoStateForActiveSlot(player);
      const def = this.getWeaponDef(this.getActiveWeaponId(player));
      if (ammo && ammo.mag > def.magSize) ammo.mag = def.magSize;
    }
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
    this.clearAreaEffects();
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
    if (this.mode === 'bomb') {
      this.stepBombTick(dt);
      return;
    }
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
        const weapon = this.getWeaponDef(this.getActiveWeaponId(player));
        const speedMult =
          player.scoped && weapon.scopeMoveSpeedMult !== undefined
            ? weapon.scopeMoveSpeedMult
            : weapon.moveSpeedMult;
        player.physics = this.stepMovement(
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
      if (pkt.switchSlot >= 1 && pkt.switchSlot <= 8) {
        this.trySwitchSlot(player, pkt.switchSlot as WeaponSlot);
      }

      const activeWeaponId = this.getActiveWeaponId(player);
      const weapon = this.getWeaponDef(activeWeaponId);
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

      player.physics = this.stepMovement(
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
      );

      // 4. Manual reload
      if (pkt.reload) {
        this.tryStartReload(player);
      }

      // 5. Firing / melee / grenade throw
      const fireHeld = Boolean(pkt.fire);
      if (fireHeld) {
        const currentWeapon = this.getWeaponDef(this.getActiveWeaponId(player));
        const canTrigger = currentWeapon.automatic || !player.prevFireHeld;
        if (canTrigger) {
          this.tryFire(player);
        }
      }
      player.prevFireHeld = fireHeld;

      // 6. Bomb interaction (plant / defuse / pickup)
      if (this.mode === 'bomb') {
        this.handleBombInteraction(player, pkt, clampedDt);
      }

      player.lastProcessedInputSeq = pkt.seq;
    }
  }

  private trySwitchSlot(player: RoomPlayer, slot: WeaponSlot): void {
    if (slot === player.activeSlot) return;
    if (slot >= 4 && slot <= 8 && !this.hasGrenadeForSlot(player, slot)) return;
    if (this.mode === 'bomb' && slot === 1 && !player.hasPrimary) return;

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
    return getWeaponBySlot(player.loadout, player.activeSlot, player.team);
  }

  private playerHasGrenade(player: RoomPlayer, kind: GrenadeWeaponId): boolean {
    switch (kind) {
      case 'he':
        return player.hasHe;
      case 'flash':
        return player.hasFlash;
      case 'smoke':
        return player.hasSmoke;
      case 'molotov':
        return player.hasMolotov;
      case 'incendiary':
        return player.hasIncendiary;
      case 'decoy':
        return player.hasDecoy;
    }
  }

  private setGrenadeOwned(player: RoomPlayer, kind: GrenadeWeaponId, owned: boolean): void {
    switch (kind) {
      case 'he':
        player.hasHe = owned;
        break;
      case 'flash':
        player.hasFlash = owned;
        break;
      case 'smoke':
        player.hasSmoke = owned;
        break;
      case 'molotov':
        player.hasMolotov = owned;
        break;
      case 'incendiary':
        player.hasIncendiary = owned;
        break;
      case 'decoy':
        player.hasDecoy = owned;
        break;
    }
  }

  private clearGrenades(player: RoomPlayer): void {
    player.hasHe = false;
    player.hasFlash = false;
    player.hasSmoke = false;
    player.hasMolotov = false;
    player.hasIncendiary = false;
    player.hasDecoy = false;
  }

  private hasGrenadeForSlot(player: RoomPlayer, slot: WeaponSlot): boolean {
    switch (slot) {
      case 4:
        return player.hasHe;
      case 5:
        return player.hasFlash;
      case 6:
        return player.hasSmoke;
      case 7:
        return player.team === 'ct' ? player.hasIncendiary : player.hasMolotov;
      case 8:
        return player.hasDecoy;
      default:
        return true;
    }
  }

  private clearAreaEffects(): void {
    this.grenades = [];
    this.smokeClouds = [];
    this.fireAreas = [];
  }

  /** Distance along the ray where a smoke cloud blocks bullets, if any. */
  private smokeBlockDistance(origin: Vec3, dir: Vec3, maxDist: number): number | null {
    let best: number | null = null;
    for (const cloud of this.smokeClouds) {
      if (cloud.remainingSec <= 0) continue;
      const ox = origin.x - cloud.x;
      const oy = origin.y - cloud.y;
      const oz = origin.z - cloud.z;
      const b = ox * dir.x + oy * dir.y + oz * dir.z;
      const c = ox * ox + oy * oy + oz * oz - cloud.radius * cloud.radius;
      if (c <= 0) continue; // shooter inside the cloud: no self-block
      const disc = b * b - c;
      if (disc < 0) continue;
      const t = -b - Math.sqrt(disc);
      if (t >= 0 && t <= maxDist && (best === null || t < best)) best = t;
    }
    return best;
  }

  private tryStartReload(player: RoomPlayer): boolean {
    if (player.reloading) return false;
    const weaponId = this.getActiveWeaponId(player);
    const weapon = this.getWeaponDef(weaponId);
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
    const weapon = this.getWeaponDef(weaponId);
    const ammo = this.getAmmoStateForActiveSlot(player);
    if (!ammo || weapon.kind !== 'hitscan') return;

    const needed = Math.min(weapon.magSize - ammo.mag, ammo.reserve);
    ammo.mag += needed;
    ammo.reserve -= needed;
  }

  private tryFire(player: RoomPlayer): void {
    if (!player.alive || this.phase !== 'playing') return;

    if (this.mode === 'bomb' && player.reloading) {
      // Firing interrupts a reload (Prompt 3)
      player.reloading = false;
      player.reloadRemainingSec = 0;
      return;
    }
    if (this.mode === 'bomb') {
      const bombWeaponDef = this.getWeaponDef(this.getActiveWeaponId(player));
      if (bombWeaponDef.kind === 'hitscan') {
        this.tryFireBombHitscan(player);
        return;
      }
    }

    const weaponId = this.getActiveWeaponId(player);
    const weapon = this.getWeaponDef(weaponId);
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
      player.fireCooldowns.set(weaponId, 60 / weapon.fireRateRpm);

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
      const worldDist = worldHit ? worldHit.distance : weapon.range;
      const smokeBlockLegacy = this.smokeBlockDistance(origin, shotDir, worldDist);
      const maxPlayerDist = smokeBlockLegacy !== null ? smokeBlockLegacy : worldDist;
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
        const endPoint: Vec3 =
          smokeBlockLegacy !== null
            ? {
                x: origin.x + shotDir.x * smokeBlockLegacy,
                y: origin.y + shotDir.y * smokeBlockLegacy,
                z: origin.z + shotDir.z * smokeBlockLegacy,
              }
            : worldHit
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
      player.fireCooldowns.set(weaponId, 60 / weapon.fireRateRpm);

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
      if (!this.playerHasGrenade(player, gKind)) return;

      player.spawnProtectionSec = 0;
      player.fireCooldowns.set(weaponId, 60 / weapon.fireRateRpm);
      this.setGrenadeOwned(player, gKind, false);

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
      if ((this.mode === 'tdm' || this.mode === 'bomb') && p.team === shooter.team) continue;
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

  // ==========================================================================
  // Bomb Defusal mode
  // ==========================================================================
  private initBombMatchState(): void {
    this.phase = 'playing';
    this.scores = { ct: 0, t: 0 };
    this.winner = null;
    this.winnerPlayerId = null;
    this.winnerPlayerName = null;
    this.matchEndCountdownSec = 0;
    this.clearAreaEffects();
    const s = createInitialBombState();
    s.phase = 'warmup';
    s.phaseRemainingSec = this.roundCfg.warmupSec;
    this.bomb = s;
    this.timeRemainingSec = s.phaseRemainingSec;
    for (const p of this.players.values()) {
      p.money = ECONOMY_CONFIG.startMoney;
      p.armor = 0;
      p.hasPrimary = false;
      p.hasDefuseKit = false;
      p.hasBomb = false;
      p.kills = 0;
      p.deaths = 0;
      p.headshots = 0;
      p.pendingLoadout = null;
      p.loadout = { ...getBombDefaultLoadoutForTeam(p.team) };
      p.knifeSkin = 'default';
      this.clearGrenades(p);
      p.bombAction = null;
      p.bombActionRemainingSec = 0;
      p.bombActionTotalSec = 0;
      this.spawnPlayer(p, false);
    }
    this.assignBombCarrier();
  }

  private resetBombMatch(): void {
    this.clearAreaEffects();
    for (const p of this.players.values()) {
      p.kills = 0;
      p.deaths = 0;
      p.headshots = 0;
      p.pendingLoadout = null;
    }
    this.initBombMatchState();
    this.broadcastEvent({ kind: 'match_start', mapId: this.mapId, mode: this.mode });
    this.broadcastEvent({
      kind: 'round_start',
      roundNumber: this.bomb.roundNumber,
      scores: { ct: 0, t: 0 },
    });
    this.broadcastMatchState();
    this.broadcastRoomUpdated();
    this.broadcastSnapshot();
    this.onSummaryChange?.();
  }

  private assignBombCarrier(): void {
    for (const p of this.players.values()) p.hasBomb = false;
    const tPlayers = [...this.players.values()].filter((p) => p.team === 't' && p.alive);
    if (tPlayers.length > 0) {
      const carrier = tPlayers[Math.floor(Math.random() * tPlayers.length)];
      carrier.hasBomb = true;
      this.bomb.bombCarrierId = carrier.client.id;
      this.bomb.bombState = 'carried';
    } else {
      this.bomb.bombCarrierId = null;
      this.bomb.bombState = 'none';
    }
  }

  private startNextBombRound(): void {
    const b = this.bomb;
    b.roundNumber += 1;
    b.roundWinner = null;
    b.roundEndReason = null;
    b.bombWasPlanted = false;
    b.planterId = null;
    b.defuserId = null;
    b.phase = 'buy';
    b.phaseRemainingSec = this.roundCfg.buyTimeSec;
    b.bombTimerSec = 0;
    b.bombState = 'none';
    b.bombSite = null;
    b.bombPos = null;
    b.bombCarrierId = null;
    this.clearAreaEffects();
    this.timeRemainingSec = b.phaseRemainingSec;
    for (const p of this.players.values()) {
      if (!p.alive) {
        // Died last round: lose weapon upgrades, reset to team free pistol.
        p.hasPrimary = false;
        p.hasDefuseKit = false;
        p.armor = 0;
        this.clearGrenades(p);
        p.loadout = { ...getBombDefaultLoadoutForTeam(p.team) };
      }
      p.hasBomb = false;
      p.bombAction = null;
      p.bombActionRemainingSec = 0;
      p.bombActionTotalSec = 0;
      this.spawnPlayer(p, true);
    }
    this.assignBombCarrier();
    this.broadcastEvent({
      kind: 'round_start',
      roundNumber: b.roundNumber,
      scores: { ct: this.scores.ct, t: this.scores.t },
    });
    this.broadcastMatchState();
    this.broadcastSnapshot();
  }

  private stepBombTick(dt: number): void {
    this.tickNumber += 1;

    if (this.phase === 'ended') {
      this.matchEndCountdownSec = Math.max(0, this.matchEndCountdownSec - dt);
      this.timeRemainingSec = this.matchEndCountdownSec;
      if (this.matchEndCountdownSec <= 0) {
        this.resetMatch();
        return;
      }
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

    if (this.phase !== 'playing') return;

    const b = this.bomb;
    for (const player of this.players.values()) {
      this.updatePlayerTimersBomb(player, dt);
    }

    if (b.phase === 'warmup' || b.phase === 'buy' || b.phase === 'round_end') {
      b.phaseRemainingSec = Math.max(0, b.phaseRemainingSec - dt);
      this.timeRemainingSec = b.phaseRemainingSec;
      for (const player of this.players.values()) {
        this.processBombFrozenInputs(player);
      }
      if (b.phase === 'round_end' && b.phaseRemainingSec <= 0) {
        this.startNextBombRound();
      } else if (b.phase === 'warmup' && b.phaseRemainingSec <= 0) {
        b.phase = 'buy';
        b.phaseRemainingSec = this.roundCfg.buyTimeSec;
        this.timeRemainingSec = b.phaseRemainingSec;
        this.broadcastEvent({
          kind: 'round_start',
          roundNumber: b.roundNumber,
          scores: { ct: this.scores.ct, t: this.scores.t },
        });
        this.broadcastMatchState();
      } else if (b.phase === 'buy' && b.phaseRemainingSec <= 0) {
        b.phase = 'live';
        b.phaseRemainingSec = this.roundCfg.roundTimeSec;
        this.timeRemainingSec = b.phaseRemainingSec;
        for (const p of this.players.values()) {
          if (p.alive) p.spawnProtectionSec = this.roundCfg.roundStartProtectionSec;
        }
        this.broadcastMatchState();
      }
    } else {
      for (const player of this.players.values()) {
        this.processPlayerInputs(player, dt);
        if (this.phase !== 'playing') break;
      }
      if (this.phase === 'playing') {
        this.stepGrenades(dt);
      }
      if (this.phase === 'playing') {
        if (b.phase === 'planted') {
          b.bombTimerSec = Math.max(0, b.bombTimerSec - dt);
          b.phaseRemainingSec = b.bombTimerSec;
          this.timeRemainingSec = b.phaseRemainingSec;
          if (b.bombTimerSec <= 0) {
            this.explodeBomb();
          }
        } else {
          b.phaseRemainingSec = Math.max(0, b.phaseRemainingSec - dt);
          this.timeRemainingSec = b.phaseRemainingSec;
          if (b.phaseRemainingSec <= 0) {
            this.endBombRound('ct', 'time_expired');
          }
        }
      }
    }

    if (this.tickNumber % this.snapshotIntervalTicks === 0) {
      this.broadcastSnapshot();
    }
  }

  private updatePlayerTimersBomb(player: RoomPlayer, dt: number): void {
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
      if (next <= 0) player.fireCooldowns.delete(wid);
      else player.fireCooldowns.set(wid, next);
    }
    if (!player.alive) return;
    if (player.spawnProtectionSec > 0) {
      player.spawnProtectionSec = Math.max(0, player.spawnProtectionSec - dt);
    }
    if (player.reloading) {
      player.reloadRemainingSec = Math.max(0, player.reloadRemainingSec - dt);
      if (player.reloadRemainingSec <= 0) {
        this.completeReload(player);
      }
    }
    const activeWeaponId = this.getActiveWeaponId(player);
    if (getTacticalWeaponStats(activeWeaponId)) {
      const rec = stepRecoilRecovery(player.recoilTrack, activeWeaponId, dt);
      if (rec.pitchDeg !== 0 || rec.yawDeg !== 0) {
        player.physics = {
          ...player.physics,
          pitch: clampPitch(player.physics.pitch - rec.pitchDeg * DEG_TO_RAD),
          yaw: normalizeYaw(player.physics.yaw - rec.yawDeg * DEG_TO_RAD),
        };
      }
    }
  }

  private processBombFrozenInputs(player: RoomPlayer): void {
    while (player.inputQueue.length > 0) {
      const pkt = player.inputQueue.shift()!;
      if (pkt.switchSlot >= 1 && pkt.switchSlot <= 8) {
        this.trySwitchSlot(player, pkt.switchSlot as WeaponSlot);
      }
      if (player.alive) {
        player.physics = {
          ...player.physics,
          yaw: normalizeYaw(Number.isFinite(pkt.yaw) ? pkt.yaw : player.physics.yaw),
          pitch: clampPitch(Number.isFinite(pkt.pitch) ? pkt.pitch : player.physics.pitch),
        };
      }
      player.lastProcessedInputSeq = pkt.seq;
    }
  }

  private handleBombInteraction(player: RoomPlayer, pkt: InputPacket, dt: number): void {
    const b = this.bomb;
    if (!player.alive || this.phase !== 'playing') return;

    // Auto-pickup of a dropped bomb by T
    if (
      b.phase === 'live' &&
      b.bombState === 'dropped' &&
      b.bombPos &&
      player.team === 't' &&
      !player.hasBomb
    ) {
      const d = Math.hypot(player.physics.x - b.bombPos.x, player.physics.z - b.bombPos.z);
      if (d <= this.roundCfg.bombPickupRangeM) {
        player.hasBomb = true;
        b.bombState = 'carried';
        b.bombCarrierId = player.client.id;
        b.bombPos = null;
        this.broadcastEvent({ kind: 'bomb_pickup', playerId: player.client.id });
        this.broadcastMatchState();
      }
    }

    const wantInteract = Boolean(pkt.interact);
    const cancel = (): void => {
      if (player.bombAction) {
        player.bombAction = null;
        player.bombActionRemainingSec = 0;
        player.bombActionTotalSec = 0;
      }
    };

    if (b.phase === 'live' && player.team === 't' && player.hasBomb) {
      const site = this.findBombSiteAt(player.physics.x, player.physics.z);
      if (site && wantInteract && player.physics.onGround) {
        if (player.bombAction !== 'plant') {
          player.bombAction = 'plant';
          player.bombActionTotalSec = this.roundCfg.plantTimeSec;
          player.bombActionRemainingSec = this.roundCfg.plantTimeSec;
          player.reloading = false;
          player.reloadRemainingSec = 0;
        }
        player.bombActionRemainingSec -= dt;
        if (player.bombActionRemainingSec <= 0) {
          this.completePlant(player, site);
        }
      } else {
        cancel();
      }
      return;
    }

    if (b.phase === 'planted' && player.team === 'ct' && b.bombPos) {
      const d = Math.hypot(player.physics.x - b.bombPos.x, player.physics.z - b.bombPos.z);
      if (d <= this.roundCfg.defuseRangeM && wantInteract) {
        if (player.bombAction !== 'defuse') {
          const total = player.hasDefuseKit
            ? this.roundCfg.defuseKitTimeSec
            : this.roundCfg.defuseTimeSec;
          player.bombAction = 'defuse';
          player.bombActionTotalSec = total;
          player.bombActionRemainingSec = total;
          player.reloading = false;
          player.reloadRemainingSec = 0;
        }
        player.bombActionRemainingSec -= dt;
        if (player.bombActionRemainingSec <= 0) {
          this.completeDefuse(player);
        }
      } else {
        cancel();
      }
      return;
    }

    cancel();
  }

  private completePlant(player: RoomPlayer, site: 'A' | 'B'): void {
    const b = this.bomb;
    player.hasBomb = false;
    player.bombAction = null;
    player.bombActionRemainingSec = 0;
    player.bombActionTotalSec = 0;
    b.bombState = 'planted';
    b.bombSite = site;
    b.bombPos = { x: player.physics.x, y: player.physics.y, z: player.physics.z };
    b.bombCarrierId = null;
    b.planterId = player.client.id;
    b.bombWasPlanted = true;
    b.bombTimerSec = this.roundCfg.bombTimerSec;
    b.phase = 'planted';
    b.phaseRemainingSec = b.bombTimerSec;
    this.timeRemainingSec = b.phaseRemainingSec;
    this.broadcastEvent({
      kind: 'bomb_planted',
      playerId: player.client.id,
      site,
      pos: { ...b.bombPos },
    });
    this.broadcastMatchState();
    this.broadcastSnapshot();
  }

  private completeDefuse(player: RoomPlayer): void {
    const b = this.bomb;
    const pos = b.bombPos
      ? { ...b.bombPos }
      : { x: player.physics.x, y: player.physics.y, z: player.physics.z };
    player.bombAction = null;
    player.bombActionRemainingSec = 0;
    player.bombActionTotalSec = 0;
    b.bombState = 'defused';
    b.defuserId = player.client.id;
    this.broadcastEvent({ kind: 'bomb_defused', playerId: player.client.id, pos });
    this.endBombRound('ct', 'bomb_defused');
  }

  private explodeBomb(): void {
    const b = this.bomb;
    const pos = b.bombPos ?? { x: 0, y: 0, z: 0 };
    b.bombState = 'exploded';
    this.broadcastEvent({
      kind: 'bomb_exploded',
      pos: { ...pos },
      radius: this.roundCfg.bombDamageRadiusM,
    });
    for (const victim of [...this.players.values()]) {
      if (!victim.alive) continue;
      const center = {
        x: victim.physics.x,
        y: victim.physics.y + MOVEMENT_CONFIG.standHeight * 0.5,
        z: victim.physics.z,
      };
      const dist = Math.hypot(center.x - pos.x, center.y - pos.y, center.z - pos.z);
      if (dist > this.roundCfg.bombDamageRadiusM) continue;
      const falloff = 1 - dist / this.roundCfg.bombDamageRadiusM;
      const dmg = Math.max(1, Math.round(this.roundCfg.bombDamage * falloff));
      this.applyDamageBomb(null, victim, 'he', dmg, 0, false, {
        ignoreArmor: true,
        ignoreProtection: true,
        skipRoundEnd: true,
      });
    }
    this.endBombRound('t', 'bomb_exploded');
  }

  private checkBombRoundEnd(): void {
    const b = this.bomb;
    if (this.phase !== 'playing' || b.roundWinner) return;
    if (b.phase !== 'live' && b.phase !== 'planted') return;
    let ctAlive = 0;
    let tAlive = 0;
    let ctTotal = 0;
    let tTotal = 0;
    for (const p of this.players.values()) {
      if (p.team === 'ct') {
        ctTotal++;
        if (p.alive) ctAlive++;
      } else if (p.team === 't') {
        tTotal++;
        if (p.alive) tAlive++;
      }
    }
    if (ctTotal === 0 || tTotal === 0) return; // solo / practice: keep round running
    if (b.phase === 'live') {
      if (tAlive === 0 && ctAlive > 0) this.endBombRound('ct', 'elimination');
      else if (ctAlive === 0 && tAlive > 0) this.endBombRound('t', 'elimination');
    } else if (ctAlive === 0 && tAlive > 0) {
      this.endBombRound('t', 'elimination');
    }
  }

  private endBombRound(winner: Team, reason: Exclude<BombRoundEndReason, null>): void {
    const b = this.bomb;
    if (b.roundWinner || this.phase !== 'playing') return;
    b.roundWinner = winner;
    b.roundEndReason = reason;
    b.phase = 'round_end';
    b.phaseRemainingSec = this.roundCfg.roundEndSec;
    this.timeRemainingSec = b.phaseRemainingSec;
    for (const p of this.players.values()) {
      p.bombAction = null;
      p.bombActionRemainingSec = 0;
      p.bombActionTotalSec = 0;
    }
    if (winner === 'ct' || winner === 't') {
      this.scores[winner] += 1;
    }
    for (const p of this.players.values()) {
      if (p.team !== 'ct' && p.team !== 't') continue;
      let reward = 0;
      if (p.team === winner) {
        reward += ECONOMY_CONFIG.winReward;
        b.lossStreak[p.team] = 0;
      } else {
        b.lossStreak[p.team] = Math.min(
          ECONOMY_CONFIG.lossRewards.length,
          b.lossStreak[p.team] + 1,
        );
        const idx = Math.max(0, b.lossStreak[p.team] - 1);
        reward +=
          ECONOMY_CONFIG.lossRewards[Math.min(idx, ECONOMY_CONFIG.lossRewards.length - 1)] ?? 0;
      }
      if (p.team === 't' && b.bombWasPlanted) {
        reward += winner === 't' ? ECONOMY_CONFIG.plantBonusWin : ECONOMY_CONFIG.plantBonusLoss;
      }
      if (winner === 'ct' && reason === 'bomb_defused' && p.client.id === b.defuserId) {
        reward += ECONOMY_CONFIG.defuseBonus;
      }
      p.money = clamp(p.money + reward, 0, ECONOMY_CONFIG.maxMoney);
    }
    this.broadcastEvent({
      kind: 'round_end',
      roundNumber: b.roundNumber,
      winner,
      reason,
      scores: { ct: this.scores.ct, t: this.scores.t },
    });
    this.broadcastMatchState();
    this.broadcastRoomUpdated();
    this.broadcastSnapshot();
    if ((winner === 'ct' || winner === 't') && this.scores[winner] >= this.roundCfg.roundsToWin) {
      const mvp = this.findTopPlayer(winner);
      this.endMatch(winner, mvp?.client.id ?? null, mvp?.client.name ?? null);
    }
  }

  private applyDamageBomb(
    attacker: RoomPlayer | null,
    victim: RoomPlayer,
    weaponId: WeaponId,
    hpDamage: number,
    armorDamage: number,
    headshot: boolean,
    opts?: { ignoreArmor?: boolean; ignoreProtection?: boolean; skipRoundEnd?: boolean },
  ): void {
    if (this.phase !== 'playing' || !victim.alive || hpDamage <= 0) return;
    const isSelf = !attacker || attacker.client.id === victim.client.id;
    if (!opts?.ignoreProtection && !isSelf && victim.spawnProtectionSec > 0) return;

    if (!opts?.ignoreArmor && armorDamage > 0) {
      victim.armor = Math.max(0, victim.armor - armorDamage);
    }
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

    victim.alive = false;
    victim.hp = 0;
    victim.physics.vx = 0;
    victim.physics.vy = 0;
    victim.physics.vz = 0;
    victim.scoped = false;
    victim.reloading = false;
    victim.reloadRemainingSec = 0;
    victim.respawnTimerSec = 0;
    victim.bombAction = null;
    victim.bombActionRemainingSec = 0;
    victim.deaths += 1;

    if (victim.hasBomb) {
      victim.hasBomb = false;
      this.bomb.bombState = 'dropped';
      this.bomb.bombCarrierId = null;
      this.bomb.bombPos = { x: victim.physics.x, y: victim.physics.y, z: victim.physics.z };
      this.broadcastEvent({ kind: 'bomb_dropped', pos: { ...this.bomb.bombPos } });
    }

    if (!isSelf && attacker) {
      attacker.kills += 1;
      if (headshot) attacker.headshots += 1;
      const reward = ECONOMY_CONFIG.killReward[weaponId] ?? ECONOMY_CONFIG.defaultKillReward;
      attacker.money = clamp(attacker.money + reward, 0, ECONOMY_CONFIG.maxMoney);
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
    if (!opts?.skipRoundEnd) this.checkBombRoundEnd();
    this.broadcastSnapshot();
  }

  private computeBombSpread(
    player: RoomPlayer,
    weaponId: WeaponId,
    weapon: ReturnType<GameRoom['getWeaponDef']>,
    scoped: boolean,
  ): number {
    const horizSpeed = Math.hypot(player.physics.vx, player.physics.vz);
    const speedFrac = Math.min(1, horizSpeed / MOVEMENT_CONFIG.maxSpeed);
    let spread = weapon.baseSpread + weapon.moveSpread * speedFrac;
    if (!player.physics.onGround) {
      spread += weapon.airSpread;
    }
    if (player.physics.crouched) {
      spread *= weapon.crouchSpreadMult;
    }
    if (scoped && weapon.scopeSpreadMult !== undefined) {
      spread *= weapon.scopeSpreadMult;
    }
    const stats = getTacticalWeaponStats(weaponId);
    if (stats) {
      const bloom =
        Math.min(0.09, player.recoilTrack.shotIndex * stats.spreadPerShot) *
        Math.exp(-stats.spreadDecayPerSec * player.recoilTrack.idleSec);
      spread += bloom;
    }
    return spread;
  }

  private tryFireBombHitscan(player: RoomPlayer): void {
    const weaponId = this.getActiveWeaponId(player);
    const weapon = this.getWeaponDef(weaponId);
    if (weapon.kind !== 'hitscan') return;
    const stats = getTacticalWeaponStats(weaponId);

    const cd = player.fireCooldowns.get(weaponId) ?? 0;
    if (cd > 0) return;

    const ammo = this.getAmmoStateForActiveSlot(player);
    if (!ammo) return;
    if (ammo.mag <= 0) {
      this.tryStartReload(player);
      return;
    }

    player.spawnProtectionSec = 0;
    const wasScoped = player.scoped && weapon.canScope;
    ammo.mag -= 1;
    player.fireCooldowns.set(weaponId, 60 / weapon.fireRateRpm);

    const spread = this.computeBombSpread(player, weaponId, weapon, wasScoped);
    const origin = getSourceEyePosition(player.physics, player.physics.crouched);
    const lookDir = getLookDirection(player.physics.yaw, player.physics.pitch);
    const shotDir = applySpread(lookDir, spread);

    const kick = registerRecoilShot(player.recoilTrack, weaponId);
    const kickPitchRad = kick.pitchDeg * DEG_TO_RAD;
    const kickYawRad = kick.yawDeg * DEG_TO_RAD;
    player.physics = {
      ...player.physics,
      pitch: clampPitch(player.physics.pitch + kickPitchRad),
      yaw: normalizeYaw(player.physics.yaw + kickYawRad),
    };
    if (weapon.canScope) {
      player.scoped = false;
    }

    const world = raycastWorldPenetrable(
      origin,
      shotDir,
      weapon.range,
      this.map,
      stats?.wallPenetrationCount ?? 0,
      stats?.wallPenetrationPower ?? 0,
    );
    const worldDist = world.hit ? world.hit.distance : weapon.range;
    const smokeBlock = this.smokeBlockDistance(origin, shotDir, worldDist);
    const maxDist = smokeBlock !== null ? smokeBlock : worldDist;
    const targets = this.buildHostileTargets(player);
    const hit = raycastPlayerParts(origin, shotDir, maxDist, targets, player.client.id);

    if (hit) {
      const victim = this.players.get(hit.playerId);
      const headshot = hit.category === 'head';
      this.broadcastEvent({
        kind: 'shot',
        shooterId: player.client.id,
        weaponId,
        origin,
        endPoint: hit.point,
        hitSurface: false,
        hitPlayerId: hit.playerId,
        headshot,
        recoilPitch: kickPitchRad,
        recoilYaw: kickYawRad,
        hitPart: hit.part,
        penetrated: world.penetratedCount > 0,
      });
      if (victim && victim.alive && victim.spawnProtectionSec <= 0) {
        const distM = Math.hypot(
          hit.point.x - origin.x,
          hit.point.y - origin.y,
          hit.point.z - origin.z,
        );
        const dmg = calculateDamage({
          weaponId,
          part: hit.part,
          distanceM: distM,
          armor: victim.armor,
          penetrationRetention: world.retention,
        });
        this.applyDamageBomb(player, victim, weaponId, dmg.hpDamage, dmg.armorDamage, dmg.headshot);
      }
    } else {
      const endPoint: Vec3 =
        smokeBlock !== null
          ? {
              x: origin.x + shotDir.x * smokeBlock,
              y: origin.y + shotDir.y * smokeBlock,
              z: origin.z + shotDir.z * smokeBlock,
            }
          : world.hit
            ? world.hit.point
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
        hitSurface: world.hit !== null,
        hitPlayerId: null,
        headshot: false,
        recoilPitch: kickPitchRad,
        recoilYaw: kickYawRad,
        hitPart: null,
        penetrated: world.penetratedCount > 0,
      });
    }

    if (ammo.mag <= 0 && ammo.reserve > 0 && player.alive) {
      this.tryStartReload(player);
    }
  }

  private stepGrenades(dt: number): void {
    if (this.grenades.length > 0) {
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

    // Smoke clouds fade out
    if (this.smokeClouds.length > 0) {
      const aliveClouds: ActiveSmokeCloud[] = [];
      for (const cloud of this.smokeClouds) {
        cloud.remainingSec -= dt;
        if (cloud.remainingSec > 0) aliveClouds.push(cloud);
      }
      this.smokeClouds = aliveClouds;
    }

    // Molotov / incendiary fire zones: periodic burn damage
    if (this.fireAreas.length > 0 && this.phase === 'playing') {
      const aliveFires: ActiveFireArea[] = [];
      for (const fire of this.fireAreas) {
        fire.remainingSec -= dt;
        fire.nextTickSec -= dt;
        while (fire.nextTickSec <= 0) {
          fire.nextTickSec += GRENADE_CONFIG.fireTickSec;
          if (this.phase !== 'playing') break;
          const owner = this.players.get(fire.ownerId) ?? null;
          for (const victim of [...this.players.values()]) {
            if (!victim.alive) continue;
            const isSelf = victim.client.id === fire.ownerId;
            if (!isSelf && (this.mode === 'tdm' || this.mode === 'bomb') && victim.team === fire.team) {
              continue;
            }
            const dx = victim.physics.x - fire.x;
            const dz = victim.physics.z - fire.z;
            if (Math.hypot(dx, dz) > fire.radius) continue;
            if (Math.abs(victim.physics.y - fire.y) > 2.0) continue;
            this.applyDamage(owner, victim, fire.weaponId, GRENADE_CONFIG.fireDamagePerTick, false);
          }
        }
        if (fire.remainingSec > 0) aliveFires.push(fire);
      }
      this.fireAreas = aliveFires;
    }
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

    if (g.kind === 'smoke') {
      this.smokeClouds.push({
        x: point.x,
        y: point.y + 1.2,
        z: point.z,
        radius: GRENADE_CONFIG.smokeRadiusM,
        remainingSec: GRENADE_CONFIG.smokeDurationSec,
      });
      return;
    }
    if (g.kind === 'molotov' || g.kind === 'incendiary') {
      this.fireAreas.push({
        ownerId: g.ownerId,
        team: g.team,
        weaponId: g.kind,
        x: point.x,
        y: point.y,
        z: point.z,
        radius: GRENADE_CONFIG.fireRadiusM,
        remainingSec: GRENADE_CONFIG.fireDurationSec,
        nextTickSec: 0,
      });
      return;
    }
    if (g.kind === 'decoy') return;

    if (g.kind === 'he') {
      for (const victim of this.players.values()) {
        if (!victim.alive || this.phase !== 'playing') continue;
        const isSelf = victim.client.id === g.ownerId;
        // Self-damage allowed; TDM friendly fire OFF
        if (!isSelf && (this.mode === 'tdm' || this.mode === 'bomb') && victim.team === g.team) continue;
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
      if (!isSelf && (this.mode === 'tdm' || this.mode === 'bomb') && victim.team === g.team) continue;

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

    if (this.mode === 'bomb') {
      if (weaponId === 'he' || weaponId === 'molotov' || weaponId === 'incendiary') {
        this.applyDamageBomb(attacker, victim, weaponId, damage, 0, headshot, {
          ignoreArmor: true,
        });
        return;
      }
      let hp = damage;
      let armorDmg = 0;
      if (victim.armor > 0) {
        const absorbed = Math.min(victim.armor, damage * 0.5);
        hp = damage - absorbed;
        armorDmg = Math.round(absorbed);
      }
      this.applyDamageBomb(attacker, victim, weaponId, Math.round(hp), armorDmg, headshot);
      return;
    }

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
    this.clearAreaEffects();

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
    if (this.mode === 'bomb') {
      this.resetBombMatch();
      return;
    }
    this.phase = 'playing';
    this.timeRemainingSec = this.timeLimitSec;
    this.scores = { ct: 0, t: 0 };
    this.winner = null;
    this.winnerPlayerId = null;
    this.winnerPlayerName = null;
    this.matchEndCountdownSec = 0;
    this.clearAreaEffects();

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
    player.primaryAmmo = this.createAmmo(loadout.primary);
    player.secondaryAmmo = this.createAmmo(loadout.secondary);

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
    player.primaryAmmo = this.createAmmo(player.loadout.primary);
    player.secondaryAmmo = this.createAmmo(player.loadout.secondary);
    player.reloading = false;
    player.reloadRemainingSec = 0;
    player.scoped = false;
    if (this.mode !== 'bomb') {
      player.hasHe = true;
      player.hasFlash = true;
    }
    player.flashBlindSec = 0;
    player.recoilBloom = 0;
    player.fireCooldowns.clear();
    player.prevFireHeld = false;
    player.inputQueue = [];
    player.inputTimeBudgetSec = INITIAL_INPUT_BUDGET_SEC;

    if (this.mode === 'bomb') {
      player.spawnProtectionSec = 0;
      player.activeSlot = player.hasPrimary ? 1 : 2;
      player.lastWeaponSlot = player.activeSlot;
      player.bombAction = null;
      player.bombActionRemainingSec = 0;
      player.bombActionTotalSec = 0;
      player.recoilTrack = createRecoilTrack();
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
    } else if (p.activeSlot === 6) {
      ammoInMag = p.hasSmoke ? 1 : 0;
    } else if (p.activeSlot === 7) {
      ammoInMag = (p.team === 'ct' ? p.hasIncendiary : p.hasMolotov) ? 1 : 0;
    } else if (p.activeSlot === 8) {
      ammoInMag = p.hasDecoy ? 1 : 0;
    }

    const snapshot: PlayerSnapshot = {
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
      hasSmoke: p.hasSmoke,
      hasMolotov: p.hasMolotov,
      hasIncendiary: p.hasIncendiary,
      hasDecoy: p.hasDecoy,
      knifeSkin: p.knifeSkin,
      primaryWeaponId: p.loadout.primary,
      secondaryWeaponId: p.loadout.secondary,
      flashBlindSec: Number(p.flashBlindSec.toFixed(2)),
      kills: p.kills,
      deaths: p.deaths,
      lastProcessedInputSeq: p.lastProcessedInputSeq,
    };
    if (this.mode === 'bomb') {
      snapshot.money = Math.round(p.money);
      snapshot.armor = Math.round(p.armor);
      snapshot.hasPrimary = p.hasPrimary;
      snapshot.hasDefuseKit = p.hasDefuseKit;
      snapshot.hasBomb = p.hasBomb;
      snapshot.actionKind = p.bombAction;
      snapshot.actionProgress =
        p.bombAction && p.bombActionTotalSec > 0
          ? Math.max(0, Math.min(1, 1 - p.bombActionRemainingSec / p.bombActionTotalSec))
          : 0;
    }
    return snapshot;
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
