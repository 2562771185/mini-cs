import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import type { RawData } from 'ws';
import type {
  ClientMessage,
  ServerInfoResponse,
  ServerMessage,
  StatsResponse,
} from '../shared/protocol';
import { RoomManager } from './roomManager';
import type { RoomManagerOptions } from './roomManager';
import { StatsStore } from './statsStore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_DIST_DIR = path.resolve(__dirname, '../dist');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

const WS_PING_INTERVAL_MS = 5000;
const WS_MAX_PAYLOAD_BYTES = 64 * 1024;
const DEFAULT_STATS_LIMIT = 50;
const MAX_STATS_LIMIT = 200;

export interface CreateGameServerOptions {
  host?: string;
  distDir?: string;
  statsPath?: string;
  roomManagerOptions?: RoomManagerOptions;
  silent?: boolean;
}

export interface GameServerInstance {
  httpServer: http.Server;
  wss: WebSocketServer;
  roomManager: RoomManager;
  statsStore: StatsStore;
  port: number;
  addresses: string[];
  urls: string[];
  close(): Promise<void>;
}

function isPrivateLanIp(ip: string): boolean {
  if (ip.startsWith('192.168.') || ip.startsWith('10.')) return true;
  if (ip.startsWith('172.')) {
    const second = Number(ip.split('.')[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

export function getLanAddresses(): string[] {
  const interfaces = os.networkInterfaces();
  const seen = new Set<string>();
  const privateIps: string[] = [];
  const otherIps: string[] = [];

  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      const isIpv4 = entry.family === 'IPv4' || (entry.family as unknown) === 4;
      if (!isIpv4 || entry.internal) continue;
      if (seen.has(entry.address)) continue;
      seen.add(entry.address);
      if (isPrivateLanIp(entry.address)) {
        privateIps.push(entry.address);
      } else if (!entry.address.startsWith('169.254.')) {
        otherIps.push(entry.address);
      }
    }
  }

  return [...privateIps, ...otherIps];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseClientMessage(raw: string): ClientMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.type !== 'string') {
    return null;
  }

  switch (parsed.type) {
    case 'set_name':
      if (typeof parsed.name !== 'string') return null;
      return { type: 'set_name', name: parsed.name };

    case 'list_rooms':
      return { type: 'list_rooms' };

    case 'create_room':
      if (
        typeof parsed.name !== 'string' ||
        typeof parsed.mapId !== 'string' ||
        typeof parsed.mode !== 'string' ||
        !isFiniteNumber(parsed.maxPlayers) ||
        !isFiniteNumber(parsed.scoreLimit) ||
        !isFiniteNumber(parsed.timeLimitSec) ||
        typeof parsed.playerName !== 'string'
      ) {
        return null;
      }
      if (parsed.weaponPreset !== undefined && typeof parsed.weaponPreset !== 'string') {
        return null;
      }
      return parsed as unknown as ClientMessage;

    case 'join_room':
      if (typeof parsed.roomId !== 'string' || typeof parsed.playerName !== 'string') {
        return null;
      }
      if (parsed.team !== undefined && typeof parsed.team !== 'string') {
        return null;
      }
      return parsed as unknown as ClientMessage;

    case 'leave_room':
      return { type: 'leave_room' };

    case 'select_team':
      if (typeof parsed.team !== 'string') return null;
      return parsed as unknown as ClientMessage;

    case 'select_loadout':
      if (
        !isRecord(parsed.loadout) ||
        typeof parsed.loadout.primary !== 'string' ||
        typeof parsed.loadout.secondary !== 'string'
      ) {
        return null;
      }
      return parsed as unknown as ClientMessage;

    case 'buy_item':
      if (typeof parsed.item !== 'string') return null;
      return parsed as unknown as ClientMessage;

    case 'update_room_settings':
      if (parsed.name !== undefined && typeof parsed.name !== 'string') return null;
      if (parsed.mapId !== undefined && typeof parsed.mapId !== 'string') return null;
      if (parsed.mode !== undefined && typeof parsed.mode !== 'string') return null;
      if (parsed.weaponPreset !== undefined && typeof parsed.weaponPreset !== 'string') return null;
      if (parsed.scoreLimit !== undefined && !isFiniteNumber(parsed.scoreLimit)) return null;
      if (parsed.timeLimitSec !== undefined && !isFiniteNumber(parsed.timeLimitSec)) return null;
      return parsed as unknown as ClientMessage;

    case 'kick_player':
      if (typeof parsed.targetId !== 'string') return null;
      return { type: 'kick_player', targetId: parsed.targetId };

    case 'radio':
      if (typeof parsed.code !== 'string') return null;
      return parsed as unknown as ClientMessage;

    case 'spectate_target':
      if (parsed.targetId !== null && typeof parsed.targetId !== 'string') return null;
      return parsed as unknown as ClientMessage;

    case 'start_match':
      return { type: 'start_match' };

    case 'restart_match':
      return { type: 'restart_match' };

    case 'input': {
      const p = parsed.packet;
      if (
        !isRecord(p) ||
        !isFiniteNumber(p.seq) ||
        !isFiniteNumber(p.dt) ||
        !isFiniteNumber(p.forward) ||
        !isFiniteNumber(p.right) ||
        !isFiniteNumber(p.yaw) ||
        !isFiniteNumber(p.pitch) ||
        typeof p.jump !== 'boolean' ||
        typeof p.crouch !== 'boolean' ||
        typeof p.walk !== 'boolean' ||
        typeof p.fire !== 'boolean' ||
        typeof p.scope !== 'boolean' ||
        typeof p.reload !== 'boolean' ||
        !isFiniteNumber(p.switchSlot)
      ) {
        return null;
      }
      if (p.use !== undefined && typeof p.use !== 'boolean') return null;
      if (p.inspect !== undefined && typeof p.inspect !== 'boolean') return null;
      return {
        type: 'input',
        packet: {
          seq: p.seq,
          dt: p.dt,
          forward: p.forward,
          right: p.right,
          yaw: p.yaw,
          pitch: p.pitch,
          jump: p.jump,
          crouch: p.crouch,
          walk: p.walk,
          fire: p.fire,
          scope: p.scope,
          reload: p.reload,
          switchSlot: p.switchSlot as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7,
          use: p.use ?? false,
          inspect: p.inspect ?? false,
        },
      };
    }

    case 'chat':
      if (typeof parsed.text !== 'string') return null;
      return { type: 'chat', text: parsed.text };

    case 'ping':
      if (!isFiniteNumber(parsed.clientTime)) return null;
      return { type: 'ping', clientTime: parsed.clientTime };

    default:
      return null;
  }
}

function sendFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  filePath: string,
): void {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  fs.readFile(filePath, (err, data) => {
    if (err) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      }
      res.end('Internal server error');
      return;
    }
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': data.byteLength,
    });
    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(data);
    }
  });
}

export async function createGameServer(
  port?: number,
  options?: CreateGameServerOptions,
): Promise<GameServerInstance> {
  const envPort = Number(process.env.PORT);
  const listenPort =
    port !== undefined ? port : Number.isFinite(envPort) && envPort > 0 ? envPort : 3000;
  const host = options?.host ?? '0.0.0.0';
  const distDir = path.resolve(options?.distDir ?? DEFAULT_DIST_DIR);

  const statsStore = new StatsStore(options?.statsPath);
  const roomManager = new RoomManager({
    ...options?.roomManagerOptions,
    statsStore,
  });
  let activePort = listenPort;

  const getServerInfo = (): ServerInfoResponse => {
    const addresses = getLanAddresses();
    const urls =
      addresses.length > 0
        ? addresses.map((ip) => `http://${ip}:${activePort}`)
        : [`http://127.0.0.1:${activePort}`];
    const { roomCount, playerCount } = roomManager.getStats();
    return {
      port: activePort,
      addresses,
      urls,
      roomCount,
      playerCount,
    };
  };

  const httpServer = http.createServer((req, res) => {
    const method = req.method ?? 'GET';
    const rawUrl = req.url ?? '/';
    let parsedUrl: URL;
    let pathname: string;
    try {
      parsedUrl = new URL(rawUrl, 'http://localhost');
      pathname = decodeURIComponent(parsedUrl.pathname);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    if (pathname === '/api/info') {
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Method Not Allowed' }));
        return;
      }
      const payload = JSON.stringify(getServerInfo());
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(method === 'HEAD' ? undefined : payload);
      return;
    }

    if (pathname === '/api/stats') {
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Method Not Allowed' }));
        return;
      }
      const limitRaw = parsedUrl.searchParams.get('limit');
      let limit = DEFAULT_STATS_LIMIT;
      if (limitRaw !== null) {
        const parsedLimit = Number(limitRaw);
        if (Number.isFinite(parsedLimit) && parsedLimit >= 1) {
          limit = Math.min(MAX_STATS_LIMIT, Math.floor(parsedLimit));
        }
      }
      const statsBody: StatsResponse = {
        updatedAt: statsStore.getUpdatedAt() || Date.now(),
        players: statsStore.getLeaderboard(limit),
      };
      const payload = JSON.stringify(statsBody);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(method === 'HEAD' ? undefined : payload);
      return;
    }

    if (pathname.startsWith('/api/') || pathname === '/api' || pathname === '/ws') {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Not Found' }));
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    const indexHtmlPath = path.join(distDir, 'index.html');
    if (!fs.existsSync(indexHtmlPath)) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(
        'Mini-CS frontend build (dist/) not found. Please run `npm run build` first, or use `npm run dev:client` during development.',
      );
      return;
    }

    const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const candidatePath = path.resolve(distDir, relPath);
    const insideDist =
      candidatePath === distDir || candidatePath.startsWith(distDir + path.sep);

    if (insideDist && fs.existsSync(candidatePath)) {
      try {
        const stat = fs.statSync(candidatePath);
        if (stat.isFile()) {
          sendFile(req, res, candidatePath);
          return;
        }
      } catch {
        // Fall through to SPA index fallback
      }
    }

    sendFile(req, res, indexHtmlPath);
  });

  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    maxPayload: WS_MAX_PAYLOAD_BYTES,
  });

  const pingTimers = new Set<NodeJS.Timeout>();

  wss.on('connection', (ws: WebSocket) => {
    const sendRaw = (raw: string): void => {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(raw);
        } catch {
          // Ignore send errors on closing sockets
        }
      }
    };

    const send = (msg: ServerMessage): void => {
      if (ws.readyState === WebSocket.OPEN) {
        sendRaw(JSON.stringify(msg));
      }
    };

    const client = roomManager.addClient(send, sendRaw);

    send({
      type: 'welcome',
      clientId: client.id,
      serverTime: Date.now(),
    });
    send({
      type: 'room_list',
      rooms: roomManager.getRoomSummaries(),
    });

    let lastPingSentAt = 0;
    const pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        lastPingSentAt = performance.now();
        try {
          ws.ping();
        } catch {
          // Ignore ping failure on closing socket
        }
      }
    }, WS_PING_INTERVAL_MS);
    pingTimer.unref?.();
    pingTimers.add(pingTimer);

    ws.on('pong', () => {
      if (lastPingSentAt > 0) {
        const rttMs = performance.now() - lastPingSentAt;
        roomManager.updateClientPing(client.id, rttMs);
      }
    });

    ws.on('message', (data: RawData) => {
      let text: string;
      try {
        text = typeof data === 'string' ? data : data.toString('utf8');
      } catch {
        send({
          type: 'error',
          code: 'INVALID_PAYLOAD',
          message: 'Unable to decode message payload.',
        });
        return;
      }

      const parsed = parseClientMessage(text);
      if (!parsed) {
        send({
          type: 'error',
          code: 'INVALID_MESSAGE',
          message: 'Invalid JSON or malformed client message.',
        });
        return;
      }

      try {
        roomManager.handleMessage(client, parsed);
      } catch (err) {
        console.error('[server] Error handling message:', err);
        send({
          type: 'error',
          code: 'INTERNAL_ERROR',
          message: 'Failed to process message.',
        });
      }
    });

    let cleanedUp = false;
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      clearInterval(pingTimer);
      pingTimers.delete(pingTimer);
      roomManager.removeClient(client.id);
    };

    ws.on('close', cleanup);
    ws.on('error', cleanup);
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      httpServer.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      httpServer.off('error', onError);
      resolve();
    };
    httpServer.once('error', onError);
    httpServer.once('listening', onListening);
    httpServer.listen(listenPort, host);
  });

  const addr = httpServer.address() as AddressInfo | null;
  if (addr && typeof addr.port === 'number') {
    activePort = addr.port;
  }

  const info = getServerInfo();
  if (!options?.silent) {
    console.log('');
    console.log('===============================================');
    console.log('  Mini-CS LAN Server is running!');
    console.log(`  Local:   http://127.0.0.1:${activePort}`);
    for (const url of info.urls) {
      if (!url.includes('127.0.0.1')) {
        console.log(`  LAN URL: ${url}`);
      }
    }
    console.log(`  API:     http://127.0.0.1:${activePort}/api/info`);
    console.log(`  Stats:   http://127.0.0.1:${activePort}/api/stats`);
    console.log(`  WS:      ws://127.0.0.1:${activePort}/ws`);
    console.log('===============================================');
    console.log('');
  }

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;

    roomManager.shutdown();
    await statsStore.close();

    for (const timer of pingTimers) {
      clearInterval(timer);
    }
    pingTimers.clear();

    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch {
        // Ignore termination errors
      }
    }

    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });

    httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
  };

  return {
    httpServer,
    wss,
    roomManager,
    statsStore,
    port: activePort,
    addresses: info.addresses,
    urls: info.urls,
    close,
  };
}

// Auto-start only when executed directly as entrypoint
const isDirectEntrypoint =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectEntrypoint) {
  createGameServer()
    .then((server) => {
      const handleSignal = () => {
        void server.close().finally(() => process.exit(0));
      };
      process.once('SIGINT', handleSignal);
      process.once('SIGTERM', handleSignal);
    })
    .catch((err) => {
      console.error('[server] Failed to start:', err);
      process.exit(1);
    });
}
