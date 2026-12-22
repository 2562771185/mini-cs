import { isMapId } from '../shared/maps';
import type { ClientMessage, RoomSummary, ServerMessage } from '../shared/protocol';
import { GameRoom } from './gameRoom';
import type { ClientConnection, GameRoomConfig } from './gameRoom';

export type { ClientConnection } from './gameRoom';

const MAX_NAME_LENGTH = 20;
const MAX_ROOM_NAME_LENGTH = 40;

export interface RoomManagerOptions {
  roomDefaults?: Partial<
    Pick<
      GameRoomConfig,
      'respawnDelaySec' | 'spawnProtectionSec' | 'matchEndDelaySec' | 'tickRate' | 'snapshotRate'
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
  private readonly roomDefaults: NonNullable<RoomManagerOptions['roomDefaults']>;
  private clientSeq = 0;
  private roomSeq = 0;

  constructor(options?: RoomManagerOptions) {
    this.roomDefaults = options?.roomDefaults ?? {};
    this.createDefaultRooms();
  }

  private createDefaultRooms(): void {
    const notifyChange = () => this.broadcastRoomListToLobby();

    const dust2Tdm = new GameRoom({
      id: 'default-dust2-tdm',
      name: 'Dust2 团队死斗 (TDM)',
      mode: 'tdm',
      mapId: 'mini_dust2',
      maxPlayers: 12,
      scoreLimit: 30,
      timeLimitSec: 600,
      persistent: true,
      onSummaryChange: notifyChange,
      ...this.roomDefaults,
    });

    const warehouseFfa = new GameRoom({
      id: 'default-warehouse-ffa',
      name: '迷你仓库 混战 (FFA)',
      mode: 'ffa',
      mapId: 'mini_warehouse',
      maxPlayers: 10,
      scoreLimit: 25,
      timeLimitSec: 480,
      persistent: true,
      onSummaryChange: notifyChange,
      ...this.roomDefaults,
    });

    this.rooms.set(dust2Tdm.id, dust2Tdm);
    this.rooms.set(warehouseFfa.id, warehouseFfa);
  }

  public addClient(send: (msg: ServerMessage) => void): ClientConnection {
    const seq = ++this.clientSeq;
    const id = `p_${seq}_${Math.random().toString(36).slice(2, 6)}`;
    const client: ClientConnection = {
      id,
      name: `Player-${seq}`,
      pingMs: 0,
      roomId: null,
      send,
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
        if (msg.mode !== 'tdm' && msg.mode !== 'ffa' && msg.mode !== 'bomb') {
          client.send({
            type: 'error',
            code: 'INVALID_MODE',
            message: `Invalid mode: ${String(msg.mode)}`,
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
          maxPlayers: Math.floor(msg.maxPlayers),
          scoreLimit: Math.floor(msg.scoreLimit),
          timeLimitSec: Math.floor(msg.timeLimitSec),
          persistent: false,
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

      case 'update_room_settings': {
        const room = this.requireClientRoom(client);
        if (!room) return;
        room.handleUpdateSettings(client.id, {
          mapId: msg.mapId,
          mode: msg.mode,
          scoreLimit: msg.scoreLimit,
          timeLimitSec: msg.timeLimitSec,
        });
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

      case 'buy': {
        const room = this.requireClientRoom(client);
        if (!room) return;
        room.handleBuy(client.id, msg.item);
        return;
      }

      case 'debug_set': {
        const room = this.requireClientRoom(client);
        if (!room) return;
        room.handleDebugSet(client.id, {
          weaponId: msg.weaponId,
          damage: msg.damage,
          fireRateRpm: msg.fireRateRpm,
          headshotMultiplier: msg.headshotMultiplier,
          reloadTimeSec: msg.reloadTimeSec,
          magSize: msg.magSize,
        });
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
    for (const client of this.clients.values()) {
      if (client.roomId === null && client.id !== excludeClientId) {
        client.send(msg);
      }
    }
  }
}
