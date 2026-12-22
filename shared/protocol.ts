import type { MapId, Vec3 } from './maps';
import type {
  BuyableItem,
  GrenadeWeaponId,
  PrimaryWeaponId,
  SecondaryWeaponId,
  WeaponId,
  WeaponPreset,
  WeaponSlot,
} from './weapons';

export type Team = 'ct' | 't' | 'ffa' | 'spec';
export type GameMode = 'tdm' | 'ffa' | 'defuse' | 'gungame';
export type MatchPhase = 'lobby' | 'playing' | 'ended';
export type RoundPhase = 'buy' | 'live' | 'round_end';
export type BombState = 'carried' | 'dropped' | 'planted' | 'defused' | 'exploded';
export type RoundEndReason =
  | 'elimination'
  | 'bomb_exploded'
  | 'bomb_defused'
  | 'time_expired'
  | 'draw';

export type RadioCode =
  | 'rush_a'
  | 'rush_b'
  | 'need_backup'
  | 'enemy_spotted'
  | 'hold_pos'
  | 'roger'
  | 'bomb_spotted';

export interface RadioMessageDef {
  code: RadioCode;
  label: string;
  text: string;
}

export const RADIO_MESSAGES: Record<RadioCode, RadioMessageDef> = {
  rush_a: { code: 'rush_a', label: '进攻 A 点', text: '全员推进 A 点！' },
  rush_b: { code: 'rush_b', label: '进攻 B 点', text: '全员推进 B 点！' },
  need_backup: { code: 'need_backup', label: '请求支援', text: '需要支援！' },
  enemy_spotted: { code: 'enemy_spotted', label: '发现敌人', text: '发现敌人位置！' },
  hold_pos: { code: 'hold_pos', label: '守住点位', text: '稳住，守好当前点位！' },
  roger: { code: 'roger', label: '收到', text: '收到，明白！' },
  bomb_spotted: { code: 'bomb_spotted', label: '发现 C4', text: '发现 C4 炸药包！' },
};

export const RADIO_LIST: readonly RadioMessageDef[] = Object.values(RADIO_MESSAGES);

export function isRadioCode(value: string): value is RadioCode {
  return Object.prototype.hasOwnProperty.call(RADIO_MESSAGES, value);
}

export function isGameMode(value: string): value is GameMode {
  return value === 'tdm' || value === 'ffa' || value === 'defuse' || value === 'gungame';
}

export interface Loadout {
  primary: PrimaryWeaponId;
  secondary: SecondaryWeaponId;
}

export interface InputPacket {
  /** Monotonically increasing client sequence number for prediction reconciliation. */
  seq: number;
  /** Fixed or clamped step delta time in seconds. */
  dt: number;
  /** -1 (backward) to +1 (forward). */
  forward: number;
  /** -1 (left) to +1 (right). */
  right: number;
  /** Yaw in radians (0 = -Z North, matching Three.js YXZ). */
  yaw: number;
  /** Pitch in radians (positive = up, negative = down). */
  pitch: number;
  jump: boolean;
  crouch: boolean;
  walk: boolean;
  fire: boolean;
  scope: boolean;
  reload: boolean;
  /** 0 = no switch, 1..7 = switch to weapon slot. */
  switchSlot: WeaponSlot | 0;
  /** E key / touch Use button: plant or defuse C4 in defuse mode. */
  use: boolean;
  /** F key: trigger weapon inspect animation. */
  inspect?: boolean;
}

export interface RoomSummary {
  id: string;
  name: string;
  mapId: MapId;
  mode: GameMode;
  weaponPreset: WeaponPreset;
  phase: MatchPhase;
  playerCount: number;
  maxPlayers: number;
  scoreLimit: number;
  timeLimitSec: number;
  hostId: string;
}

export interface RoomPlayerInfo {
  id: string;
  name: string;
  team: Team;
  loadout: Loadout;
  kills: number;
  deaths: number;
  pingMs: number;
  isHost: boolean;
}

export interface RoomDetail extends RoomSummary {
  players: RoomPlayerInfo[];
}

export interface MatchState {
  phase: MatchPhase;
  mode: GameMode;
  mapId: MapId;
  weaponPreset: WeaponPreset;
  timeRemainingSec: number;
  scoreLimit: number;
  roundNumber: number;
  maxRounds: number;
  roundPhase: RoundPhase;
  roundTimerSec: number;
  buyTimeRemainingSec: number;
  scores: {
    ct: number;
    t: number;
  };
  winner: Team | 'draw' | null;
  winnerPlayerId: string | null;
  winnerPlayerName: string | null;
}

export interface PlayerSnapshot {
  id: string;
  name: string;
  team: Team;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  pitch: number;
  onGround: boolean;
  crouched: boolean;
  hp: number;
  armor: number;
  hasHelmet: boolean;
  money: number;
  alive: boolean;
  respawnTimerSec: number;
  activeSlot: WeaponSlot;
  weaponId: WeaponId;
  ammoInMag: number;
  ammoReserve: number;
  reloading: boolean;
  reloadRemainingSec: number;
  scoped: boolean;
  hasPrimary?: boolean;
  hasHe: boolean;
  hasFlash: boolean;
  hasSmoke: boolean;
  hasC4: boolean;
  flashBlindSec: number;
  kills: number;
  deaths: number;
  gunGameLevel: number;
  killStreak: number;
  spectatingTargetId: string | null;
  lastProcessedInputSeq: number;
}

export interface GrenadeSnapshot {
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

export interface SmokeSnapshot {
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

export interface BombSnapshot {
  state: BombState;
  carrierId: string | null;
  x: number;
  y: number;
  z: number;
  site: 'A' | 'B' | null;
  fuseRemainingSec: number;
  plantProgress: number;
  defuseProgress: number;
  planterId: string | null;
  defuserId: string | null;
}

export type GameEvent =
  | {
      kind: 'shot';
      shooterId: string;
      weaponId: WeaponId;
      origin: Vec3;
      endPoint: Vec3;
      hitSurface: boolean;
      hitPlayerId: string | null;
      headshot: boolean;
      pelletIndex?: number;
    }
  | {
      kind: 'hit';
      attackerId: string;
      victimId: string;
      weaponId: WeaponId;
      damage: number;
      headshot: boolean;
      remainingHp: number;
    }
  | {
      kind: 'kill';
      killerId: string;
      killerName: string;
      killerTeam: Team;
      victimId: string;
      victimName: string;
      victimTeam: Team;
      weaponId: WeaponId;
      headshot: boolean;
      killerStreak: number;
      attackerPos: Vec3;
    }
  | {
      kind: 'respawn';
      playerId: string;
      x: number;
      y: number;
      z: number;
      yaw: number;
    }
  | {
      kind: 'grenade_throw';
      grenadeId: string;
      ownerId: string;
      grenadeKind: GrenadeWeaponId;
      origin: Vec3;
    }
  | {
      kind: 'grenade_bounce';
      grenadeId: string;
      grenadeKind: GrenadeWeaponId;
      point: Vec3;
    }
  | {
      kind: 'grenade_explode';
      grenadeId: string;
      ownerId: string;
      grenadeKind: GrenadeWeaponId;
      point: Vec3;
      radius: number;
    }
  | {
      kind: 'smoke_deploy';
      smokeId: string;
      ownerId: string;
      team: Team;
      point: Vec3;
      radius: number;
      durationSec: number;
    }
  | {
      kind: 'flash_blind';
      victimId: string;
      durationSec: number;
      intensity: number;
    }
  | {
      kind: 'bomb_planted';
      planterId: string;
      planterName: string;
      site: 'A' | 'B';
      point: Vec3;
      fuseSec: number;
    }
  | {
      kind: 'bomb_defused';
      defuserId: string;
      defuserName: string;
      site: 'A' | 'B';
      point: Vec3;
    }
  | {
      kind: 'bomb_exploded';
      site: 'A' | 'B';
      point: Vec3;
      radius: number;
    }
  | {
      kind: 'bomb_dropped';
      dropperId: string;
      point: Vec3;
    }
  | {
      kind: 'bomb_picked_up';
      carrierId: string;
      carrierName: string;
    }
  | {
      kind: 'round_start';
      roundNumber: number;
      maxRounds: number;
      buyTimeSec: number;
    }
  | {
      kind: 'round_end';
      roundNumber: number;
      winner: 'ct' | 't' | 'draw';
      reason: RoundEndReason;
      scores: {
        ct: number;
        t: number;
      };
    }
  | {
      kind: 'radio';
      senderId: string;
      senderName: string;
      senderTeam: Team;
      code: RadioCode;
      x: number;
      y: number;
      z: number;
      callout?: string;
    }
  | {
      kind: 'gun_game_level_up';
      playerId: string;
      playerName: string;
      level: number;
      maxLevel: number;
      weaponId: WeaponId;
    }
  | {
      kind: 'inspect';
      playerId: string;
      weaponId: WeaponId;
    }
  | {
      kind: 'match_start';
      mapId: MapId;
      mode: GameMode;
    }
  | {
      kind: 'match_end';
      winner: Team | 'draw' | null;
      winnerPlayerId: string | null;
      winnerPlayerName: string | null;
    };

export type ClientMessage =
  | {
      type: 'set_name';
      name: string;
    }
  | {
      type: 'list_rooms';
    }
  | {
      type: 'create_room';
      name: string;
      mapId: MapId;
      mode: GameMode;
      weaponPreset?: WeaponPreset;
      maxPlayers: number;
      scoreLimit: number;
      timeLimitSec: number;
      playerName: string;
    }
  | {
      type: 'join_room';
      roomId: string;
      playerName: string;
      team?: Team;
    }
  | {
      type: 'leave_room';
    }
  | {
      type: 'select_team';
      team: Team;
    }
  | {
      type: 'select_loadout';
      loadout: Loadout;
    }
  | {
      type: 'buy_item';
      item: BuyableItem;
    }
  | {
      type: 'update_room_settings';
      name?: string;
      mapId?: MapId;
      mode?: GameMode;
      weaponPreset?: WeaponPreset;
      scoreLimit?: number;
      timeLimitSec?: number;
    }
  | {
      type: 'kick_player';
      targetId: string;
    }
  | {
      type: 'radio';
      code: RadioCode;
    }
  | {
      type: 'spectate_target';
      targetId: string | 'next' | 'prev' | null;
    }
  | {
      type: 'start_match';
    }
  | {
      type: 'restart_match';
    }
  | {
      type: 'input';
      packet: InputPacket;
    }
  | {
      type: 'chat';
      text: string;
    }
  | {
      type: 'ping';
      clientTime: number;
    };

export type ServerMessage =
  | {
      type: 'welcome';
      clientId: string;
      serverTime: number;
    }
  | {
      type: 'pong';
      clientTime: number;
      serverTime: number;
    }
  | {
      type: 'error';
      code: string;
      message: string;
    }
  | {
      type: 'room_list';
      rooms: RoomSummary[];
    }
  | {
      type: 'room_joined';
      room: RoomDetail;
      selfId: string;
    }
  | {
      type: 'room_updated';
      room: RoomDetail;
    }
  | {
      type: 'room_left';
    }
  | {
      type: 'match_state';
      match: MatchState;
    }
  | {
      type: 'snapshot';
      tick: number;
      serverTime: number;
      match: MatchState;
      players: PlayerSnapshot[];
      grenades: GrenadeSnapshot[];
      smokes: SmokeSnapshot[];
      bomb: BombSnapshot | null;
    }
  | {
      type: 'game_event';
      event: GameEvent;
    }
  | {
      type: 'chat';
      senderId: string;
      senderName: string;
      team: Team;
      text: string;
      timestamp: number;
    };

export interface ServerInfoResponse {
  port: number;
  addresses: string[];
  urls: string[];
  roomCount: number;
  playerCount: number;
}

export interface PlayerStatsRecord {
  name: string;
  kills: number;
  deaths: number;
  headshots: number;
  wins: number;
  matches: number;
  kd: number;
  hsRate: number;
  lastPlayedAt: number;
}

export interface StatsResponse {
  updatedAt: number;
  players: PlayerStatsRecord[];
}

// Shared match & simulation constants
export const DEFAULT_TICK_RATE = 60;
export const DEFAULT_SNAPSHOT_RATE = 20;
export const DEFAULT_RESPAWN_DELAY_SEC = 2.0;
export const DEFAULT_MAX_PLAYERS = 12;
export const DEFAULT_TDM_SCORE_LIMIT = 30;
export const DEFAULT_FFA_SCORE_LIMIT = 20;
export const DEFAULT_TIME_LIMIT_SEC = 600;
export const MAX_PLAYER_HP = 100;
export const MAX_PLAYER_ARMOR = 100;
export const SPAWN_PROTECTION_SEC = 1.0;

// Defuse (Bomb) mode constants
export const DEFUSE_MAX_ROUNDS = 15;
export const DEFUSE_WIN_ROUNDS = 8;
export const DEFUSE_BUY_TIME_SEC = 15;
export const DEFUSE_ROUND_TIME_SEC = 115;
export const DEFUSE_ROUND_END_SEC = 5;
export const BOMB_PLANT_TIME_SEC = 3.2;
export const BOMB_DEFUSE_TIME_SEC = 5.0;
export const BOMB_FUSE_TIME_SEC = 40.0;
export const BOMB_BLAST_RADIUS = 18.0;
export const ROUND_WIN_REWARD = 3250;
export const ROUND_LOSS_BASE_REWARD = 1400;
export const ROUND_LOSS_STREAK_BONUS = 500;
export const BOMB_PLANT_REWARD = 300;
export const BOMB_DEFUSE_REWARD = 300;
