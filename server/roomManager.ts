import { isMapId } from '../shared/maps';
import { isGameMode } from '../shared/protocol';
import type { ClientMessage, RoomSummary, ServerMessage } from '../shared/protocol';
import { isWeaponPreset } from '../shared/weapons';
import { GameRoom } from './gameRoom';
import type { ClientConnection, GameRoomConfig } from './gameRoom';
import type { StatsStore } from './statsStore';

export type { ClientConnection } from './gameRoom';

const MAX_NAME_LENGTH = 20;
const MAX_ROOM_NAME_LENGTH = 40;

export interface RoomManagerOptions {
  statsStore?: StatsStore;
  roomDefaults?: Partial<
    Pick<
      GameRoomConfig,
      | 'respawnDelaySec'
      | 'spawnProtectionSec'
      | 'matchEndDelaySec'
      | 'defuseBuyTimeSec'
      | 'defuseRoundTimeSec'
      | 'defuseRoundEndSec'
      | 'bombPlantTimeSec'
      | 'bombDefuseTimeSec'
      | 'bombFuseTimeSec'
      | 'smokeDurationSec'
      | 'gunGameLadder'
      | 'tickRate'
      | 'snapshotRate'
    >
  >;
}

function sanitizeNickname(raw: string | undefined, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH);
  return cleaned || fallback;
}

function sanitizeRoomName(raw: string | undefined, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_ROOM_NAME_LENGTH);
  return cleaned || fallback;
}

export class RoomManager {
  private readonly clients = new Map<string, ClientConnection>();
  private readonly rooms = new Map<string, GameRoom>();
  private readonly statsStore?: StatsStore;
  private readonly roomDefaults: NonNullable<RoomManagerOptions['roomDefaults']>;
  private clientSeq = 0;
  private roomSeq = 0;

  constructor(options?: RoomManagerOptions) {
    this.statsStore = options?.statsStore;
    this.roomDefaults = options?.roomDefaults ?? {};
    this.createDefaultRooms();
  }

  private createDefaultRooms(): void {
    const notifyChange = () => this.broadcastRoomListToLobby();

    const dust2Defuse = new GameRoom({
      id: 'default-dust2-defuse',
      name: 'Dust2 经典爆破 (C4)',
      mode: 'defuse',
      mapId: 'mini_dust2',
      weaponPreset: 'all',
      maxPlayers: 12,
      scoreLimit: 8,
      timeLimitSec: 1200,
      persistent: true,
      statsStore: this.statsStore,
      onSummaryChange: notifyChange,
      ...this.roomDefaults,
    });

    const infernoTdm = new GameRoom({
      id: 'default-inferno-tdm',
      name: '小镇 团队死斗 (TDM)',
      mode: 'tdm',
      mapId: 'mini_inferno',
      weaponPreset: 'all',
      maxPlayers: 12,
      scoreLimit: 30,
      timeLimitSec: 600,
      persistent: true,
      statsStore: this.statsStore,
      onSummaryChange: notifyChange,
      ...this.roomDefaults,
    });

    const warehouseGunGame = new GameRoom({
      id: 'default-warehouse-gungame',
      name: '迷你仓库 军备竞赛 (GunGame)',
      mode: 'gungame',
      mapId: 'mini_warehouse',
      weaponPreset: 'all',
      maxPlayers: 10,
      scoreLimit: 10,
      timeLimitSec: 600,
      persistent: true,
      statsStore: this.statsStore,
      onSummaryChange: notifyChange,
      ...this.roomDefaults,
    });

    this.rooms.set(dust2Defuse.id, dust2Defuse);
    this.rooms.set(infernoTdm.id, infernoTdm);
    this.rooms.set(warehouseGunGame.id, warehouseGunGame);
  }

  public addClient(
    send: (msg: ServerMessage) => void,
    sendRaw?: (raw: string) => void,
  ): ClientConnection {
    const seq = ++this.clientSeq;
    const id = `p_${seq}_${Math.random().toString(36).slice(2, 6)}`;
    const client: ClientConnection = {
      id,
      name: `Player-${seq}`,
      pingMs: 0,
      roomId: null,
      send,
      sendRaw,
    };
    this.clients.set(id, client);
    return client;
  }

  public removeClient(clientId: string): void {
    const client = this.clients.get(clientId);
    if (!client) return;

    if (client.roomId) {
      this.leaveCurrentRoom(client, false);
    }
    this.clients.delete(clientId);
  }

  public updateClientPing(clientId: string, pingMs: number): void {
    const client = this.clients.get(clientId);
    if (!client || !Number.isFinite(pingMs)) return;
    client.pingMs = Math.max(0, Math.round(pingMs));
  }

  public getRoom(roomId: string): GameRoom | undefined {
    return this.rooms.get(roomId);
  }

  public getRoomSummaries(): RoomSummary[] {
    return Array.from(this.rooms.values()).map((r) => r.getSummary());
  }

  public getStats(): { roomCount: number; playerCount: number } {
    return {
      roomCount: this.rooms.size,
      playerCount: this.clients.size,
    };
  }

  public handleMessage(client: ClientConnection, msg: ClientMessage): void {
    switch (msg.type) {
      case 'ping': {
        client.send({
          type: 'pong',
          clientTime: msg.clientTime,
          serverTime: Date.now(),
        });
        return;
      }

      case 'set_name': {
        const nextName = sanitizeNickname(msg.name, client.name);
        client.name = nextName;
        if (client.roomId) {
          this.rooms.get(client.roomId)?.handlePlayerNameChanged(client.id);
        }
        return;
      }

      case 'list_rooms': {
        client.send({
          type: 'room_list',
          rooms: this.getRoomSummaries(),
        });
        return;
      }

      case 'create_room': {
        if (!isMapId(msg.mapId)) {
          client.send({
            type: 'error',
            code: 'INVALID_MAP',
            message: `Invalid mapId: ${String(msg.mapId)}`,
          });
          return;
        }
        if (!isGameMode(msg.mode)) {
          client.send({
            type: 'error',
            code: 'INVALID_MODE',
            message: `Invalid mode: ${String(msg.mode)}`,
          });
          return;
        }
        if (msg.weaponPreset !== undefined && !isWeaponPreset(msg.weaponPreset)) {
          client.send({
            type: 'error',
            code: 'INVALID_PRESET',
            message: `Invalid weaponPreset: ${String(msg.weaponPreset)}`,
          });
          return;
        }
        if (
          !Number.isFinite(msg.maxPlayers) ||
          msg.maxPlayers < 2 ||
          msg.maxPlayers > 16 ||
          !Number.isFinite(msg.scoreLimit) ||
          msg.scoreLimit < 1 ||
          msg.scoreLimit > 200 ||
          !Number.isFinite(msg.timeLimitSec) ||
          msg.timeLimitSec < 30 ||
          msg.timeLimitSec > 3600
        ) {
          client.send({
            type: 'error',
            code: 'INVALID_ROOM_SETTINGS',
            message: 'Room parameters are out of valid bounds.',
          });
          return;
        }

        if (client.roomId) {
          this.leaveCurrentRoom(client, false);
        }

        client.name = sanitizeNickname(msg.playerName, client.name);
        const roomId = `room_${++this.roomSeq}_${Math.random().toString(36).slice(2, 6)}`;
        const roomName = sanitizeRoomName(msg.name, `${client.name} 的房间`);

        const room = new GameRoom({
          id: roomId,
          name: roomName,
          mapId: msg.mapId,
          mode: msg.mode,
          weaponPreset: msg.weaponPreset ?? 'all',
          maxPlayers: Math.floor(msg.maxPlayers),
          scoreLimit: Math.floor(msg.scoreLimit),
          timeLimitSec: Math.floor(msg.timeLimitSec),
          persistent: false,
          statsStore: this.statsStore,
          onSummaryChange: () => this.broadcastRoomListToLobby(),
          ...this.roomDefaults,
        });

        this.rooms.set(room.id, room);
        room.addPlayer(client);
        this.broadcastRoomListToLobby();
        return;
      }

      case 'join_room': {
        const room = this.rooms.get(msg.roomId);
        if (!room) {
          client.send({
            type: 'error',
            code: 'ROOM_NOT_FOUND',
            message: 'Room does not exist.',
          });
          return;
        }

        if (client.roomId === room.id) {
          client.send({
            type: 'room_joined',
            room: room.getDetail(),
            selfId: client.id,
          });
          return;
        }

        if (room.playerCount >= room.maxPlayers) {
          client.send({
            type: 'error',
            code: 'ROOM_FULL',
            message: 'Room is full.',
          });
          return;
        }

        if (client.roomId) {
          this.leaveCurrentRoom(client, false);
        }

        client.name = sanitizeNickname(msg.playerName, client.name);
        const joined = room.addPlayer(client, msg.team);
        if (!joined) {
          client.send({
            type: 'error',
            code: 'JOIN_FAILED',
            message: 'Could not join room.',
          });
          return;
        }
        this.broadcastRoomListToLobby();
        return;
      }

      case 'leave_room': {
        this.leaveCurrentRoom(client, true);
        return;
      }

      case 'select_team': {
        const room = this.requireClientRoom(client);
        if (!room) return;
        room.handleSelectTeam(client.id, msg.team);
        return;
      }

      case 'select_loadout': {
        const room = this.requireClientRoom(client);
        if (!room) return;
        room.handleSelectLoadout(client.id, msg.loadout);
        return;
      }

      case 'buy_item': {
        const room = this.requireClientRoom(client);
        if (!room) return;
        room.handleBuyItem(client.id, msg.item);
        return;
      }

      case 'update_room_settings': {
        const room = this.requireClientRoom(client);
        if (!room) return;
        room.handleUpdateSettings(client.id, {
          name: msg.name,
          mapId: msg.mapId,
          mode: msg.mode,
          weaponPreset: msg.weaponPreset,
          scoreLimit: msg.scoreLimit,
          timeLimitSec: msg.timeLimitSec,
        });
        return;
      }

      case 'kick_player': {
        const room = this.requireClientRoom(client);
        if (!room) return;
        if (room.getHostId() !== client.id) {
          client.send({
            type: 'error',
            code: 'NOT_HOST',
            message: 'Only the room host can kick players.',
          });
          return;
        }
        if (msg.targetId === client.id) {
          client.send({
            type: 'error',
            code: 'INVALID_TARGET',
            message: 'Host cannot kick themselves.',
          });
          return;
        }
        const target = this.clients.get(msg.targetId);
        if (!target || target.roomId !== room.id || !room.hasPlayer(target.id)) {
          client.send({
            type: 'error',
            code: 'PLAYER_NOT_FOUND',
            message: 'Target player is not in this room.',
          });
          return;
        }

        room.removePlayer(target.id);
        target.send({
          type: 'error',
          code: 'KICKED',
          message: '你已被房主移出房间。',
        });
        target.send({ type: 'room_left' });
        target.send({ type: 'room_list', rooms: this.getRoomSummaries() });
        this.broadcastRoomListToLobby(target.id);
        return;
      }

      case 'radio': {
        const room = this.requireClientRoom(client);
        if (!room) return;
        room.handleRadio(client.id, msg.code);
        return;
      }

      case 'spectate_target': {
        const room = this.requireClientRoom(client);
        if (!room) return;
        room.handleSpectateTarget(client.id, msg.targetId);
        return;
      }

      case 'start_match': {
        const room = this.requireClientRoom(client);
        if (!room) return;
        room.handleStartMatch(client.id);
        return;
      }

      case 'restart_match': {
        const room = this.requireClientRoom(client);
        if (!room) return;
        room.handleRestartMatch(client.id);
        return;
      }

      case 'input': {
        if (!client.roomId) return;
        const room = this.rooms.get(client.roomId);
        if (!room) return;
        room.handleInput(client.id, msg.packet);
        return;
      }

      case 'chat': {
        const room = this.requireClientRoom(client);
        if (!room) return;
        room.handleChat(client.id, msg.text);
        return;
      }
    }
  }

  public shutdown(): void {
    for (const room of this.rooms.values()) {
      room.destroy();
    }
    this.rooms.clear();
    this.clients.clear();
  }

  private requireClientRoom(client: ClientConnection): GameRoom | null {
    if (!client.roomId) {
      client.send({
        type: 'error',
        code: 'NOT_IN_ROOM',
        message: 'You are not currently in a room.',
      });
      return null;
    }
    const room = this.rooms.get(client.roomId);
    if (!room) {
      client.roomId = null;
      client.send({
        type: 'error',
        code: 'ROOM_NOT_FOUND',
        message: 'Room no longer exists.',
      });
      return null;
    }
    return room;
  }

  private leaveCurrentRoom(client: ClientConnection, notifyClient: boolean): void {
    const roomId = client.roomId;
    if (!roomId) {
      if (notifyClient) {
        client.send({ type: 'room_left' });
      }
      return;
    }

    const room = this.rooms.get(roomId);
    if (room) {
      room.removePlayer(client.id);
      if (room.playerCount === 0 && !room.persistent) {
        room.destroy();
        this.rooms.delete(room.id);
      }
    } else {
      client.roomId = null;
    }

    if (notifyClient) {
      client.send({ type: 'room_left' });
      client.send({ type: 'room_list', rooms: this.getRoomSummaries() });
    }
    this.broadcastRoomListToLobby(notifyClient ? client.id : undefined);
  }

  private broadcastRoomListToLobby(excludeClientId?: string): void {
    const rooms = this.getRoomSummaries();
    const msg: ServerMessage = { type: 'room_list', rooms };
    let raw: string | null = null;
    for (const client of this.clients.values()) {
      if (client.roomId === null && client.id !== excludeClientId) {
        if (client.sendRaw) {
          if (raw === null) raw = JSON.stringify(msg);
          client.sendRaw(raw);
        } else {
          client.send(msg);
        }
      }
    }
  }
}
