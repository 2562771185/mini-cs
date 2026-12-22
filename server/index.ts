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
  publicUrl?: string;
  roomManagerOptions?: RoomManagerOptions;
  silent?: boolean;
}

export interface HealthResponse {
  ok: true;
  status: 'ok';
  uptimeSec: number;
  roomCount: number;
  playerCount: number;
  timestamp: number;
}

export interface GameServerInstance {
  httpServer: http.Server;
  wss: WebSocketServer;
  roomManager: RoomManager;
  statsStore: StatsStore;
  port: number;
  addresses: string[];
  urls: string[];
  publicUrl: string | null;
  close(): Promise<void>;
}

function isIpv4Address(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255);
}

function isPrivateLanIp(ip: string): boolean {
  if (ip.startsWith('192.168.') || ip.startsWith('10.')) return true;
  if (ip.startsWith('172.')) {
    const second = Number(ip.split('.')[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

function isLocalOrPrivateHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!normalized) return true;
  if (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized.endsWith('.local') ||
    normalized === '::1' ||
    normalized === '::' ||
    normalized === '0.0.0.0'
  ) {
    return true;
  }

  if (isIpv4Address(normalized)) {
    return (
      normalized.startsWith('127.') ||
      normalized.startsWith('169.254.') ||
      isPrivateLanIp(normalized)
    );
  }

  // IPv6 unique-local (fc00::/7) and link-local (fe80::/10)
  if (/^(fc|fd)[0-9a-f]{0,2}:/i.test(normalized) || /^fe[89ab][0-9a-f]:/i.test(normalized)) {
    return true;
  }

  // Single-label intranet/container hostnames (e.g. "mini-cs") are not public domains
  if (!normalized.includes('.') && !normalized.includes(':')) {
    return true;
  }

  return false;
}

function firstHeaderValue(value: string | string[] | undefined): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string') return null;
  const first = raw.split(',')[0]?.trim();
  return first ? first : null;
}

export function normalizePublicUrl(raw: string | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    !parsed.hostname ||
    parsed.username !== '' ||
    parsed.password !== ''
  ) {
    return null;
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

function extractPublicRequestUrl(req: http.IncomingMessage): string | null {
  const rawProtoHeader = firstHeaderValue(req.headers['x-forwarded-proto']);
  const rawProto = rawProtoHeader ? rawProtoHeader.toLowerCase() : null;
  let proto: 'http' | 'https';
  if (rawProto === 'https' || rawProto === 'http') {
    proto = rawProto;
  } else if (rawProto !== null) {
    return null;
  } else {
    proto = (req.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http';
  }

  const rawHost =
    firstHeaderValue(req.headers['x-forwarded-host']) ?? firstHeaderValue(req.headers.host);
  if (!rawHost || /[\s/\\@#?]/.test(rawHost)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(`${proto}://${rawHost}`);
  } catch {
    return null;
  }

  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    !parsed.hostname ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.pathname !== '/' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    return null;
  }

  if (proto === 'https' || !isLocalOrPrivateHostname(parsed.hostname)) {
    return parsed.origin;
  }
  return null;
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

  const rawStatsPath =
    options?.statsPath !== undefined ? options.statsPath : process.env.STATS_PATH;
  const trimmedStatsPath = rawStatsPath?.trim();
  const resolvedStatsPath =
    trimmedStatsPath && trimmedStatsPath.length > 0 ? trimmedStatsPath : undefined;

  const configuredPublicUrl = normalizePublicUrl(
    options?.publicUrl !== undefined ? options.publicUrl : process.env.PUBLIC_URL,
  );
  const startedAtMs = Date.now();

  const statsStore = new StatsStore(resolvedStatsPath);
  const roomManager = new RoomManager({
    ...options?.roomManagerOptions,
    statsStore,
  });
  let activePort = listenPort;

  const getServerInfo = (req?: http.IncomingMessage): ServerInfoResponse => {
    const addresses = getLanAddresses();
    const requestPublicUrl = req ? extractPublicRequestUrl(req) : null;
    const urls: string[] = [];
    const seen = new Set<string>();
    const addUrl = (url: string | null) => {
      if (!url || seen.has(url)) return;
      seen.add(url);
      urls.push(url);
    };

    addUrl(requestPublicUrl);
    addUrl(configuredPublicUrl);
    for (const ip of addresses) {
      addUrl(`http://${ip}:${activePort}`);
    }
    if (urls.length === 0) {
      addUrl(`http://127.0.0.1:${activePort}`);
    }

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

    if (pathname === '/api/health') {
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Method Not Allowed' }));
        return;
      }
      const { roomCount, playerCount } = roomManager.getStats();
      const now = Date.now();
      const healthBody: HealthResponse = {
        ok: true,
        status: 'ok',
        uptimeSec: Math.max(0, Math.floor((now - startedAtMs) / 1000)),
        roomCount,
        playerCount,
        timestamp: now,
      };
      const payload = JSON.stringify(healthBody);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(method === 'HEAD' ? undefined : payload);
      return;
    }

    if (pathname === '/api/info') {
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Method Not Allowed' }));
        return;
      }
      const payload = JSON.stringify(getServerInfo(req));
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
    console.log('  Mini-CS Server is running!');
    console.log(`  Local:   http://127.0.0.1:${activePort}`);
    if (configuredPublicUrl) {
      console.log(`  Public:  ${configuredPublicUrl}`);
    }
    for (const url of info.urls) {
      if (!url.includes('127.0.0.1') && url !== configuredPublicUrl) {
        console.log(`  LAN URL: ${url}`);
      }
    }
    console.log(`  Health:  http://127.0.0.1:${activePort}/api/health`);
    console.log(`  API:     http://127.0.0.1:${activePort}/api/info`);
    console.log(`  Stats:   http://127.0.0.1:${activePort}/api/stats (${statsStore.filePath})`);
    console.log(`  WS:      ws://127.0.0.1:${activePort}/ws`);
    console.log('===============================================');
    console.log('');
  }

  let closePromise: Promise<void> | null = null;
  const close = async (): Promise<void> => {
    if (closePromise) return closePromise;
    closePromise = (async () => {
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
    })();
    return closePromise;
  };

  return {
    httpServer,
    wss,
    roomManager,
    statsStore,
    port: activePort,
    addresses: info.addresses,
    urls: info.urls,
    publicUrl: configuredPublicUrl,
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
      let shuttingDown = false;
      const handleSignal = (signal: NodeJS.Signals) => {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log(`[server] Received ${signal}, flushing stats and shutting down...`);
        void server
          .close()
          .catch((err) => {
            console.error('[server] Error during shutdown:', err);
          })
          .finally(() => {
            process.exit(0);
          });
      };
      process.on('SIGINT', handleSignal);
      process.on('SIGTERM', handleSignal);
    })
    .catch((err) => {
      console.error('[server] Failed to start:', err);
      process.exit(1);
    });
}
