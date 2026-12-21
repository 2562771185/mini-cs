import type { MapId, Vec3 } from './maps';
import type {
  GrenadeWeaponId,
  PrimaryWeaponId,
  SecondaryWeaponId,
  WeaponId,
  WeaponSlot,
} from './weapons';

export type Team = 'ct' | 't' | 'ffa';
export type GameMode = 'tdm' | 'ffa';
export type MatchPhase = 'lobby' | 'playing' | 'ended';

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
  /** 0 = no switch, 1..5 = switch to weapon slot. */
  switchSlot: WeaponSlot | 0;
}

export interface RoomSummary {
  id: string;
  name: string;
  mapId: MapId;
  mode: GameMode;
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
  timeRemainingSec: number;
  scoreLimit: number;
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
  alive: boolean;
  respawnTimerSec: number;
  activeSlot: WeaponSlot;
  weaponId: WeaponId;
  ammoInMag: number;
  ammoReserve: number;
  reloading: boolean;
  reloadRemainingSec: number;
  scoped: boolean;
  hasHe: boolean;
  hasFlash: boolean;
  flashBlindSec: number;
  kills: number;
  deaths: number;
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
      kind: 'flash_blind';
      victimId: string;
      durationSec: number;
      intensity: number;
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
      type: 'update_room_settings';
      mapId?: MapId;
      mode?: GameMode;
      scoreLimit?: number;
      timeLimitSec?: number;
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

// Shared match & simulation constants
export const DEFAULT_TICK_RATE = 60;
export const DEFAULT_SNAPSHOT_RATE = 20;
export const DEFAULT_RESPAWN_DELAY_SEC = 2.0;
export const DEFAULT_MAX_PLAYERS = 12;
export const DEFAULT_TDM_SCORE_LIMIT = 30;
export const DEFAULT_FFA_SCORE_LIMIT = 20;
export const DEFAULT_TIME_LIMIT_SEC = 600;
export const MAX_PLAYER_HP = 100;
export const SPAWN_PROTECTION_SEC = 1.0;
