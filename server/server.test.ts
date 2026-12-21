import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { getEyePosition } from '../shared/physics';
import type {
  ClientMessage,
  GameEvent,
  InputPacket,
  ServerInfoResponse,
  ServerMessage,
} from '../shared/protocol';
import { WEAPONS } from '../shared/weapons';
import { createGameServer } from './index';
import type { CreateGameServerOptions, GameServerInstance } from './index';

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

describe('Mini-CS LAN Server Integration', () => {
  const servers: GameServerInstance[] = [];
  const clients: TestClient[] = [];
  const tempDirs: string[] = [];

  async function startServer(options?: CreateGameServerOptions): Promise<GameServerInstance> {
    const server = await createGameServer(0, { silent: true, ...options });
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

  it('serves /api/info with valid ServerInfoResponse and handles static files / 503 fallback', async () => {
    const missingDist = path.join(os.tmpdir(), `mini-cs-missing-${Date.now()}`);
    const server = await startServer({ distDir: missingDist });

    // 1. /api/info returns valid ServerInfoResponse
    const infoRes = await fetch(`http://127.0.0.1:${server.port}/api/info`);
    expect(infoRes.status).toBe(200);
    const info = (await infoRes.json()) as ServerInfoResponse;
    expect(info.port).toBe(server.port);
    expect(Array.isArray(info.addresses)).toBe(true);
    expect(info.urls.length).toBeGreaterThanOrEqual(1);
    expect(info.urls.every((u) => u.endsWith(`:${server.port}`))).toBe(true);
    expect(info.roomCount).toBe(2);
    expect(info.playerCount).toBe(0);

    // Connecting a client increments playerCount
    const c1 = await connectClient(server.port);
    const infoWithClient = (await (
      await fetch(`http://127.0.0.1:${server.port}/api/info`)
    ).json()) as ServerInfoResponse;
    expect(infoWithClient.playerCount).toBe(1);
    await c1.close();

    // 2. Missing dist/ responds 503 with helpful npm run build hint
    const missingRes = await fetch(`http://127.0.0.1:${server.port}/`);
    expect(missingRes.status).toBe(503);
    const missingText = await missingRes.text();
    expect(missingText).toContain('npm run build');

    // 3. Static files + MIME types + SPA fallback when dist/ exists
    const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-cs-dist-'));
    tempDirs.push(tmpDist);
    fs.writeFileSync(path.join(tmpDist, 'index.html'), '<!doctype html><html>Mini-CS</html>');
    fs.writeFileSync(path.join(tmpDist, 'app.js'), 'console.log("ok");');
    fs.writeFileSync(path.join(tmpDist, 'style.css'), 'body { color: #fff; }');

    const staticServer = await startServer({ distDir: tmpDist });

    const htmlRes = await fetch(`http://127.0.0.1:${staticServer.port}/`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('content-type')).toContain('text/html');
    expect(await htmlRes.text()).toContain('Mini-CS');

    const jsRes = await fetch(`http://127.0.0.1:${staticServer.port}/app.js`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get('content-type')).toContain('application/javascript');

    const cssRes = await fetch(`http://127.0.0.1:${staticServer.port}/style.css`);
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get('content-type')).toContain('text/css');

    // SPA fallback for unknown non-/api route
    const spaRes = await fetch(`http://127.0.0.1:${staticServer.port}/rooms/custom-path`);
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers.get('content-type')).toContain('text/html');
    expect(await spaRes.text()).toContain('Mini-CS');
  });

  it('safely handles invalid JSON & malformed payloads without crashing, plus ping/pong and chat', async () => {
    const server = await startServer();
    const c1 = await connectClient(server.port);

    // Invalid JSON
    const idx1 = c1.messages.length;
    c1.sendRaw('{not valid json!!!');
    const err1 = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'error' }> => m.type === 'error',
      3000,
      idx1,
    );
    expect(err1.code).toBe('INVALID_MESSAGE');

    // Malformed payload
    const idx2 = c1.messages.length;
    c1.sendRaw(JSON.stringify({ type: 'input', packet: 'bad' }));
    const err2 = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'error' }> => m.type === 'error',
      3000,
      idx2,
    );
    expect(err2.code).toBe('INVALID_MESSAGE');

    // Connection still alive: ping -> pong works
    const now = Date.now();
    c1.send({ type: 'ping', clientTime: now });
    const pong = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'pong' }> => m.type === 'pong',
    );
    expect(pong.clientTime).toBe(now);
    expect(pong.serverTime).toBeGreaterThan(0);
  });

  it('lists default rooms, creates/destroys custom rooms, auto-balances TDM teams, supports FFA, team switch, and loadout switch', async () => {
    const server = await startServer();
    const c1 = await connectClient(server.port);
    const c2 = await connectClient(server.port);
    const c3 = await connectClient(server.port);

    // 1. Default rooms exist
    const listIdx = c1.messages.length;
    c1.send({ type: 'list_rooms' });
    const listMsg = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_list' }> => m.type === 'room_list',
      3000,
      listIdx,
    );
    expect(listMsg.rooms).toHaveLength(2);
    const tdmDefault = listMsg.rooms.find((r) => r.mode === 'tdm');
    const ffaDefault = listMsg.rooms.find((r) => r.mode === 'ffa');
    expect(tdmDefault).toBeDefined();
    expect(tdmDefault?.mapId).toBe('mini_dust2');
    expect(tdmDefault?.scoreLimit).toBe(30);
    expect(tdmDefault?.timeLimitSec).toBe(600);
    expect(ffaDefault).toBeDefined();
    expect(ffaDefault?.mapId).toBe('mini_warehouse');
    expect(ffaDefault?.scoreLimit).toBe(25);
    expect(ffaDefault?.timeLimitSec).toBe(480);

    // 2. Join default TDM room -> auto team balance (CT, T, CT) & instant drop-in ('playing')
    c1.send({ type: 'join_room', roomId: tdmDefault!.id, playerName: 'Alpha' });
    const joined1 = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    expect(joined1.room.phase).toBe('playing');
    expect(joined1.room.players.find((p) => p.id === c1.id)?.team).toBe('ct');

    c2.send({ type: 'join_room', roomId: tdmDefault!.id, playerName: 'Bravo' });
    const joined2 = await c2.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    expect(joined2.room.players.find((p) => p.id === c2.id)?.team).toBe('t');

    c3.send({ type: 'join_room', roomId: tdmDefault!.id, playerName: 'Charlie' });
    const joined3 = await c3.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    expect(joined3.room.players.find((p) => p.id === c3.id)?.team).toBe('ct');

    // 3. Switch team mid-match (c3 CT -> T)
    const teamIdx = c3.messages.length;
    c3.send({ type: 'select_team', team: 't' });
    const updatedAfterTeam = await c3.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_updated' }> =>
        m.type === 'room_updated' &&
        m.room.players.find((p) => p.id === c3.id)?.team === 't',
      3000,
      teamIdx,
    );
    expect(updatedAfterTeam.room.players.find((p) => p.id === c3.id)?.team).toBe('t');

    // 4. Switch loadout during spawn protection -> applies immediately in snapshot!
    const loadoutIdx = c3.messages.length;
    c3.send({ type: 'select_loadout', loadout: { primary: 'awp', secondary: 'deagle' } });
    const snapAfterLoadout = await c3.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' &&
        m.players.find((p) => p.id === c3.id)?.weaponId === 'awp',
      3000,
      loadoutIdx,
    );
    const p3Snap = snapAfterLoadout.players.find((p) => p.id === c3.id)!;
    expect(p3Snap.weaponId).toBe('awp');
    expect(p3Snap.ammoInMag).toBe(WEAPONS.awp.magSize);

    // 5. Chat forwarding inside room
    const chatIdx = c2.messages.length;
    c1.send({ type: 'chat', text: 'Rush B!' });
    const chatMsg = await c2.waitFor(
      (m): m is Extract<ServerMessage, { type: 'chat' }> => m.type === 'chat',
      3000,
      chatIdx,
    );
    expect(chatMsg.senderId).toBe(c1.id);
    expect(chatMsg.senderName).toBe('Alpha');
    expect(chatMsg.text).toBe('Rush B!');

    // 6. Join default FFA room -> assigns 'ffa'
    const ffaIdx = c1.messages.length;
    c1.send({ type: 'join_room', roomId: ffaDefault!.id, playerName: 'Alpha' });
    const joinedFfa = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> =>
        m.type === 'room_joined' && m.room.id === ffaDefault!.id,
      3000,
      ffaIdx,
    );
    expect(joinedFfa.room.players.find((p) => p.id === c1.id)?.team).toBe('ffa');

    // 7. Create custom room -> lobby receives updated room_list -> leaving destroys custom room
    const customIdx = c1.messages.length;
    c1.send({
      type: 'create_room',
      name: 'Custom Arena',
      mapId: 'mini_warehouse',
      mode: 'tdm',
      maxPlayers: 8,
      scoreLimit: 15,
      timeLimitSec: 300,
      playerName: 'HostOne',
    });
    const created = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> =>
        m.type === 'room_joined' && m.room.name === 'Custom Arena',
      3000,
      customIdx,
    );
    expect(created.room.hostId).toBe(c1.id);
    expect(server.roomManager.getRoomSummaries().length).toBe(3);

    // Leave custom room -> auto-destroyed, back to 2 default rooms
    const leaveIdx = c1.messages.length;
    c1.send({ type: 'leave_room' });
    await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_left' }> => m.type === 'room_left',
      3000,
      leaveIdx,
    );
    expect(server.roomManager.getRoomSummaries().length).toBe(2);
  });

  it('processes movement input authoritatively and records lastProcessedInputSeq in snapshots', async () => {
    const server = await startServer();
    const c1 = await connectClient(server.port);

    c1.send({
      type: 'create_room',
      name: 'Movement Test',
      mapId: 'mini_warehouse',
      mode: 'ffa',
      maxPlayers: 4,
      scoreLimit: 10,
      timeLimitSec: 300,
      playerName: 'Mover',
    });
    const joined = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    const room = server.roomManager.getRoom(joined.room.id)!;

    // Place player in open warehouse corridor facing -Z (yaw = 0)
    room.setPlayerPose(c1.id, 0, 0, -14.8, 0, 0, { clearSpawnProtection: true });
    // Actually face +X (yaw = -PI/2) where z = -14.8 is completely open from x = -14 to x = +14
    const yawEast = -Math.PI / 2;
    room.setPlayerPose(c1.id, 0, 0, -14.8, yawEast, 0, { clearSpawnProtection: true });

    const snapBeforeIdx = c1.messages.length;
    // Send 10 forward movement packets (yaw = -PI/2 -> moves along +X)
    for (let seq = 1; seq <= 10; seq++) {
      c1.send({
        type: 'input',
        packet: makeInput({
          seq,
          dt: 1 / 60,
          forward: 1,
          yaw: yawEast,
          pitch: 0,
        }),
      });
    }

    const snapAfter = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' &&
        (m.players.find((p) => p.id === c1.id)?.lastProcessedInputSeq ?? 0) >= 10,
      3000,
      snapBeforeIdx,
    );
    const p1 = snapAfter.players.find((p) => p.id === c1.id)!;
    expect(p1.lastProcessedInputSeq).toBe(10);
    expect(p1.x).toBeGreaterThan(0.5);
    expect(Math.abs(p1.z - -14.8)).toBeLessThan(0.05);
  });

  it('registers direct shooting (body hit + headshot), kill, score increment, and automatic respawn', async () => {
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
      playerName: 'Sniper',
    });
    const joined = await shooter.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    const roomId = joined.room.id;

    victim.send({ type: 'join_room', roomId, playerName: 'Target' });
    await victim.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );

    // Switch shooter to AK-47 (body=36, head=115 1-tap!) while still in spawn protection
    shooter.send({ type: 'select_loadout', loadout: { primary: 'ak47', secondary: 'deagle' } });
    await shooter.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' &&
        m.players.find((p) => p.id === shooter.id)?.weaponId === 'ak47',
    );

    const room = server.roomManager.getRoom(roomId)!;

    // Align players 4m apart along X at z = -14.8 (open corridor)
    const shooterPos = { x: -2, y: 0, z: -14.8 };
    const victimPos = { x: 2, y: 0, z: -14.8 };
    const bodyAim = aimAt(shooterPos, { x: victimPos.x, y: 0.9, z: victimPos.z });
    room.setPlayerPose(shooter.id, shooterPos.x, shooterPos.y, shooterPos.z, bodyAim.yaw, bodyAim.pitch, {
      clearSpawnProtection: true,
    });
    room.setPlayerPose(victim.id, victimPos.x, victimPos.y, victimPos.z, Math.PI / 2, 0, {
      clearSpawnProtection: true,
    });

    // 1. Body shot: AK-47 deals 36 dmg -> remainingHp = 64
    const bodyIdx = shooter.messages.length;
    shooter.send({
      type: 'input',
      packet: makeInput({
        seq: 1,
        yaw: bodyAim.yaw,
        pitch: bodyAim.pitch,
        fire: true,
      }),
    });

    const bodyShot = await shooter.waitForEvent(
      'shot',
      (ev) => ev.shooterId === shooter.id,
      3000,
      bodyIdx,
    );
    expect(bodyShot.hitPlayerId).toBe(victim.id);
    expect(bodyShot.headshot).toBe(false);

    const bodyHit = await shooter.waitForEvent(
      'hit',
      (ev) => ev.attackerId === shooter.id && ev.victimId === victim.id,
      3000,
      bodyIdx,
    );
    expect(bodyHit.headshot).toBe(false);
    expect(bodyHit.damage).toBe(WEAPONS.ak47.damage);
    expect(bodyHit.remainingHp).toBe(100 - WEAPONS.ak47.damage);

    // Wait briefly for fire rate cooldown & recoil recovery before headshot
    await sleep(160);

    // 2. Headshot: aim directly at victim's head center (y = 1.59) -> kills victim (115 dmg)
    const headAim = aimAt(shooterPos, { x: victimPos.x, y: 1.59, z: victimPos.z });
    const headIdx = shooter.messages.length;
    shooter.send({
      type: 'input',
      packet: makeInput({
        seq: 2,
        yaw: headAim.yaw,
        pitch: headAim.pitch,
        fire: true,
      }),
    });

    const headHit = await shooter.waitForEvent(
      'hit',
      (ev) => ev.attackerId === shooter.id && ev.headshot,
      3000,
      headIdx,
    );
    expect(headHit.damage).toBe(WEAPONS.ak47.headDamage);
    expect(headHit.remainingHp).toBe(0);

    const killEv = await shooter.waitForEvent(
      'kill',
      (ev) => ev.killerId === shooter.id && ev.victimId === victim.id,
      3000,
      headIdx,
    );
    expect(killEv.headshot).toBe(true);
    expect(killEv.weaponId).toBe('ak47');

    // Score incremented for CT team and shooter kills = 1
    const matchState = await shooter.waitFor(
      (m): m is Extract<ServerMessage, { type: 'match_state' }> =>
        m.type === 'match_state' && m.match.scores.ct === 1,
      3000,
      headIdx,
    );
    expect(matchState.match.scores.ct).toBe(1);

    // 3. Automatic respawn fires after respawnDelaySec (0.35s)
    const respawnEv = await victim.waitForEvent(
      'respawn',
      (ev) => ev.playerId === victim.id,
      3000,
      headIdx,
    );
    expect(respawnEv.playerId).toBe(victim.id);

    const respawnSnap = await victim.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' &&
        (m.players.find((p) => p.id === victim.id)?.alive ?? false) &&
        (m.players.find((p) => p.id === victim.id)?.hp ?? 0) === 100,
      3000,
      headIdx,
    );
    const vSnap = respawnSnap.players.find((p) => p.id === victim.id)!;
    expect(vSnap.alive).toBe(true);
    expect(vSnap.hp).toBe(100);
    expect(vSnap.deaths).toBe(1);
  });

  it('enforces TDM friendly fire OFF (zero damage to teammates)', async () => {
    const server = await startServer();
    const p1 = await connectClient(server.port);
    const p2 = await connectClient(server.port);

    p1.send({
      type: 'create_room',
      name: 'FF Test',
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

    // Explicitly request same team ('ct') so both are CT teammates
    p2.send({ type: 'join_room', roomId, playerName: 'CT_Two', team: 'ct' });
    const joined2 = await p2.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    expect(joined2.room.players.find((p) => p.id === p1.id)?.team).toBe('ct');
    expect(joined2.room.players.find((p) => p.id === p2.id)?.team).toBe('ct');

    const room = server.roomManager.getRoom(roomId)!;
    const aim = aimAt({ x: -2, y: 0, z: -14.8 }, { x: 2, y: 1.1, z: -14.8 });
    room.setPlayerPose(p1.id, -2, 0, -14.8, aim.yaw, aim.pitch, { clearSpawnProtection: true });
    room.setPlayerPose(p2.id, 2, 0, -14.8, Math.PI / 2, 0, { clearSpawnProtection: true });

    const idx = p1.messages.length;
    p1.send({
      type: 'input',
      packet: makeInput({ seq: 1, yaw: aim.yaw, pitch: aim.pitch, fire: true }),
    });

    const shotEv = await p1.waitForEvent('shot', (ev) => ev.shooterId === p1.id, 3000, idx);
    expect(shotEv.hitPlayerId).toBeNull();

    await sleep(120);
    const hitEvents = p1.messages
      .slice(idx)
      .filter((m) => m.type === 'game_event' && m.event.kind === 'hit');
    expect(hitEvents).toHaveLength(0);
    expect(room.getPlayerSnapshot(p2.id)?.hp).toBe(100);
  });

  it('simulates HE grenade blast damage and Flashbang blind (reduced when looking away)', async () => {
    const server = await startServer();
    const thrower = await connectClient(server.port);
    const facingEnemy = await connectClient(server.port);
    const turnedEnemy = await connectClient(server.port);

    thrower.send({
      type: 'create_room',
      name: 'Grenade Lab',
      mapId: 'mini_warehouse',
      mode: 'ffa',
      maxPlayers: 6,
      scoreLimit: 10,
      timeLimitSec: 300,
      playerName: 'Bomber',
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

    // Thrower at x=-3, z=-14.8 pitches steeply downward toward +X so grenades bounce and settle near x≈-1..+0.5
    const steepDownPitch = -1.42;
    const yawEast = -Math.PI / 2;
    room.setPlayerPose(thrower.id, -3, 0, -14.8, yawEast, steepDownPitch, {
      clearSpawnProtection: true,
    });
    // Place both enemies at x=+3.0 (strictly East of the grenade landing zone near x≈0):
    // Facing enemy looks West (+PI/2 -> directly at the grenade)
    room.setPlayerPose(facingEnemy.id, 3.0, 0, -14.8, Math.PI / 2, 0, {
      clearSpawnProtection: true,
    });
    // Turned enemy looks East (-PI/2 -> directly away from the grenade)
    room.setPlayerPose(turnedEnemy.id, 3.0, 0, -14.0, -Math.PI / 2, 0, {
      clearSpawnProtection: true,
    });

    // 1. Throw Flashbang (slot 5)
    const flashIdx = thrower.messages.length;
    thrower.send({
      type: 'input',
      packet: makeInput({
        seq: 1,
        yaw: yawEast,
        pitch: steepDownPitch,
        switchSlot: 5,
        fire: true,
      }),
    });

    const flashThrow = await thrower.waitForEvent(
      'grenade_throw',
      (ev) => ev.grenadeKind === 'flash',
      3000,
      flashIdx,
    );
    expect(flashThrow.ownerId).toBe(thrower.id);

    // Release fire before throwing HE
    thrower.send({
      type: 'input',
      packet: makeInput({
        seq: 2,
        yaw: yawEast,
        pitch: steepDownPitch,
        fire: false,
      }),
    });

    // 2. Also throw HE Grenade (slot 4) right after so both fuse timers run concurrently!
    const heIdx = thrower.messages.length;
    thrower.send({
      type: 'input',
      packet: makeInput({
        seq: 3,
        yaw: yawEast,
        pitch: steepDownPitch,
        switchSlot: 4,
        fire: true,
      }),
    });
    const heThrow = await thrower.waitForEvent(
      'grenade_throw',
      (ev) => ev.grenadeKind === 'he',
      3000,
      heIdx,
    );
    expect(heThrow.ownerId).toBe(thrower.id);

    // Verify floor bounce event fires
    const bounceEv = await thrower.waitForEvent(
      'grenade_bounce',
      (ev) => ev.grenadeId === flashThrow.grenadeId || ev.grenadeId === heThrow.grenadeId,
      2000,
      flashIdx,
    );
    expect(bounceEv.point.y).toBeLessThan(1.0);

    // Wait for flashbang detonation (1.5s fuse) and blind events
    const flashExplode = await thrower.waitForEvent(
      'grenade_explode',
      (ev) => ev.grenadeId === flashThrow.grenadeId,
      4000,
      flashIdx,
    );
    expect(flashExplode.grenadeKind).toBe('flash');

    const facingBlind = await facingEnemy.waitForEvent(
      'flash_blind',
      (ev) => ev.victimId === facingEnemy.id,
      2000,
      flashIdx,
    );
    expect(facingBlind.intensity).toBeGreaterThan(0.5);
    expect(facingBlind.durationSec).toBeGreaterThan(1.5);

    // Turned enemy receives a drastically reduced blind (or none) compared to facing enemy
    await sleep(60);
    const turnedBlindMsgs = turnedEnemy.messages
      .slice(flashIdx)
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

    // Wait for HE grenade detonation (1.8s fuse) and blast damage hit
    const heExplode = await thrower.waitForEvent(
      'grenade_explode',
      (ev) => ev.grenadeId === heThrow.grenadeId,
      4000,
      heIdx,
    );
    expect(heExplode.grenadeKind).toBe('he');

    const heHit = await thrower.waitForEvent(
      'hit',
      (ev) => ev.weaponId === 'he' && ev.victimId === facingEnemy.id,
      2000,
      heIdx,
    );
    expect(heHit.damage).toBeGreaterThan(0);
    expect(heHit.remainingHp).toBeLessThan(100);
  });

  it('supports spawn protection cancellation on fire, knife melee, reload cancel on slot switch, and host room settings', async () => {
    const server = await startServer({
      roomManagerOptions: {
        roomDefaults: {
          spawnProtectionSec: 1.5,
        },
      },
    });
    const host = await connectClient(server.port);
    const guest = await connectClient(server.port);

    // Invalid create_room bounds rejected cleanly
    const badIdx = host.messages.length;
    host.send({
      type: 'create_room',
      name: 'Invalid',
      mapId: 'mini_warehouse',
      mode: 'tdm',
      maxPlayers: 99,
      scoreLimit: 10,
      timeLimitSec: 300,
      playerName: 'Host',
    });
    const badErr = await host.waitFor(
      (m): m is Extract<ServerMessage, { type: 'error' }> => m.type === 'error',
      2000,
      badIdx,
    );
    expect(badErr.code).toBe('INVALID_ROOM_SETTINGS');

    host.send({
      type: 'create_room',
      name: 'Mechanics Test',
      mapId: 'mini_warehouse',
      mode: 'ffa',
      maxPlayers: 4,
      scoreLimit: 10,
      timeLimitSec: 300,
      playerName: 'Host',
    });
    const joined = await host.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    const roomId = joined.room.id;

    guest.send({ type: 'join_room', roomId, playerName: 'Guest' });
    await guest.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );

    // Non-host cannot update room settings
    const nonHostIdx = guest.messages.length;
    guest.send({ type: 'update_room_settings', scoreLimit: 20 });
    const notHostErr = await guest.waitFor(
      (m): m is Extract<ServerMessage, { type: 'error' }> => m.type === 'error',
      2000,
      nonHostIdx,
    );
    expect(notHostErr.code).toBe('NOT_HOST');

    // Host CAN update room settings
    const hostUpdateIdx = host.messages.length;
    host.send({ type: 'update_room_settings', scoreLimit: 15 });
    const updatedRoom = await host.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_updated' }> =>
        m.type === 'room_updated' && m.room.scoreLimit === 15,
      2000,
      hostUpdateIdx,
    );
    expect(updatedRoom.room.scoreLimit).toBe(15);

    const room = server.roomManager.getRoom(roomId)!;

    // Place host & guest 1.5m apart (within knife range 2.4m), guest still HAS spawn protection!
    const aimToGuest = aimAt({ x: 0, y: 0, z: -14.8 }, { x: 1.5, y: 1.0, z: -14.8 });
    room.setPlayerPose(host.id, 0, 0, -14.8, aimToGuest.yaw, aimToGuest.pitch, {
      clearSpawnProtection: true,
    });
    room.setPlayerPose(guest.id, 1.5, 0, -14.8, Math.PI / 2, 0, {
      clearSpawnProtection: false,
    });

    // 1. Knife attack while guest has spawn protection -> 0 damage
    const protIdx = host.messages.length;
    host.send({
      type: 'input',
      packet: makeInput({
        seq: 1,
        yaw: aimToGuest.yaw,
        pitch: aimToGuest.pitch,
        switchSlot: 3,
        fire: true,
      }),
    });
    await host.waitForEvent('shot', (ev) => ev.weaponId === 'knife', 2000, protIdx);
    await sleep(80);
    expect(room.getPlayerSnapshot(guest.id)?.hp).toBe(100);

    // 2. Guest fires a shot -> immediately cancels guest's spawn protection!
    guest.send({
      type: 'input',
      packet: makeInput({ seq: 1, yaw: 0, pitch: 0, fire: true }),
    });
    await guest.waitForEvent('shot', (ev) => ev.shooterId === guest.id, 2000);

    // 3. Wait for knife cooldown (60/110 ≈ 0.545s) and knife again -> deals 55 body damage!
    await sleep(600);
    const knifeIdx = host.messages.length;
    host.send({
      type: 'input',
      packet: makeInput({
        seq: 2,
        yaw: aimToGuest.yaw,
        pitch: aimToGuest.pitch,
        fire: true,
      }),
    });
    const knifeHit = await host.waitForEvent(
      'hit',
      (ev) => ev.weaponId === 'knife' && ev.victimId === guest.id,
      2000,
      knifeIdx,
    );
    expect(knifeHit.damage).toBe(WEAPONS.knife.damage);
    expect(knifeHit.remainingHp).toBe(100 - WEAPONS.knife.damage);

    // 4. Reload starts after firing primary, and switching slots cancels reload immediately
    guest.send({
      type: 'input',
      packet: makeInput({ seq: 2, yaw: 0, pitch: 0, reload: true }),
    });
    await guest.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && (m.players.find((p) => p.id === guest.id)?.reloading ?? false),
      2000,
    );
    guest.send({
      type: 'input',
      packet: makeInput({ seq: 3, yaw: 0, pitch: 0, switchSlot: 2 }),
    });
    const afterSwitchSnap = await guest.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' &&
        m.players.find((p) => p.id === guest.id)?.activeSlot === 2 &&
        !(m.players.find((p) => p.id === guest.id)?.reloading ?? true),
      2000,
    );
    expect(afterSwitchSnap.players.find((p) => p.id === guest.id)?.reloading).toBe(false);
  });

  it('triggers match_end on reaching scoreLimit and auto-resets into a fresh match', async () => {
    const server = await startServer({
      roomManagerOptions: {
        roomDefaults: {
          respawnDelaySec: 0.3,
          matchEndDelaySec: 0.4,
        },
      },
    });
    const p1 = await connectClient(server.port);
    const p2 = await connectClient(server.port);

    p1.send({
      type: 'create_room',
      name: 'One Tap Finale',
      mapId: 'mini_warehouse',
      mode: 'tdm',
      maxPlayers: 4,
      scoreLimit: 1,
      timeLimitSec: 300,
      playerName: 'WinnerCT',
    });
    const joined = await p1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );
    const roomId = joined.room.id;

    p2.send({ type: 'join_room', roomId, playerName: 'OpponentT' });
    await p2.waitFor(
      (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
    );

    // Switch p1 to AWP (115 body damage = 1-shot kill!) and test scope + unscope on bolt shot
    p1.send({ type: 'select_loadout', loadout: { primary: 'awp', secondary: 'usp' } });
    await p1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && m.players.find((p) => p.id === p1.id)?.weaponId === 'awp',
    );

    const room = server.roomManager.getRoom(roomId)!;
    const aim = aimAt({ x: -3, y: 0, z: -14.8 }, { x: 3, y: 1.0, z: -14.8 });
    room.setPlayerPose(p1.id, -3, 0, -14.8, aim.yaw, aim.pitch, { clearSpawnProtection: true });
    room.setPlayerPose(p2.id, 3, 0, -14.8, Math.PI / 2, 0, { clearSpawnProtection: true });

    // Scope in with AWP first, then fire scoped shot
    p1.send({
      type: 'input',
      packet: makeInput({ seq: 1, yaw: aim.yaw, pitch: aim.pitch, scope: true, fire: false }),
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

    // Reaching scoreLimit=1 triggers match_end with CT winning
    const matchEnd = await p1.waitForEvent('match_end', undefined, 3000, fireIdx);
    expect(matchEnd.winner).toBe('ct');
    expect(matchEnd.winnerPlayerId).toBe(p1.id);
    expect(matchEnd.winnerPlayerName).toBe('WinnerCT');

    // AWP automatically unscopes after bolt shot
    expect(room.getPlayerSnapshot(p1.id)?.scoped).toBe(false);

    // After matchEndDelaySec (0.4s), match automatically resets to fresh playing match with scores 0
    const matchStart = await p1.waitForEvent('match_start', undefined, 3000, fireIdx);
    expect(matchStart.mapId).toBe('mini_warehouse');
    expect(matchStart.mode).toBe('tdm');

    const freshState = await p1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'match_state' }> =>
        m.type === 'match_state' &&
        m.match.phase === 'playing' &&
        m.match.scores.ct === 0 &&
        m.match.scores.t === 0,
      3000,
      fireIdx,
    );
    expect(freshState.match.winner).toBeNull();
  });
});
