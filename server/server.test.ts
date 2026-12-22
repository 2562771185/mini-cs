import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { MAP_MINI_DUST2 } from '../shared/maps';
import { getEyePosition } from '../shared/physics';
import type {
  ClientMessage,
  GameEvent,
  InputPacket,
  ServerInfoResponse,
  ServerMessage,
  StatsResponse,
} from '../shared/protocol';
import {
  BOMB_DEFUSE_REWARD,
  BOMB_PLANT_REWARD,
  ROUND_LOSS_BASE_REWARD,
  ROUND_WIN_REWARD,
} from '../shared/protocol';
import {
  HELMET_UPGRADE_PRICE,
  KEVLAR_PRICE,
  START_MONEY,
  WEAPONS,
  calculateDamageWithArmor,
} from '../shared/weapons';
import { createGameServer } from './index';
import type { CreateGameServerOptions, GameServerInstance, HealthResponse } from './index';

interface TestClient {
  ws: WebSocket;
  id: string;
  messages: ServerMessage[];
  send(msg: ClientMessage): void;
  sendRaw(raw: string): void;
  waitFor<T extends ServerMessage>(
    predicate: (msg: ServerMessage) => msg is T,
    timeoutMs?: number,
    fromIndex?: number,
  ): Promise<T>;
  waitForEvent<K extends GameEvent['kind']>(
    kind: K,
    extraPredicate?: (ev: Extract<GameEvent, { kind: K }>) => boolean,
    timeoutMs?: number,
    fromIndex?: number,
  ): Promise<Extract<GameEvent, { kind: K }>>;
  close(): Promise<void>;
}

function makeInput(overrides: Partial<InputPacket> & { seq: number }): InputPacket {
  return {
    dt: 1 / 60,
    forward: 0,
    right: 0,
    yaw: 0,
    pitch: 0,
    jump: false,
    crouch: false,
    walk: false,
    fire: false,
    scope: false,
    reload: false,
    switchSlot: 0,
    use: false,
    inspect: false,
    ...overrides,
  };
}

function aimAt(
  fromPos: { x: number; y: number; z: number },
  targetPoint: { x: number; y: number; z: number },
  crouched = false,
): { yaw: number; pitch: number } {
  const eye = getEyePosition(fromPos, crouched);
  const dx = targetPoint.x - eye.x;
  const dy = targetPoint.y - eye.y;
  const dz = targetPoint.z - eye.z;
  const horiz = Math.hypot(dx, dz);
  return {
    yaw: Math.atan2(-dx, -dz),
    pitch: Math.atan2(dy, horiz),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('Mini-CS LAN Server Integration (v2)', () => {
  const servers: GameServerInstance[] = [];
  const clients: TestClient[] = [];
  const tempDirs: string[] = [];

  async function startServer(options?: CreateGameServerOptions): Promise<GameServerInstance> {
    const server = await createGameServer(0, {
      silent: true,
      statsPath: ':memory:',
      publicUrl: '',
      ...options,
    });
    servers.push(server);
    return server;
  }

  async function connectClient(port: number): Promise<TestClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const messages: ServerMessage[] = [];
    const waiters: Array<{
      predicate: (msg: ServerMessage) => boolean;
      resolve: (msg: ServerMessage) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }> = [];

    ws.on('message', (data) => {
      const parsed = JSON.parse(data.toString('utf8')) as ServerMessage;
      messages.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i--) {
        const w = waiters[i];
        if (w.predicate(parsed)) {
          clearTimeout(w.timer);
          waiters.splice(i, 1);
          w.resolve(parsed);
        }
      }
    });

    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', (err) => reject(err));
    });

    const waitFor = <T extends ServerMessage>(
      predicate: (msg: ServerMessage) => msg is T,
      timeoutMs = 5000,
      fromIndex = 0,
    ): Promise<T> => {
      for (let i = fromIndex; i < messages.length; i++) {
        const m = messages[i];
        if (predicate(m)) {
          return Promise.resolve(m);
        }
      }
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((w) => w.timer === timer);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(new Error(`Timed out after ${timeoutMs}ms waiting for server message`));
        }, timeoutMs);
        waiters.push({
          predicate: predicate as (msg: ServerMessage) => boolean,
          resolve: resolve as (msg: ServerMessage) => void,
          reject,
          timer,
        });
      });
    };

    const waitForEvent = async <K extends GameEvent['kind']>(
      kind: K,
      extraPredicate?: (ev: Extract<GameEvent, { kind: K }>) => boolean,
      timeoutMs = 5000,
      fromIndex = 0,
    ): Promise<Extract<GameEvent, { kind: K }>> => {
      const msg = await waitFor(
        (m): m is Extract<ServerMessage, { type: 'game_event' }> =>
          m.type === 'game_event' &&
          m.event.kind === kind &&
          (!extraPredicate || extraPredicate(m.event as Extract<GameEvent, { kind: K }>)),
        timeoutMs,
        fromIndex,
      );
      return msg.event as Extract<GameEvent, { kind: K }>;
    };

    const welcome = await waitFor(
      (m): m is Extract<ServerMessage, { type: 'welcome' }> => m.type === 'welcome',
    );

    const client: TestClient = {
      ws,
      id: welcome.clientId,
      messages,
      send(msg: ClientMessage) {
        ws.send(JSON.stringify(msg));
      },
      sendRaw(raw: string) {
        ws.send(raw);
      },
      waitFor,
      waitForEvent,
      async close() {
        for (const w of waiters) {
          clearTimeout(w.timer);
        }
        waiters.length = 0;
        if (ws.readyState === WebSocket.CLOSED) return;
        await new Promise<void>((resolve) => {
          ws.once('close', () => resolve());
          ws.close();
        });
      },
    };

    clients.push(client);
    return client;
  }

  afterEach(async () => {
    for (const c of clients.splice(0)) {
      await c.close();
    }
    for (const s of servers.splice(0)) {
      await s.close();
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves /api/info, /api/stats, static files, and 503 fallback cleanly', async () => {
    const missingDist = path.join(os.tmpdir(), `mini-cs-missing-${Date.now()}`);
    const server = await startServer({ distDir: missingDist });

    // 1. /api/info returns 3 default rooms
    const infoRes = await fetch(`http://127.0.0.1:${server.port}/api/info`);
    expect(infoRes.status).toBe(200);
    const info = (await infoRes.json()) as ServerInfoResponse;
    expect(info.port).toBe(server.port);
    expect(Array.isArray(info.addresses)).toBe(true);
    expect(info.urls.length).toBeGreaterThanOrEqual(1);
    expect(info.urls.every((u) => u.endsWith(`:${server.port}`))).toBe(true);
    expect(info.roomCount).toBe(3);
    expect(info.playerCount).toBe(0);

    // 2. /api/stats returns valid StatsResponse
    const statsRes = await fetch(`http://127.0.0.1:${server.port}/api/stats`);
    expect(statsRes.status).toBe(200);
    const stats = (await statsRes.json()) as StatsResponse;
    expect(typeof stats.updatedAt).toBe('number');
    expect(Array.isArray(stats.players)).toBe(true);
    expect(stats.players).toHaveLength(0);

    // Connecting a client updates playerCount
    const c1 = await connectClient(server.port);
    const infoWithClient = (await (
      await fetch(`http://127.0.0.1:${server.port}/api/info`)
    ).json()) as ServerInfoResponse;
    expect(infoWithClient.playerCount).toBe(1);
    await c1.close();

    // 3. Missing dist/ responds 503
    const missingRes = await fetch(`http://127.0.0.1:${server.port}/`);
    expect(missingRes.status).toBe(503);
    expect(await missingRes.text()).toContain('npm run build');

    // 4. Static files + MIME types + SPA fallback
    const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-cs-dist-'));
    tempDirs.push(tmpDist);
    fs.writeFileSync(path.join(tmpDist, 'index.html'), '<!doctype html><html>Mini-CS</html>');
    fs.writeFileSync(path.join(tmpDist, 'app.js'), 'console.log("ok");');
    fs.writeFileSync(path.join(tmpDist, 'style.css'), 'body { color: #fff; }');

    const staticServer = await startServer({ distDir: tmpDist });

    const htmlRes = await fetch(`http://127.0.0.1:${staticServer.port}/`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('content-type')).toContain('text/html');

    const jsRes = await fetch(`http://127.0.0.1:${staticServer.port}/app.js`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get('content-type')).toContain('application/javascript');

    const cssRes = await fetch(`http://127.0.0.1:${staticServer.port}/style.css`);
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get('content-type')).toContain('text/css');

    const spaRes = await fetch(`http://127.0.0.1:${staticServer.port}/rooms/custom`);
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers.get('content-type')).toContain('text/html');
  });

  it('safely handles invalid JSON & malformed payloads without crashing, plus ping/pong', async () => {
    const server = await startServer();
    const c1 = await connectClient(server.port);

    const idx1 = c1.messages.length;
    c1.sendRaw('{not valid json!!!');
    const err1 = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'error' }> => m.type === 'error',
      3000,
      idx1,
    );
    expect(err1.code).toBe('INVALID_MESSAGE');

    const idx2 = c1.messages.length;
    c1.sendRaw(JSON.stringify({ type: 'buy_item', item: 12345 }));
    const err2 = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'error' }> => m.type === 'error',
      3000,
      idx2,
    );
    expect(err2.code).toBe('INVALID_MESSAGE');

    const now = Date.now();
    c1.send({ type: 'ping', clientTime: now });
    const pong = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'pong' }> => m.type === 'pong',
    );
    expect(pong.clientTime).toBe(now);
  });

  it('pre-creates 3 default rooms, balances TDM teams, supports spectators, loadout switching, and custom room lifecycle', async () => {
    const server = await startServer();
    const c1 = await connectClient(server.port);
    const c2 = await connectClient(server.port);
    const spec = await connectClient(server.port);

    const listIdx = c1.messages.length;
    c1.send({ type: 'list_rooms' });
    const listMsg = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_list' }> => m.type === 'room_list',
      3000,
      listIdx,
    );
    expect(listMsg.rooms).toHaveLength(3);
    const defuseRoom = listMsg.rooms.find((r) => r.mode === 'defuse');
    const tdmRoom = listMsg.rooms.find((r) => r.mode === 'tdm');
    const ggRoom = listMsg.rooms.find((r) => r.mode === 'gungame');

    expect(defuseRoom?.mapId).toBe('mini_dust2');
    expect(defuseRoom?.scoreLimit).toBe(8);
    expect(tdmRoom?.mapId).toBe('mini_inferno');
    expect(tdmRoom?.scoreLimit).toBe(30);
    expect(ggRoom?.mapId).toBe('mini_warehouse');
    expect(ggRoom?.scoreLimit).toBe(10);

    // Join TDM room -> CT, T auto-balance + spectator joins 'spec'
    c1.send({ type: 'join_room', roomId: tdmRoom!.id, playerName: 'Alpha' });
    const joined1 = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    expect(joined1.room.players.find((p) => p.id === c1.id)?.team).toBe('ct');

    c2.send({ type: 'join_room', roomId: tdmRoom!.id, playerName: 'Bravo' });
    const joined2 = await c2.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    expect(joined2.room.players.find((p) => p.id === c2.id)?.team).toBe('t');

    spec.send({ type: 'join_room', roomId: tdmRoom!.id, playerName: 'Observer', team: 'spec' });
    const specJoined = await spec.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    expect(specJoined.room.players.find((p) => p.id === spec.id)?.team).toBe('spec');

    // Spectator receives snapshot with alive=false and valid spectatingTargetId, and can cycle next/prev
    const specSnap = await spec.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && m.players.some((p) => p.id === spec.id),
    );
    const obsSnap = specSnap.players.find((p) => p.id === spec.id)!;
    expect(obsSnap.alive).toBe(false);
    expect([c1.id, c2.id]).toContain(obsSnap.spectatingTargetId);

    const firstTarget = obsSnap.spectatingTargetId;
    const cycleIdx = spec.messages.length;
    spec.send({ type: 'spectate_target', targetId: 'next' });
    const cycledSnap = await spec.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' &&
        m.players.find((p) => p.id === spec.id)?.spectatingTargetId !== firstTarget,
      3000,
      cycleIdx,
    );
    const secondTarget = cycledSnap.players.find((p) => p.id === spec.id)!.spectatingTargetId;
    expect(secondTarget).not.toBe(firstTarget);
    expect([c1.id, c2.id]).toContain(secondTarget);

    // Loadout change during spawn protection applies immediately (including new SMG mp5!)
    const loadoutIdx = c1.messages.length;
    c1.send({ type: 'select_loadout', loadout: { primary: 'mp5', secondary: 'deagle' } });
    const snapAfterLoadout = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && m.players.find((p) => p.id === c1.id)?.weaponId === 'mp5',
      3000,
      loadoutIdx,
    );
    expect(snapAfterLoadout.players.find((p) => p.id === c1.id)?.weaponId).toBe('mp5');

    // Create custom room -> 4 rooms total -> leave destroys it back to 3 default rooms
    const createIdx = c1.messages.length;
    c1.send({
      type: 'create_room',
      name: 'Temp Arena',
      mapId: 'mini_awp_arena',
      mode: 'ffa',
      weaponPreset: 'all',
      maxPlayers: 6,
      scoreLimit: 15,
      timeLimitSec: 300,
      playerName: 'Alpha',
    });
    await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> =>
        m.type === 'room_joined' && m.room.name === 'Temp Arena',
      3000,
      createIdx,
    );
    expect(server.roomManager.getRoomSummaries()).toHaveLength(4);

    const leaveIdx = c1.messages.length;
    c1.send({ type: 'leave_room' });
    await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_left' }> => m.type === 'room_left',
      3000,
      leaveIdx,
    );
    expect(server.roomManager.getRoomSummaries()).toHaveLength(3);
  });

  it('processes authoritative movement, inspect throttling, armored combat, killStreak, respawn, and persists /api/stats', async () => {
    const server = await startServer({
      roomManagerOptions: {
        roomDefaults: {
          respawnDelaySec: 0.35,
          spawnProtectionSec: 1.5,
        },
      },
    });
    const shooter = await connectClient(server.port);
    const victim = await connectClient(server.port);

    shooter.send({
      type: 'create_room',
      name: 'Combat Arena',
      mapId: 'mini_warehouse',
      mode: 'tdm',
      maxPlayers: 4,
      scoreLimit: 10,
      timeLimitSec: 300,
      playerName: 'SniperAce',
    });
    const joined = await shooter.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    const roomId = joined.room.id;

    victim.send({ type: 'join_room', roomId, playerName: 'TargetBot' });
    await victim.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );

    shooter.send({ type: 'select_loadout', loadout: { primary: 'ak47', secondary: 'deagle' } });
    await shooter.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && m.players.find((p) => p.id === shooter.id)?.weaponId === 'ak47',
    );

    const room = server.roomManager.getRoom(roomId)!;

    // 1. Movement input & inspect event
    const yawEast = -Math.PI / 2;
    room.setPlayerPose(shooter.id, -4, 0, -14.8, yawEast, 0, { clearSpawnProtection: true });
    const moveIdx = shooter.messages.length;
    for (let seq = 1; seq <= 8; seq++) {
      shooter.send({
        type: 'input',
        packet: makeInput({
          seq,
          dt: 1 / 60,
          forward: 1,
          yaw: yawEast,
          pitch: 0,
          inspect: seq === 1,
        }),
      });
    }
    const inspectEv = await shooter.waitForEvent(
      'inspect',
      (ev) => ev.playerId === shooter.id && ev.weaponId === 'ak47',
      2000,
      moveIdx,
    );
    expect(inspectEv.weaponId).toBe('ak47');

    const movedSnap = await shooter.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' &&
        (m.players.find((p) => p.id === shooter.id)?.lastProcessedInputSeq ?? 0) >= 8,
      3000,
      moveIdx,
    );
    expect(movedSnap.players.find((p) => p.id === shooter.id)!.x).toBeGreaterThan(-3.6);

    // 2. Align players 4m apart: TDM spawns with armor=100, hasHelmet=true
    const shooterPos = { x: -2, y: 0, z: -14.8 };
    const victimPos = { x: 2, y: 0, z: -14.8 };
    const bodyAim = aimAt(shooterPos, { x: victimPos.x, y: 0.9, z: victimPos.z });
    room.setPlayerPose(shooter.id, shooterPos.x, shooterPos.y, shooterPos.z, bodyAim.yaw, bodyAim.pitch, {
      clearSpawnProtection: true,
    });
    room.setPlayerPose(victim.id, victimPos.x, victimPos.y, victimPos.z, Math.PI / 2, 0, {
      clearSpawnProtection: true,
      armor: 100,
      hasHelmet: true,
    });

    // Body shot against armored opponent: mitigated by calculateDamageWithArmor
    const expectedArmoredBody = calculateDamageWithArmor(
      WEAPONS.ak47.damage,
      false,
      WEAPONS.ak47.armorPen,
      100,
      true,
    );
    const bodyIdx = shooter.messages.length;
    shooter.send({
      type: 'input',
      packet: makeInput({ seq: 9, yaw: bodyAim.yaw, pitch: bodyAim.pitch, fire: true }),
    });
    const bodyHit = await shooter.waitForEvent(
      'hit',
      (ev) => ev.attackerId === shooter.id && ev.victimId === victim.id,
      3000,
      bodyIdx,
    );
    expect(bodyHit.headshot).toBe(false);
    expect(bodyHit.damage).toBe(expectedArmoredBody.hpDamage);
    expect(room.getPlayerSnapshot(victim.id)?.armor).toBe(100 - expectedArmoredBody.armorLoss);

    await sleep(350); // allow spray & cooldown reset

    // Headshot with AK-47 penetrates helmet -> 1-tap kill + killerStreak=1 + attackerPos
    const headAim = aimAt(shooterPos, { x: victimPos.x, y: 1.59, z: victimPos.z });
    const headIdx = shooter.messages.length;
    shooter.send({
      type: 'input',
      packet: makeInput({ seq: 10, yaw: headAim.yaw, pitch: headAim.pitch, fire: true }),
    });
    const killEv = await shooter.waitForEvent(
      'kill',
      (ev) => ev.killerId === shooter.id && ev.victimId === victim.id,
      3000,
      headIdx,
    );
    expect(killEv.headshot).toBe(true);
    expect(killEv.killerStreak).toBe(1);
    expect(killEv.attackerPos.x).toBeCloseTo(shooterPos.x, 1);

    // Respawn occurs cleanly
    await victim.waitForEvent('respawn', (ev) => ev.playerId === victim.id, 3000, headIdx);

    // /api/stats reflects recorded kill & headshot!
    const statsRes = await fetch(`http://127.0.0.1:${server.port}/api/stats`);
    const stats = (await statsRes.json()) as StatsResponse;
    const aceRec = stats.players.find((p) => p.name === 'SniperAce');
    expect(aceRec).toBeDefined();
    expect(aceRec?.kills).toBe(1);
    expect(aceRec?.headshots).toBe(1);
    expect(aceRec?.hsRate).toBe(1);
  });

  it('enforces TDM friendly fire OFF and supports shotgun multi-pellet + armor mitigation', async () => {
    const server = await startServer();
    const p1 = await connectClient(server.port);
    const p2 = await connectClient(server.port);

    // 1. TDM friendly fire OFF
    p1.send({
      type: 'create_room',
      name: 'FF & Shotgun Test',
      mapId: 'mini_warehouse',
      mode: 'tdm',
      maxPlayers: 4,
      scoreLimit: 10,
      timeLimitSec: 300,
      playerName: 'CT_One',
    });
    const joined = await p1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    const roomId = joined.room.id;
    p2.send({ type: 'join_room', roomId, playerName: 'CT_Two', team: 'ct' });
    await p2.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );

    const room = server.roomManager.getRoom(roomId)!;
    const aim = aimAt({ x: -2, y: 0, z: -14.8 }, { x: 2, y: 1.0, z: -14.8 });
    room.setPlayerPose(p1.id, -2, 0, -14.8, aim.yaw, aim.pitch, { clearSpawnProtection: true });
    room.setPlayerPose(p2.id, 2, 0, -14.8, Math.PI / 2, 0, { clearSpawnProtection: true });

    const ffIdx = p1.messages.length;
    p1.send({
      type: 'input',
      packet: makeInput({ seq: 1, yaw: aim.yaw, pitch: aim.pitch, fire: true }),
    });
    const ffShot = await p1.waitForEvent('shot', (ev) => ev.shooterId === p1.id, 2000, ffIdx);
    expect(ffShot.hitPlayerId).toBeNull();
    expect(room.getPlayerSnapshot(p2.id)?.hp).toBe(100);

    // 2. Switch p2 to T & p1 to Nova (8 pellets, armorPen 0.5) -> compare armored vs unarmored!
    p2.send({ type: 'select_team', team: 't' });
    await p2.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_updated' }> =>
        m.type === 'room_updated' && m.room.players.find((p) => p.id === p2.id)?.team === 't',
    );

    // Equip Nova via host room restart so p1 gets fresh spawn protection for immediate loadout switch
    p1.send({ type: 'restart_match' });
    await p1.waitForEvent('match_start');
    p1.send({ type: 'select_loadout', loadout: { primary: 'nova', secondary: 'usp' } });
    await p1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && m.players.find((p) => p.id === p1.id)?.weaponId === 'nova',
    );

    // Place 2m apart so all 8 pellets hit body cleanly
    const closeAim = aimAt({ x: 0, y: 0, z: -14.8 }, { x: 2.0, y: 0.9, z: -14.8 });
    room.setPlayerPose(p1.id, 0, 0, -14.8, closeAim.yaw, closeAim.pitch, {
      clearSpawnProtection: true,
    });
    room.setPlayerPose(p2.id, 2.0, 0, -14.8, Math.PI / 2, 0, {
      clearSpawnProtection: true,
      armor: 100,
      hasHelmet: true,
      hp: 100,
    });

    const shotIdx = p1.messages.length;
    p1.send({
      type: 'input',
      packet: makeInput({ seq: 2, yaw: closeAim.yaw, pitch: closeAim.pitch, fire: true }),
    });

    const novaHit = await p1.waitForEvent(
      'hit',
      (ev) => ev.weaponId === 'nova' && ev.victimId === p2.id,
      3000,
      shotIdx,
    );
    // Verify multiple pellet shot events emitted (Nova fires 8 pellets)
    await sleep(40);
    const novaShots = p1.messages
      .slice(shotIdx)
      .filter(
        (m) => m.type === 'game_event' && m.event.kind === 'shot' && m.event.weaponId === 'nova',
      );
    expect(novaShots).toHaveLength(WEAPONS.nova.pellets);
    // Armored body hit with Nova (armorPen=0.5): survives if <= 8 body pellets (8 * 12 = 96 <= 100) and armor drops!
    expect(novaHit.damage).toBeGreaterThanOrEqual(48);
    expect(room.getPlayerSnapshot(p2.id)!.armor).toBeLessThan(100);
  });

  it('simulates HE damage, Flashbang facing/away blind, and Smoke grenade deployment (slot 6)', async () => {
    const server = await startServer({
      roomManagerOptions: {
        roomDefaults: {
          smokeDurationSec: 5,
        },
      },
    });
    const thrower = await connectClient(server.port);
    const facingEnemy = await connectClient(server.port);
    const turnedEnemy = await connectClient(server.port);

    thrower.send({
      type: 'create_room',
      name: 'Utility Lab',
      mapId: 'mini_warehouse',
      mode: 'ffa',
      maxPlayers: 6,
      scoreLimit: 10,
      timeLimitSec: 300,
      playerName: 'UtilityPro',
    });
    const joined = await thrower.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    const roomId = joined.room.id;

    facingEnemy.send({ type: 'join_room', roomId, playerName: 'Facing' });
    await facingEnemy.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    turnedEnemy.send({ type: 'join_room', roomId, playerName: 'Turned' });
    await turnedEnemy.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );

    const room = server.roomManager.getRoom(roomId)!;
    const steepDownPitch = -1.42;
    const yawEast = -Math.PI / 2;
    room.setPlayerPose(thrower.id, -3, 0, -14.8, yawEast, steepDownPitch, {
      clearSpawnProtection: true,
    });
    room.setPlayerPose(facingEnemy.id, 3.0, 0, -14.8, Math.PI / 2, 0, {
      clearSpawnProtection: true,
    });
    room.setPlayerPose(turnedEnemy.id, 3.0, 0, -14.0, -Math.PI / 2, 0, {
      clearSpawnProtection: true,
    });

    // Throw Flash (slot 5), Smoke (slot 6), and HE (slot 4) concurrently
    const startIdx = thrower.messages.length;
    thrower.send({
      type: 'input',
      packet: makeInput({ seq: 1, yaw: yawEast, pitch: steepDownPitch, switchSlot: 5, fire: true }),
    });
    thrower.send({
      type: 'input',
      packet: makeInput({ seq: 2, yaw: yawEast, pitch: steepDownPitch, fire: false }),
    });
    thrower.send({
      type: 'input',
      packet: makeInput({ seq: 3, yaw: yawEast, pitch: steepDownPitch, switchSlot: 6, fire: true }),
    });
    thrower.send({
      type: 'input',
      packet: makeInput({ seq: 4, yaw: yawEast, pitch: steepDownPitch, fire: false }),
    });
    thrower.send({
      type: 'input',
      packet: makeInput({ seq: 5, yaw: yawEast, pitch: steepDownPitch, switchSlot: 4, fire: true }),
    });

    const smokeDeploy = await thrower.waitForEvent('smoke_deploy', undefined, 4000, startIdx);
    expect(smokeDeploy.radius).toBe(WEAPONS.smoke.smokeRadius);
    expect(smokeDeploy.ownerId).toBe(thrower.id);

    // Smoke cloud appears in snapshot.smokes
    const smokeSnap = await thrower.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && m.smokes.some((s) => s.id === smokeDeploy.smokeId),
      2000,
      startIdx,
    );
    expect(smokeSnap.smokes.find((s) => s.id === smokeDeploy.smokeId)?.radius).toBe(4.5);

    // Flashbang blinds facing enemy strongly and turned enemy weakly
    const facingBlind = await facingEnemy.waitForEvent(
      'flash_blind',
      (ev) => ev.victimId === facingEnemy.id,
      3000,
      startIdx,
    );
    expect(facingBlind.intensity).toBeGreaterThan(0.5);

    await sleep(50);
    const turnedBlindMsgs = turnedEnemy.messages
      .slice(startIdx)
      .filter(
        (m): m is Extract<ServerMessage, { type: 'game_event' }> =>
          m.type === 'game_event' &&
          m.event.kind === 'flash_blind' &&
          m.event.victimId === turnedEnemy.id,
      );
    const turnedIntensity =
      turnedBlindMsgs.length > 0 && turnedBlindMsgs[0].event.kind === 'flash_blind'
        ? turnedBlindMsgs[0].event.intensity
        : 0;
    expect(turnedIntensity).toBeLessThan(facingBlind.intensity * 0.4);

    // HE blast damages facing enemy
    const heHit = await thrower.waitForEvent(
      'hit',
      (ev) => ev.weaponId === 'he' && ev.victimId === facingEnemy.id,
      3000,
      startIdx,
    );
    expect(heHit.damage).toBeGreaterThan(0);
    expect(heHit.remainingHp).toBeLessThan(100);
  });

  it('enforces weapon presets (awp_only & knife_only) in TDM/FFA', async () => {
    const server = await startServer();
    const c1 = await connectClient(server.port);

    // 1. awp_only preset: spawns with AWP, no grenades, cannot switch to slot 2 or 4
    c1.send({
      type: 'create_room',
      name: 'AWP India',
      mapId: 'mini_awp_arena',
      mode: 'tdm',
      weaponPreset: 'awp_only',
      maxPlayers: 8,
      scoreLimit: 10,
      timeLimitSec: 300,
      playerName: 'AWPer',
    });
    const joined = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    expect(joined.room.weaponPreset).toBe('awp_only');

    const awpSnap = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && m.players.some((p) => p.id === c1.id),
    );
    const p1 = awpSnap.players.find((p) => p.id === c1.id)!;
    expect(p1.weaponId).toBe('awp');
    expect(p1.hasPrimary).toBe(true);
    expect(p1.hasHe).toBe(false);
    expect(p1.hasFlash).toBe(false);
    expect(p1.hasSmoke).toBe(false);

    // Attempt switch to disallowed slot 2 -> stays on slot 1 (AWP); switch to slot 3 (knife) allowed
    const swIdx = c1.messages.length;
    c1.send({ type: 'input', packet: makeInput({ seq: 1, switchSlot: 2 }) });
    c1.send({ type: 'input', packet: makeInput({ seq: 2, switchSlot: 3 }) });
    const afterKnife = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' &&
        (m.players.find((p) => p.id === c1.id)?.lastProcessedInputSeq ?? 0) >= 2,
      2000,
      swIdx,
    );
    expect(afterKnife.players.find((p) => p.id === c1.id)?.weaponId).toBe('knife');

    // 2. Host updates preset to knife_only -> resets match with knife only
    const knifeIdx = c1.messages.length;
    c1.send({ type: 'update_room_settings', weaponPreset: 'knife_only' });
    const knifeSnap = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' &&
        m.match.weaponPreset === 'knife_only' &&
        m.players.find((p) => p.id === c1.id)?.weaponId === 'knife',
      3000,
      knifeIdx,
    );
    expect(knifeSnap.players.find((p) => p.id === c1.id)?.activeSlot).toBe(3);

    // Switching to slot 1 is blocked in knife_only
    const blockedIdx = c1.messages.length;
    c1.send({ type: 'input', packet: makeInput({ seq: 3, switchSlot: 1 }) });
    const stillKnife = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' &&
        (m.players.find((p) => p.id === c1.id)?.lastProcessedInputSeq ?? 0) >= 3,
      2000,
      blockedIdx,
    );
    expect(stillKnife.players.find((p) => p.id === c1.id)?.weaponId).toBe('knife');
  });

  it('runs complete Defuse mode lifecycle: solo guard, buy menu, C4 drop/pickup/plant/defuse, economy, and C4 explosion', async () => {
    const server = await startServer({
      roomManagerOptions: {
        roomDefaults: {
          defuseBuyTimeSec: 15,
          defuseRoundTimeSec: 60,
          defuseRoundEndSec: 0.35,
          bombPlantTimeSec: 0.25,
          bombDefuseTimeSec: 0.25,
          bombFuseTimeSec: 0.7,
        },
      },
    });
    const ct = await connectClient(server.port);
    const t1 = await connectClient(server.port);
    const t2 = await connectClient(server.port);

    // 1. Solo CT joins defuse room -> single-player guard prevents instant round_end!
    ct.send({
      type: 'create_room',
      name: 'Dust2 Defuse',
      mapId: 'mini_dust2',
      mode: 'defuse',
      maxPlayers: 8,
      scoreLimit: 3,
      timeLimitSec: 600,
      playerName: 'CT_Defuser',
    });
    const joined = await ct.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    const roomId = joined.room.id;
    const room = server.roomManager.getRoom(roomId)!;

    await sleep(120);
    expect(room.getMatchState().roundNumber).toBe(1);
    expect(room.getMatchState().roundPhase).toBe('buy');

    // 2. Buy menu inside CT buy zone: starts with $800, 0 armor -> buy Kevlar ($650) -> $150 left
    const ctSnap0 = room.getPlayerSnapshot(ct.id)!;
    expect(ctSnap0.money).toBe(START_MONEY);
    expect(ctSnap0.armor).toBe(0);
    expect(ctSnap0.hasPrimary).toBe(false);
    expect(ctSnap0.weaponId).toBe('usp'); // No free primary on round 1!

    ct.send({ type: 'buy_item', item: 'kevlar' });
    await ct.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && (m.players.find((p) => p.id === ct.id)?.armor ?? 0) === 100,
    );
    expect(room.getPlayerSnapshot(ct.id)?.money).toBe(START_MONEY - KEVLAR_PRICE);

    // Trying to buy AWP ($4750) fails with INSUFFICIENT_FUNDS
    const brokeIdx = ct.messages.length;
    ct.send({ type: 'buy_item', item: 'awp' });
    const brokeErr = await ct.waitFor(
      (m): m is Extract<ServerMessage, { type: 'error' }> => m.type === 'error',
      2000,
      brokeIdx,
    );
    expect(brokeErr.code).toBe('INSUFFICIENT_FUNDS');

    // 3. T1 and T2 join -> T1 gets C4
    t1.send({ type: 'join_room', roomId, playerName: 'T_Carrier', team: 't' });
    await t1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    t2.send({ type: 'join_room', roomId, playerName: 'T_Planter', team: 't' });
    await t2.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    expect(room.getPlayerSnapshot(t1.id)?.hasC4).toBe(true);

    // 4. Test C4 drop on death + T2 pickup within 1.6m
    const siteA = MAP_MINI_DUST2.bombSites!.find((s) => s.id === 'A')!;
    const dropPos = { x: siteA.center.x, y: siteA.center.y, z: siteA.center.z };
    const ctAimT1 = aimAt(
      { x: dropPos.x - 2.0, y: dropPos.y, z: dropPos.z },
      { x: dropPos.x, y: dropPos.y + 1.59, z: dropPos.z },
    );
    room.setPlayerPose(ct.id, dropPos.x - 2.0, dropPos.y, dropPos.z, ctAimT1.yaw, ctAimT1.pitch, {
      clearSpawnProtection: true,
    });
    room.setPlayerPose(t1.id, dropPos.x, dropPos.y, dropPos.z, Math.PI / 2, 0, {
      clearSpawnProtection: true,
    });
    // Place T2 3m away first so T1 drops C4 before T2 walks up
    room.setPlayerPose(t2.id, dropPos.x + 3.2, dropPos.y, dropPos.z, Math.PI / 2, 0, {
      clearSpawnProtection: true,
    });

    const dropIdx = t2.messages.length;
    // CT headshots unarmored T1 with USP (101 dmg -> 1-tap!) -> bomb_dropped!
    ct.send({
      type: 'input',
      packet: makeInput({ seq: 1, yaw: ctAimT1.yaw, pitch: ctAimT1.pitch, fire: true }),
    });
    const droppedEv = await t2.waitForEvent('bomb_dropped', undefined, 3000, dropIdx);
    expect(droppedEv.dropperId).toBe(t1.id);

    // Move T2 within 1.6m of dropped bomb -> automatic bomb_picked_up!
    room.setPlayerPose(t2.id, dropPos.x + 0.5, dropPos.y, dropPos.z, 0, 0);
    const pickedEv = await t2.waitForEvent('bomb_picked_up', undefined, 3000, dropIdx);
    expect(pickedEv.carrierId).toBe(t2.id);
    expect(room.getPlayerSnapshot(t2.id)?.hasC4).toBe(true);

    // 5. T2 plants C4 inside Site A holding `use: true` -> bomb_planted + $300 reward
    const t2MoneyBeforePlant = room.getPlayerSnapshot(t2.id)!.money;
    const plantIdx = t2.messages.length;
    t2.send({ type: 'input', packet: makeInput({ seq: 1, use: true }) });
    const plantedEv = await ct.waitForEvent('bomb_planted', undefined, 3000, plantIdx);
    expect(plantedEv.site).toBe('A');
    expect(plantedEv.planterId).toBe(t2.id);
    expect(room.getPlayerSnapshot(t2.id)?.money).toBe(t2MoneyBeforePlant + BOMB_PLANT_REWARD);

    // Release T2 use; CT steps within 2.2m and holds `use: true` -> bomb_defused -> CT wins round 1!
    t2.send({ type: 'input', packet: makeInput({ seq: 2, use: false }) });
    room.setPlayerPose(ct.id, plantedEv.point.x - 1.0, plantedEv.point.y, plantedEv.point.z, 0, 0);
    const ctMoneyBeforeDefuse = room.getPlayerSnapshot(ct.id)!.money;
    const defuseIdx = ct.messages.length;
    ct.send({ type: 'input', packet: makeInput({ seq: 2, use: true }) });

    const defusedEv = await ct.waitForEvent('bomb_defused', undefined, 3000, defuseIdx);
    expect(defusedEv.defuserId).toBe(ct.id);
    expect(defusedEv.site).toBe('A');

    const roundEnd1 = await ct.waitForEvent('round_end', undefined, 3000, defuseIdx);
    expect(roundEnd1.winner).toBe('ct');
    expect(roundEnd1.reason).toBe('bomb_defused');
    expect(roundEnd1.scores).toEqual({ ct: 1, t: 0 });
    expect(room.getPlayerSnapshot(ct.id)?.money).toBe(
      ctMoneyBeforeDefuse + BOMB_DEFUSE_REWARD + ROUND_WIN_REWARD,
    );
    expect(room.getPlayerSnapshot(t2.id)?.money).toBe(
      t2MoneyBeforePlant + BOMB_PLANT_REWARD + ROUND_LOSS_BASE_REWARD,
    );

    // 6. Round 2 starts automatically after defuseRoundEndSec: surviving CT keeps armor, can upgrade helmet for $350!
    ct.send({ type: 'input', packet: makeInput({ seq: 3, use: false }) });
    const roundStart2 = await ct.waitForEvent(
      'round_start',
      (ev) => ev.roundNumber === 2,
      3000,
      defuseIdx,
    );
    expect(roundStart2.roundNumber).toBe(2);
    expect(room.getPlayerSnapshot(ct.id)?.armor).toBe(100);
    expect(room.getPlayerSnapshot(ct.id)?.hasHelmet).toBe(false);

    const ctMoneyR2 = room.getPlayerSnapshot(ct.id)!.money;
    ct.send({ type: 'buy_item', item: 'kevlar_helmet' });
    await ct.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && (m.players.find((p) => p.id === ct.id)?.hasHelmet ?? false),
    );
    expect(room.getPlayerSnapshot(ct.id)?.money).toBe(ctMoneyR2 - HELMET_UPGRADE_PRICE);
    expect(room.getPlayerSnapshot(ct.id)?.hasPrimary).toBe(false);

    // Buy primary weapon (mp5) in Round 2 -> hasPrimary becomes true in snapshot!
    ct.send({ type: 'buy_item', item: 'mp5' });
    await ct.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && (m.players.find((p) => p.id === ct.id)?.hasPrimary ?? false),
    );
    expect(room.getPlayerSnapshot(ct.id)?.weaponId).toBe('mp5');
    expect(room.getPlayerSnapshot(ct.id)?.hasPrimary).toBe(true);

    // 7. Round 2: Plant C4 and let fuse (0.7s) expire -> bomb_exploded -> T wins round 2!
    const carrier = room.getPlayerSnapshot(t1.id)?.hasC4 ? t1 : t2;
    room.setPlayerPose(carrier.id, siteA.center.x, siteA.center.y, siteA.center.z, 0, 0);
    const r2Idx = ct.messages.length;
    carrier.send({ type: 'input', packet: makeInput({ seq: 10, use: true }) });
    await ct.waitForEvent('bomb_planted', undefined, 3000, r2Idx);
    carrier.send({ type: 'input', packet: makeInput({ seq: 11, use: false }) });

    const explodedEv = await ct.waitForEvent('bomb_exploded', undefined, 3000, r2Idx);
    expect(explodedEv.site).toBe('A');
    const roundEnd2 = await ct.waitForEvent(
      'round_end',
      (ev) => ev.roundNumber === 2,
      3000,
      r2Idx,
    );
    expect(roundEnd2.winner).toBe('t');
    expect(roundEnd2.reason).toBe('bomb_exploded');
    expect(roundEnd2.scores).toEqual({ ct: 1, t: 1 });
  });

  it('progresses GunGame levels on kills and ends match on final knife kill', async () => {
    const server = await startServer({
      roomManagerOptions: {
        roomDefaults: {
          respawnDelaySec: 0.12,
          gunGameLadder: ['ak47', 'deagle', 'knife'],
        },
      },
    });
    const p1 = await connectClient(server.port);
    const p2 = await connectClient(server.port);

    p1.send({
      type: 'create_room',
      name: 'Arms Race',
      mapId: 'mini_warehouse',
      mode: 'gungame',
      maxPlayers: 6,
      scoreLimit: 3,
      timeLimitSec: 300,
      playerName: 'GunMaster',
    });
    const joined = await p1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    const roomId = joined.room.id;
    const room = server.roomManager.getRoom(roomId)!;

    p2.send({ type: 'join_room', roomId, playerName: 'Challenger' });
    await p2.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );

    expect(room.getPlayerSnapshot(p1.id)?.gunGameLevel).toBe(1);
    expect(room.getPlayerSnapshot(p1.id)?.weaponId).toBe('ak47');

    // Kill 1 (AK-47 headshot) -> levels up to Lv 2 (deagle)
    const headAim = aimAt({ x: -1, y: 0, z: -14.8 }, { x: 0.6, y: 1.59, z: -14.8 });
    room.setPlayerPose(p1.id, -1, 0, -14.8, headAim.yaw, headAim.pitch, {
      clearSpawnProtection: true,
    });
    room.setPlayerPose(p2.id, 0.6, 0, -14.8, Math.PI / 2, 0, { clearSpawnProtection: true });

    const lv1Idx = p1.messages.length;
    p1.send({
      type: 'input',
      packet: makeInput({ seq: 1, yaw: headAim.yaw, pitch: headAim.pitch, fire: true }),
    });
    const lvlUp1 = await p1.waitForEvent(
      'gun_game_level_up',
      (ev) => ev.playerId === p1.id && ev.level === 2,
      3000,
      lv1Idx,
    );
    expect(lvlUp1.weaponId).toBe('deagle');
    expect(lvlUp1.maxLevel).toBe(3);
    expect(room.getPlayerSnapshot(p1.id)?.weaponId).toBe('deagle');

    // Wait for p2 respawn, release fire, Kill 2 (Deagle headshot) -> levels up to Lv 3 (knife)
    await p2.waitForEvent('respawn', (ev) => ev.playerId === p2.id, 3000, lv1Idx);
    p1.send({
      type: 'input',
      packet: makeInput({ seq: 2, yaw: headAim.yaw, pitch: headAim.pitch, fire: false }),
    });
    room.setPlayerPose(p1.id, -1, 0, -14.8, headAim.yaw, headAim.pitch, {
      clearSpawnProtection: true,
    });
    room.setPlayerPose(p2.id, 0.6, 0, -14.8, Math.PI / 2, 0, { clearSpawnProtection: true });

    const lv2Idx = p1.messages.length;
    p1.send({
      type: 'input',
      packet: makeInput({ seq: 3, yaw: headAim.yaw, pitch: headAim.pitch, fire: true }),
    });
    const lvlUp2 = await p1.waitForEvent(
      'gun_game_level_up',
      (ev) => ev.playerId === p1.id && ev.level === 3,
      3000,
      lv2Idx,
    );
    expect(lvlUp2.weaponId).toBe('knife');
    expect(room.getPlayerSnapshot(p1.id)?.weaponId).toBe('knife');

    // Wait for p2 respawn -> Kill 3 (Knife melee kill) -> instant match_end!
    await p2.waitForEvent('respawn', (ev) => ev.playerId === p2.id, 3000, lv2Idx);
    room.setPlayerPose(p1.id, -1, 0, -14.8, headAim.yaw, headAim.pitch, {
      clearSpawnProtection: true,
    });
    room.setPlayerPose(p2.id, 0.5, 0, -14.8, Math.PI / 2, 0, {
      clearSpawnProtection: true,
      armor: 0,
      hp: 50,
    });

    const lv3Idx = p1.messages.length;
    p1.send({
      type: 'input',
      packet: makeInput({ seq: 4, yaw: headAim.yaw, pitch: headAim.pitch, fire: true }),
    });
    const matchEnd = await p1.waitForEvent('match_end', undefined, 3000, lv3Idx);
    expect(matchEnd.winner).toBe('ffa');
    expect(matchEnd.winnerPlayerId).toBe(p1.id);
    expect(matchEnd.winnerPlayerName).toBe('GunMaster');

    // Match win recorded in /api/stats!
    const stats = (await (
      await fetch(`http://127.0.0.1:${server.port}/api/stats`)
    ).json()) as StatsResponse;
    expect(stats.players.find((p) => p.name === 'GunMaster')?.wins).toBe(1);
    expect(stats.players.find((p) => p.name === 'GunMaster')?.matches).toBe(1);
  });

  it('supports host kick_player, mid-match map/mode switching, and team-scoped tactical radio with callout', async () => {
    const server = await startServer();
    const host = await connectClient(server.port);
    const ally = await connectClient(server.port);
    const enemy = await connectClient(server.port);

    host.send({
      type: 'create_room',
      name: 'Host Control Room',
      mapId: 'mini_inferno',
      mode: 'tdm',
      maxPlayers: 6,
      scoreLimit: 20,
      timeLimitSec: 300,
      playerName: 'Commander',
    });
    const joined = await host.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    const roomId = joined.room.id;
    const room = server.roomManager.getRoom(roomId)!;

    enemy.send({ type: 'join_room', roomId, playerName: 'EnemyT', team: 't' });
    await enemy.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    ally.send({ type: 'join_room', roomId, playerName: 'AllyCT', team: 'ct' });
    await ally.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );

    // 1. Tactical radio: host stands in Inferno Banana (-16, 0, 4) -> ally gets callout '香蕉道', enemy does NOT!
    room.setPlayerPose(host.id, -16, 0, 4, 0, 0);
    const radioIdxAlly = ally.messages.length;
    const radioIdxEnemy = enemy.messages.length;
    host.send({ type: 'radio', code: 'rush_b' });

    const radioEv = await ally.waitForEvent(
      'radio',
      (ev) => ev.senderId === host.id && ev.code === 'rush_b',
      2000,
      radioIdxAlly,
    );
    expect(radioEv.callout).toBe('香蕉道');
    expect(radioEv.x).toBeCloseTo(-16, 1);

    await sleep(60);
    const enemyRadios = enemy.messages
      .slice(radioIdxEnemy)
      .filter((m) => m.type === 'game_event' && m.event.kind === 'radio');
    expect(enemyRadios).toHaveLength(0);

    // 2. Non-host kick fails with NOT_HOST
    const nonHostKickIdx = enemy.messages.length;
    enemy.send({ type: 'kick_player', targetId: ally.id });
    const kickErr = await enemy.waitFor(
      (m): m is Extract<ServerMessage, { type: 'error' }> => m.type === 'error',
      2000,
      nonHostKickIdx,
    );
    expect(kickErr.code).toBe('NOT_HOST');

    // 3. Host kicks enemy -> enemy gets KICKED error + room_left + room_list
    const enemyIdx = enemy.messages.length;
    host.send({ type: 'kick_player', targetId: enemy.id });
    const kickedErr = await enemy.waitFor(
      (m): m is Extract<ServerMessage, { type: 'error' }> =>
        m.type === 'error' && m.code === 'KICKED',
      2000,
      enemyIdx,
    );
    expect(kickedErr.code).toBe('KICKED');
    await enemy.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_left' }> => m.type === 'room_left',
      2000,
      enemyIdx,
    );
    expect(room.hasPlayer(enemy.id)).toBe(false);

    // 4. Host switches map mid-match to mini_awp_arena + mode ffa -> broadcasts match_start & updated room
    const switchIdx = ally.messages.length;
    host.send({
      type: 'update_room_settings',
      mapId: 'mini_awp_arena',
      mode: 'ffa',
      scoreLimit: 12,
    });
    const restartEv = await ally.waitForEvent(
      'match_start',
      (ev) => ev.mapId === 'mini_awp_arena' && ev.mode === 'ffa',
      3000,
      switchIdx,
    );
    expect(restartEv.mapId).toBe('mini_awp_arena');
    expect(room.getDetail().players.every((p) => p.team === 'ffa')).toBe(true);
  });

  it('supports spawn protection cancellation, knife melee, reload cancel on slot switch, AWP unscope, and match_end auto-reset', async () => {
    const server = await startServer({
      roomManagerOptions: {
        roomDefaults: {
          respawnDelaySec: 0.25,
          matchEndDelaySec: 0.35,
          spawnProtectionSec: 1.5,
        },
      },
    });
    const p1 = await connectClient(server.port);
    const p2 = await connectClient(server.port);

    p1.send({
      type: 'create_room',
      name: 'Mechanics & Finale',
      mapId: 'mini_warehouse',
      mode: 'tdm',
      maxPlayers: 4,
      scoreLimit: 1,
      timeLimitSec: 300,
      playerName: 'ProAWP',
    });
    const joined = await p1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    const roomId = joined.room.id;
    const room = server.roomManager.getRoom(roomId)!;

    p2.send({ type: 'join_room', roomId, playerName: 'RivalT' });
    await p2.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );

    // Switch p1 to AWP
    p1.send({ type: 'select_loadout', loadout: { primary: 'awp', secondary: 'usp' } });
    await p1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && m.players.find((p) => p.id === p1.id)?.weaponId === 'awp',
    );

    // Test reload cancel on slot switch on p2 (fire 1 shot -> start reload -> switch to slot 2 cancels reload)
    p2.send({ type: 'input', packet: makeInput({ seq: 1, fire: true }) });
    await p2.waitForEvent('shot', (ev) => ev.shooterId === p2.id, 2000);
    p2.send({ type: 'input', packet: makeInput({ seq: 2, reload: true }) });
    await p2.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && (m.players.find((p) => p.id === p2.id)?.reloading ?? false),
      2000,
    );
    p2.send({ type: 'input', packet: makeInput({ seq: 3, switchSlot: 2 }) });
    await p2.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' &&
        m.players.find((p) => p.id === p2.id)?.activeSlot === 2 &&
        !(m.players.find((p) => p.id === p2.id)?.reloading ?? true),
      2000,
    );

    // Note: firing above also cancelled p2's spawn protection!
    // Scope AWP on p1 and fire 1-shot kill -> unscopes immediately, triggers match_end, then auto-resets!
    const aim = aimAt({ x: -3, y: 0, z: -14.8 }, { x: 3, y: 1.0, z: -14.8 });
    room.setPlayerPose(p1.id, -3, 0, -14.8, aim.yaw, aim.pitch, { clearSpawnProtection: true });
    room.setPlayerPose(p2.id, 3, 0, -14.8, Math.PI / 2, 0);

    p1.send({
      type: 'input',
      packet: makeInput({ seq: 1, yaw: aim.yaw, pitch: aim.pitch, scope: true }),
    });
    await p1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && (m.players.find((p) => p.id === p1.id)?.scoped ?? false),
    );

    const fireIdx = p1.messages.length;
    p1.send({
      type: 'input',
      packet: makeInput({ seq: 2, yaw: aim.yaw, pitch: aim.pitch, scope: true, fire: true }),
    });

    const matchEnd = await p1.waitForEvent('match_end', undefined, 3000, fireIdx);
    expect(matchEnd.winner).toBe('ct');
    expect(room.getPlayerSnapshot(p1.id)?.scoped).toBe(false);

    // Auto-reset back to fresh match after matchEndDelaySec (0.35s)
    await p1.waitForEvent('match_start', undefined, 3000, fireIdx);
    const fresh = await p1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'match_state' }> =>
        m.type === 'match_state' &&
        m.match.phase === 'playing' &&
        m.match.scores.ct === 0 &&
        m.match.scores.t === 0,
      3000,
      fireIdx,
    );
    expect(fresh.match.winner).toBeNull();
  });

  it('interrupts bomb plant/defuse on movement or firing, blocks dead buy-phase team-switch respawn, charges $650 for helmeted armor refill, and tags shotgun pelletIndex 0..7', async () => {
    const server = await startServer({
      roomManagerOptions: {
        roomDefaults: {
          defuseBuyTimeSec: 15,
          defuseRoundTimeSec: 60,
          defuseRoundEndSec: 0.4,
          bombPlantTimeSec: 0.35,
          bombDefuseTimeSec: 0.35,
          bombFuseTimeSec: 5,
        },
      },
    });
    const ct = await connectClient(server.port);
    const t1 = await connectClient(server.port);
    const t2 = await connectClient(server.port);

    ct.send({
      type: 'create_room',
      name: 'Defuse Guards',
      mapId: 'mini_dust2',
      mode: 'defuse',
      maxPlayers: 6,
      scoreLimit: 4,
      timeLimitSec: 600,
      playerName: 'CT_Guard',
    });
    const joined = await ct.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    const roomId = joined.room.id;
    const room = server.roomManager.getRoom(roomId)!;

    t1.send({ type: 'join_room', roomId, playerName: 'T_Planter', team: 't' });
    await t1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    t2.send({ type: 'join_room', roomId, playerName: 'T_Extra', team: 't' });
    await t2.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );

    // 1. Damaged armor with existing helmet buying `kevlar_helmet` charges only KEVLAR_PRICE ($650)
    const ctSpawnPos = room.getPlayerSnapshot(ct.id)!;
    room.setPlayerPose(ct.id, ctSpawnPos.x, ctSpawnPos.y, ctSpawnPos.z, ctSpawnPos.yaw, 0, {
      armor: 55,
      hasHelmet: true,
      money: 2000,
    });
    ct.send({ type: 'buy_item', item: 'kevlar_helmet' });
    await ct.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && (m.players.find((p) => p.id === ct.id)?.armor ?? 0) === 100,
    );
    expect(room.getPlayerSnapshot(ct.id)?.money).toBe(2000 - KEVLAR_PRICE);
    expect(room.getPlayerSnapshot(ct.id)?.hasHelmet).toBe(true);

    // 2. Buy Nova ($1050) -> single shot emits 8 shot events with pelletIndex 0..7 (exactly one 0)
    ct.send({ type: 'buy_item', item: 'nova' });
    await ct.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && m.players.find((p) => p.id === ct.id)?.weaponId === 'nova',
    );

    // Position CT & T2 in clear sightline during buy phase so CT kills T2 (testing BOTH Nova pelletIndex & buy-phase dead select_team!)
    const siteA = MAP_MINI_DUST2.bombSites!.find((s) => s.id === 'A')!;
    const novaAim = aimAt(
      { x: siteA.center.x - 2.0, y: siteA.center.y, z: siteA.center.z },
      { x: siteA.center.x, y: siteA.center.y + 1.0, z: siteA.center.z },
    );
    room.setPlayerPose(ct.id, siteA.center.x - 2.0, siteA.center.y, siteA.center.z, novaAim.yaw, novaAim.pitch);
    room.setPlayerPose(t2.id, siteA.center.x, siteA.center.y, siteA.center.z, Math.PI / 2, 0, {
      armor: 0,
      hp: 60,
    });

    const novaIdx = ct.messages.length;
    ct.send({
      type: 'input',
      packet: makeInput({ seq: 1, yaw: novaAim.yaw, pitch: novaAim.pitch, fire: true }),
    });
    await ct.waitForEvent('kill', (ev) => ev.victimId === t2.id, 3000, novaIdx);
    await sleep(40);
    const novaShotEvents = ct.messages
      .slice(novaIdx)
      .filter(
        (m): m is Extract<ServerMessage, { type: 'game_event' }> =>
          m.type === 'game_event' && m.event.kind === 'shot' && m.event.weaponId === 'nova',
      )
      .map((m) => (m.event.kind === 'shot' ? m.event.pelletIndex : -1));
    expect(novaShotEvents).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(novaShotEvents.filter((idx) => idx === 0)).toHaveLength(1);

    // 3. T2 died during buy phase -> calling select_team('ct') MUST NOT respawn T2 this round!
    expect(room.getMatchState().roundPhase).toBe('buy');
    expect(room.getPlayerSnapshot(t2.id)?.alive).toBe(false);
    const swTeamIdx = t2.messages.length;
    t2.send({ type: 'select_team', team: 'ct' });
    await t2.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_updated' }> =>
        m.type === 'room_updated' && m.room.players.find((p) => p.id === t2.id)?.team === 'ct',
      2000,
      swTeamIdx,
    );
    expect(room.getPlayerSnapshot(t2.id)?.alive).toBe(false);

    // 4. Planting interrupted by movement & firing, succeeds when stationary holding use
    room.setPlayerPose(t1.id, siteA.center.x, siteA.center.y, siteA.center.z, 0, 0);
    room.setPlayerPose(ct.id, siteA.center.x - 1.5, siteA.center.y, siteA.center.z, 0, 0);
    // Start planting for ~140ms so plantProgress > 0
    t1.send({ type: 'input', packet: makeInput({ seq: 1, use: true }) });
    await sleep(140);
    expect(room.getBombSnapshot()?.plantProgress ?? 0).toBeGreaterThan(0.1);

    // Move forward while still holding use -> immediately interrupts & resets plantProgress to 0!
    t1.send({ type: 'input', packet: makeInput({ seq: 2, dt: 0.05, forward: 1, use: true }) });
    await sleep(40);
    expect(room.getBombSnapshot()?.plantProgress).toBe(0);

    // Reset to stationary, plant partially, then fire weapon while holding use -> interrupts & resets to 0!
    room.setPlayerPose(t1.id, siteA.center.x, siteA.center.y, siteA.center.z, 0, 0);
    t1.send({ type: 'input', packet: makeInput({ seq: 3, use: true, fire: false }) });
    await sleep(140);
    expect(room.getBombSnapshot()?.plantProgress ?? 0).toBeGreaterThan(0.1);

    t1.send({ type: 'input', packet: makeInput({ seq: 4, use: true, fire: true }) });
    await sleep(40);
    expect(room.getBombSnapshot()?.plantProgress).toBe(0);

    // Stand still & hold use cleanly (without firing) -> plant completes!
    const plantIdx = t1.messages.length;
    t1.send({ type: 'input', packet: makeInput({ seq: 5, use: true, fire: false }) });
    await t1.waitForEvent('bomb_planted', undefined, 2500, plantIdx);
    t1.send({ type: 'input', packet: makeInput({ seq: 6, use: false }) });

    // 5. Defusing interrupted by firing/moving, succeeds when CT stays stationary holding use
    ct.send({ type: 'input', packet: makeInput({ seq: 2, use: true, fire: false }) });
    await sleep(140);
    expect(room.getBombSnapshot()?.defuseProgress ?? 0).toBeGreaterThan(0.1);

    // CT moves while holding use -> immediately cancels defuseProgress back to 0!
    ct.send({ type: 'input', packet: makeInput({ seq: 3, dt: 0.05, forward: 1, use: true }) });
    await sleep(40);
    expect(room.getBombSnapshot()?.defuseProgress).toBe(0);

    // Stand still within 2.2m holding use -> defuse completes cleanly!
    room.setPlayerPose(ct.id, siteA.center.x - 1.0, siteA.center.y, siteA.center.z, 0, 0);
    const defuseIdx = ct.messages.length;
    ct.send({ type: 'input', packet: makeInput({ seq: 4, use: true, fire: false }) });
    const defused = await ct.waitForEvent('bomb_defused', undefined, 2500, defuseIdx);
    expect(defused.defuserId).toBe(ct.id);
  });

  it('emits strictly monotonic deterministic simulation serverTime and coalesces multiple same-tick dirty state updates into one snapshot', async () => {
    const server = await startServer();
    const c1 = await connectClient(server.port);
    const c2 = await connectClient(server.port);

    c1.send({
      type: 'create_room',
      name: 'Clock & Coalesce',
      mapId: 'mini_dust2',
      mode: 'defuse',
      maxPlayers: 4,
      scoreLimit: 5,
      timeLimitSec: 300,
      playerName: 'ClockCT',
    });
    const joined = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    const roomId = joined.room.id;
    const room = server.roomManager.getRoom(roomId)!;

    c2.send({ type: 'join_room', roomId, playerName: 'ClockT', team: 't' });
    await c2.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    // Ensure c1 has received the join snapshot before starting the synchronous burst
    await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && m.players.length === 2,
    );

    // Give c1 enough money and trigger multiple state updates synchronously in one burst
    const p1Pos = room.getPlayerSnapshot(c1.id)!;
    const burstStartIdx = c1.messages.length;
    room.setPlayerPose(c1.id, p1Pos.x, p1Pos.y, p1Pos.z, p1Pos.yaw, 0, { money: 8000 });
    room.handleBuyItem(c1.id, 'kevlar_helmet');
    room.handleBuyItem(c1.id, 'he');
    room.handleBuyItem(c1.id, 'flash');
    room.handleBuyItem(c1.id, 'smoke');
    room.handleBuyItem(c1.id, 'm4a1');

    // Wait for at least 6 snapshots (~250-300ms) so both coalesced tick and steady 20Hz cadence are observed
    await sleep(320);

    const snaps = c1.messages
      .slice(burstStartIdx)
      .filter((m): m is Extract<ServerMessage, { type: 'snapshot' }> => m.type === 'snapshot');
    expect(snaps.length).toBeGreaterThanOrEqual(5);

    // 1. Coalescing: no duplicate snapshots share the same tick number, and the very first post-burst snapshot already carries ALL 5 buys!
    const seenTicks = new Set<number>();
    for (let i = 0; i < snaps.length; i++) {
      expect(seenTicks.has(snaps[i].tick)).toBe(false);
      seenTicks.add(snaps[i].tick);
      if (i > 0) {
        expect(snaps[i].serverTime).toBeGreaterThan(snaps[i - 1].serverTime);
        expect(snaps[i].tick).toBeGreaterThan(snaps[i - 1].tick);
        // Deterministic sim clock: delta(serverTime) matches delta(tick) * (1000 / 60) within 1ms rounding
        const expectedDeltaMs = ((snaps[i].tick - snaps[i - 1].tick) * 1000) / 60;
        const actualDeltaMs = snaps[i].serverTime - snaps[i - 1].serverTime;
        expect(Math.abs(actualDeltaMs - expectedDeltaMs)).toBeLessThanOrEqual(1.5);
      }
    }

    const firstCoalescedPlayer = snaps[0].players.find((p) => p.id === c1.id)!;
    expect(firstCoalescedPlayer.armor).toBe(100);
    expect(firstCoalescedPlayer.hasHelmet).toBe(true);
    expect(firstCoalescedPlayer.hasHe).toBe(true);
    expect(firstCoalescedPlayer.hasFlash).toBe(true);
    expect(firstCoalescedPlayer.hasSmoke).toBe(true);
    expect(firstCoalescedPlayer.weaponId).toBe('m4a1');

    // 2. Both clients received matching broadcasts via sendRaw single serialization
    const c2Snaps = c2.messages.filter(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && m.tick === snaps[0].tick,
    );
    expect(c2Snaps).toHaveLength(1);
    expect(c2Snaps[0].serverTime).toBe(snaps[0].serverTime);
  });

  it('serves /api/health with valid status fields and live room/player counts', async () => {
    const server = await startServer();

    const healthRes = await fetch(`http://127.0.0.1:${server.port}/api/health`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('content-type')).toContain('application/json');
    expect(healthRes.headers.get('cache-control')).toBe('no-store');
    expect(healthRes.headers.get('access-control-allow-origin')).toBe('*');

    const health = (await healthRes.json()) as HealthResponse;
    expect(health.ok).toBe(true);
    expect(health.status).toBe('ok');
    expect(typeof health.uptimeSec).toBe('number');
    expect(health.uptimeSec).toBeGreaterThanOrEqual(0);
    expect(health.roomCount).toBe(3);
    expect(health.playerCount).toBe(0);
    expect(typeof health.timestamp).toBe('number');
    expect(health.timestamp).toBeGreaterThan(0);

    // Connected client increments playerCount on /api/health
    const c1 = await connectClient(server.port);
    const healthWithClient = (await (
      await fetch(`http://127.0.0.1:${server.port}/api/health`)
    ).json()) as HealthResponse;
    expect(healthWithClient.playerCount).toBe(1);
    await c1.close();

    // HEAD is supported and POST is rejected with 405
    const headRes = await fetch(`http://127.0.0.1:${server.port}/api/health`, { method: 'HEAD' });
    expect(headRes.status).toBe(200);
    expect(await headRes.text()).toBe('');

    const postRes = await fetch(`http://127.0.0.1:${server.port}/api/health`, { method: 'POST' });
    expect(postRes.status).toBe(405);
  });

  it('prioritizes and deduplicates PUBLIC_URL and reverse-proxy X-Forwarded-* URLs in /api/info while preserving LAN priority', async () => {
    // 1. Configured publicUrl is trimmed, trailing slash stripped, and placed first
    const publicServer = await startServer({ publicUrl: '  https://cs.example.com///  ' });
    expect(publicServer.publicUrl).toBe('https://cs.example.com');

    const baseInfo = (await (
      await fetch(`http://127.0.0.1:${publicServer.port}/api/info`)
    ).json()) as ServerInfoResponse;
    expect(baseInfo.urls[0]).toBe('https://cs.example.com');
    expect(new Set(baseInfo.urls).size).toBe(baseInfo.urls.length);

    // Matching X-Forwarded-* headers deduplicate cleanly with configured publicUrl
    const sameForwardedInfo = (await (
      await fetch(`http://127.0.0.1:${publicServer.port}/api/info`, {
        headers: {
          'X-Forwarded-Proto': 'https',
          'X-Forwarded-Host': 'cs.example.com:443',
        },
      })
    ).json()) as ServerInfoResponse;
    expect(sameForwardedInfo.urls[0]).toBe('https://cs.example.com');
    expect(sameForwardedInfo.urls.filter((u) => u === 'https://cs.example.com')).toHaveLength(1);

    // Distinct public X-Forwarded-* host takes top spot while retaining PUBLIC_URL & LAN URLs deduplicated
    const proxyInfo = (await (
      await fetch(`http://127.0.0.1:${publicServer.port}/api/info`, {
        headers: {
          'X-Forwarded-Proto': 'https, http',
          'X-Forwarded-Host': 'play.example.com, 127.0.0.1:3000',
        },
      })
    ).json()) as ServerInfoResponse;
    expect(proxyInfo.urls[0]).toBe('https://play.example.com');
    expect(proxyInfo.urls[1]).toBe('https://cs.example.com');
    expect(new Set(proxyInfo.urls).size).toBe(proxyInfo.urls.length);

    // 2. Invalid publicUrl is safely ignored and plain 127.0.0.1 preserves LAN IPv4 priority
    const lanServer = await startServer({ publicUrl: 'ftp://invalid.example.com' });
    expect(lanServer.publicUrl).toBeNull();

    const plainLocalInfo = (await (
      await fetch(`http://127.0.0.1:${lanServer.port}/api/info`)
    ).json()) as ServerInfoResponse;
    const expectedLanUrls =
      plainLocalInfo.addresses.length > 0
        ? plainLocalInfo.addresses.map((ip) => `http://${ip}:${lanServer.port}`)
        : [`http://127.0.0.1:${lanServer.port}`];
    expect(plainLocalInfo.urls).toEqual(expectedLanUrls);

    // Private/local X-Forwarded-Host over HTTP does NOT override LAN ordering
    for (const privateHost of [
      'localhost:3000',
      '127.0.0.1:3000',
      '10.0.0.8:3000',
      '192.168.1.88:3000',
      '172.20.0.4:3000',
      '[::1]:3000',
      'mini-cs:3000',
    ]) {
      const privateInfo = (await (
        await fetch(`http://127.0.0.1:${lanServer.port}/api/info`, {
          headers: {
            'X-Forwarded-Proto': 'http',
            'X-Forwarded-Host': privateHost,
          },
        })
      ).json()) as ServerInfoResponse;
      expect(privateInfo.urls).toEqual(expectedLanUrls);
    }

    // Reverse proxy HTTPS without PUBLIC_URL puts https://play.example.com first
    const httpsProxyInfo = (await (
      await fetch(`http://127.0.0.1:${lanServer.port}/api/info`, {
        headers: {
          'X-Forwarded-Proto': 'https',
          'X-Forwarded-Host': 'play.example.com',
        },
      })
    ).json()) as ServerInfoResponse;
    expect(httpsProxyInfo.urls[0]).toBe('https://play.example.com');
    expect(httpsProxyInfo.urls.slice(1)).toEqual(
      plainLocalInfo.addresses.map((ip) => `http://${ip}:${lanServer.port}`),
    );

    // Direct public IPv4 (e.g. Oracle Cloud bare VPS IP) over HTTP is placed first
    const barePublicIpInfo = (await (
      await fetch(`http://127.0.0.1:${lanServer.port}/api/info`, {
        headers: {
          'X-Forwarded-Host': '203.0.113.42:3000',
        },
      })
    ).json()) as ServerInfoResponse;
    expect(barePublicIpInfo.urls[0]).toBe('http://203.0.113.42:3000');

    // 3. Environment variable PUBLIC_URL is picked up when options.publicUrl is omitted
    const prevPublicUrl = process.env.PUBLIC_URL;
    process.env.PUBLIC_URL = 'https://env.example.com/';
    try {
      const envServer = await createGameServer(0, { silent: true, statsPath: ':memory:' });
      servers.push(envServer);
      expect(envServer.publicUrl).toBe('https://env.example.com');
      const envInfo = (await (
        await fetch(`http://127.0.0.1:${envServer.port}/api/info`)
      ).json()) as ServerInfoResponse;
      expect(envInfo.urls[0]).toBe('https://env.example.com');
    } finally {
      if (prevPublicUrl === undefined) {
        delete process.env.PUBLIC_URL;
      } else {
        process.env.PUBLIC_URL = prevPublicUrl;
      }
    }
  });

  it('reads STATS_PATH from environment and flushes stats atomically on close', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-cs-env-stats-'));
    tempDirs.push(tmpDir);
    const statsFile = path.join(tmpDir, 'nested', 'stats.json');

    const prevStatsPath = process.env.STATS_PATH;
    process.env.STATS_PATH = statsFile;
    let envServer: GameServerInstance | null = null;
    try {
      envServer = await createGameServer(0, { silent: true, publicUrl: '' });
      expect(envServer.statsStore.filePath).toBe(path.resolve(statsFile));

      envServer.statsStore.recordKill('OracleAce', 'TargetBot', true);
      await envServer.close();
      envServer = null;

      expect(fs.existsSync(statsFile)).toBe(true);
      const saved = JSON.parse(fs.readFileSync(statsFile, 'utf8')) as {
        players: Array<{ name: string; kills: number; headshots: number }>;
      };
      expect(saved.players.find((p) => p.name === 'OracleAce')).toMatchObject({
        name: 'OracleAce',
        kills: 1,
        headshots: 1,
      });
    } finally {
      if (envServer) {
        await envServer.close();
      }
      if (prevStatsPath === undefined) {
        delete process.env.STATS_PATH;
      } else {
        process.env.STATS_PATH = prevStatsPath;
      }
    }
  });
});
