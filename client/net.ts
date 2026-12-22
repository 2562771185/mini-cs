import {
  clampPitch,
  normalizeYaw,
  stepPlayerPhysics,
  type BombSnapshot,
  type BuyableItem,
  type ClientMessage,
  type GameEvent,
  type GameMode,
  type GrenadeSnapshot,
  type InputPacket,
  type Loadout,
  type MapDef,
  type MapId,
  type MatchState,
  type PlayerPhysicsState,
  type PlayerSnapshot,
  type RadioCode,
  type RoomDetail,
  type RoomSummary,
  type ServerInfoResponse,
  type ServerMessage,
  type SmokeSnapshot,
  type StatsResponse,
  type Team,
  type Vec3,
  type WeaponId,
  type WeaponPreset,
} from '../shared/index';

export const DEFAULT_INTERP_DELAY_MS = 90;
export const MAX_EXTRAPOLATION_MS = 100;
export const MAX_SERVER_DT = 0.1;

const MAX_PENDING_INPUTS = 240;
const BUFFER_RETENTION_MS = 1200;
const SNAP_CORRECTION_THRESHOLD = 2.5;
const REMOTE_TELEPORT_THRESHOLD = 6.0;
const PING_INTERVAL_MS = 2000;

export interface PendingInput {
  packet: InputPacket;
  speedMult: number;
}

export interface ReconcileResult {
  state: PlayerPhysicsState;
  correctionDist: number;
  replayedCount: number;
}

export interface InterpolatedPlayerState {
  id: string;
  name: string;
  team: Team;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** Horizontal movement speed in m/s (for walk cycle animations). */
  speed: number;
  yaw: number;
  pitch: number;
  onGround: boolean;
  crouched: boolean;
  hp: number;
  armor: number;
  hasHelmet: boolean;
  alive: boolean;
  weaponId: WeaponId;
  scoped: boolean;
  reloading: boolean;
  hasPrimary?: boolean;
  hasC4: boolean;
  kills: number;
  deaths: number;
}

export interface InterpolatedGrenadeState {
  id: string;
  ownerId: string;
  team: Team;
  kind: 'he' | 'flash' | 'smoke';
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  fuseRemainingSec: number;
}

/** Shortest-arc angular interpolation in radians, safely crossing the +PI / -PI seam. */
export function lerpAngle(a: number, b: number, t: number): number {
  const twoPi = Math.PI * 2;
  let diff = (((b - a + Math.PI) % twoPi) + twoPi) % twoPi - Math.PI;
  if (diff <= -Math.PI) diff += twoPi;
  return normalizeYaw(a + diff * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clampDt(dt: number): number {
  if (!Number.isFinite(dt) || dt <= 0) return 0;
  return dt > MAX_SERVER_DT ? MAX_SERVER_DT : dt;
}

/**
 * Client-side prediction & authoritative server reconciliation for the local player.
 * Buffers unacknowledged InputPackets and replays them via `stepPlayerPhysics`
 * whenever an authoritative server snapshot arrives.
 */
export class LocalPredictor {
  private state: PlayerPhysicsState = {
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
  };
  private pendingInputs: PendingInput[] = [];
  private renderError: Vec3 = { x: 0, y: 0, z: 0 };
  private initialized = false;
  private lastAlive = false;

  reset(snapshot: PlayerSnapshot): void {
    this.state = {
      x: snapshot.x,
      y: snapshot.y,
      z: snapshot.z,
      vx: snapshot.vx,
      vy: snapshot.vy,
      vz: snapshot.vz,
      yaw: snapshot.yaw,
      pitch: snapshot.pitch,
      onGround: snapshot.onGround,
      crouched: snapshot.crouched,
    };
    this.pendingInputs = [];
    this.renderError = { x: 0, y: 0, z: 0 };
    this.initialized = true;
    this.lastAlive = snapshot.alive;
  }

  clear(): void {
    this.pendingInputs = [];
    this.renderError = { x: 0, y: 0, z: 0 };
    this.initialized = false;
    this.lastAlive = false;
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  getState(): PlayerPhysicsState {
    return { ...this.state };
  }

  getPendingCount(): number {
    return this.pendingInputs.length;
  }

  /** Smoothed visual position (predicted state + decaying reconciliation offset). */
  getRenderPosition(): Vec3 {
    return {
      x: this.state.x + this.renderError.x,
      y: this.state.y + this.renderError.y,
      z: this.state.z + this.renderError.z,
    };
  }

  getRenderErrorMagnitude(): number {
    return Math.hypot(this.renderError.x, this.renderError.y, this.renderError.z);
  }

  /** Smoothly decay visual reconciliation error every render frame. */
  decayRenderError(dt: number): void {
    if (dt <= 0) return;
    const factor = Math.exp(-16 * dt);
    this.renderError.x *= factor;
    this.renderError.y *= factor;
    this.renderError.z *= factor;
    if (Math.hypot(this.renderError.x, this.renderError.y, this.renderError.z) < 1e-4) {
      this.renderError.x = 0;
      this.renderError.y = 0;
      this.renderError.z = 0;
    }
  }

  /** Apply a local input step immediately and queue it for server reconciliation. */
  predictStep(packet: InputPacket, map: MapDef, speedMult = 1.0): PlayerPhysicsState {
    const dt = clampDt(packet.dt);
    const normalizedPacket: InputPacket = { ...packet, dt };

    this.state = stepPlayerPhysics(
      this.state,
      {
        forward: normalizedPacket.forward,
        right: normalizedPacket.right,
        jump: normalizedPacket.jump,
        crouch: normalizedPacket.crouch,
        walk: normalizedPacket.walk,
        yaw: normalizedPacket.yaw,
        pitch: normalizedPacket.pitch,
        speedMult,
      },
      dt,
      map,
    );

    this.pendingInputs.push({ packet: normalizedPacket, speedMult });
    if (this.pendingInputs.length > MAX_PENDING_INPUTS) {
      this.pendingInputs.splice(0, this.pendingInputs.length - MAX_PENDING_INPUTS);
    }

    return { ...this.state };
  }

  /**
   * Reconcile predicted state against an authoritative server snapshot:
   * 1. Drop acknowledged inputs (seq <= lastProcessedInputSeq).
   * 2. Rewind to authoritative server state.
   * 3. Replay all unacknowledged inputs through `stepPlayerPhysics`.
   * 4. Smooth tiny discrepancies via `renderError` (or snap on large teleports/respawns).
   */
  reconcile(serverSnap: PlayerSnapshot, map: MapDef): ReconcileResult {
    if (!this.initialized || !serverSnap.alive || !this.lastAlive) {
      this.reset(serverSnap);
      return { state: this.getState(), correctionDist: 0, replayedCount: 0 };
    }

    const prevVisual = this.getRenderPosition();
    const localYaw = this.state.yaw;
    const localPitch = this.state.pitch;

    // Keep only inputs newer than what the server has already processed
    const ackSeq = serverSnap.lastProcessedInputSeq;
    let firstUnacked = 0;
    while (
      firstUnacked < this.pendingInputs.length &&
      this.pendingInputs[firstUnacked].packet.seq <= ackSeq
    ) {
      firstUnacked++;
    }
    if (firstUnacked > 0) {
      this.pendingInputs.splice(0, firstUnacked);
    }

    let replayed: PlayerPhysicsState = {
      x: serverSnap.x,
      y: serverSnap.y,
      z: serverSnap.z,
      vx: serverSnap.vx,
      vy: serverSnap.vy,
      vz: serverSnap.vz,
      yaw: serverSnap.yaw,
      pitch: serverSnap.pitch,
      onGround: serverSnap.onGround,
      crouched: serverSnap.crouched,
    };

    for (let i = 0; i < this.pendingInputs.length; i++) {
      const { packet, speedMult } = this.pendingInputs[i];
      replayed = stepPlayerPhysics(
        replayed,
        {
          forward: packet.forward,
          right: packet.right,
          jump: packet.jump,
          crouch: packet.crouch,
          walk: packet.walk,
          yaw: packet.yaw,
          pitch: packet.pitch,
          speedMult,
        },
        clampDt(packet.dt),
        map,
      );
    }

    // Preserve local mouse look so camera never snaps backward to an older server tick
    replayed.yaw = localYaw;
    replayed.pitch = localPitch;

    const dx = prevVisual.x - replayed.x;
    const dy = prevVisual.y - replayed.y;
    const dz = prevVisual.z - replayed.z;
    const correctionDist = Math.hypot(dx, dy, dz);

    if (correctionDist >= SNAP_CORRECTION_THRESHOLD) {
      // Respawn / teleport: snap cleanly
      this.renderError = { x: 0, y: 0, z: 0 };
    } else if (correctionDist > 0.002) {
      this.renderError = { x: dx, y: dy, z: dz };
    } else {
      this.renderError = { x: 0, y: 0, z: 0 };
    }

    this.state = replayed;

    return {
      state: this.getState(),
      correctionDist,
      replayedCount: this.pendingInputs.length,
    };
  }
}

interface BufferedWorldSnapshot {
  timeMs: number;
  players: Map<string, PlayerSnapshot>;
  grenades: Map<string, GrenadeSnapshot>;
}

/**
 * Buffers world snapshots and interpolates remote players (position, shortest-arc yaw,
 * pitch, speed, crouch/alive state) and flying grenades at `renderTimeMs = now - interpDelayMs`.
 */
export class SnapshotInterpolator {
  private buffer: BufferedWorldSnapshot[] = [];
  private interpDelayMs: number;

  constructor(interpDelayMs = DEFAULT_INTERP_DELAY_MS) {
    this.interpDelayMs = interpDelayMs;
  }

  setInterpDelayMs(delayMs: number): void {
    this.interpDelayMs = Math.max(0, delayMs);
  }

  getInterpDelayMs(): number {
    return this.interpDelayMs;
  }

  clear(): void {
    this.buffer = [];
  }

  pushSnapshot(
    timeMs: number,
    players: readonly PlayerSnapshot[],
    grenades: readonly GrenadeSnapshot[],
  ): void {
    const playerMap = new Map<string, PlayerSnapshot>();
    for (let i = 0; i < players.length; i++) {
      playerMap.set(players[i].id, players[i]);
    }
    const grenadeMap = new Map<string, GrenadeSnapshot>();
    for (let i = 0; i < grenades.length; i++) {
      grenadeMap.set(grenades[i].id, grenades[i]);
    }

    // Ignore out-of-order stale snapshots
    if (this.buffer.length > 0 && timeMs < this.buffer[this.buffer.length - 1].timeMs) {
      return;
    }

    if (this.buffer.length > 0 && timeMs === this.buffer[this.buffer.length - 1].timeMs) {
      this.buffer[this.buffer.length - 1] = { timeMs, players: playerMap, grenades: grenadeMap };
    } else {
      this.buffer.push({ timeMs, players: playerMap, grenades: grenadeMap });
    }

    // Prune old snapshots while always retaining at least the newest 2
    const cutoff = timeMs - BUFFER_RETENTION_MS;
    while (this.buffer.length > 2 && this.buffer[1].timeMs < cutoff) {
      this.buffer.shift();
    }
  }

  getLatestTimeMs(): number | null {
    return this.buffer.length > 0 ? this.buffer[this.buffer.length - 1].timeMs : null;
  }

  /** Sample interpolated remote player states at `renderTimeMs` (already offset by interp delay). */
  samplePlayersAt(renderTimeMs: number, excludeId?: string): InterpolatedPlayerState[] {
    if (this.buffer.length === 0) return [];

    const pair = this.findBracketingPair(renderTimeMs);
    const result: InterpolatedPlayerState[] = [];

    if (pair.kind === 'interpolate') {
      const { prev, next, alpha, spanSec } = pair;
      for (const [id, pNext] of next.players) {
        if (id === excludeId) continue;
        const pPrev = prev.players.get(id);
        if (!pPrev) {
          result.push(this.snapshotToInterpolatedPlayer(pNext, 0));
          continue;
        }

        const jumpDist = Math.hypot(pNext.x - pPrev.x, pNext.y - pPrev.y, pNext.z - pPrev.z);
        const respawned = !pPrev.alive && pNext.alive;

        if (respawned || jumpDist >= REMOTE_TELEPORT_THRESHOLD) {
          result.push(this.snapshotToInterpolatedPlayer(pNext, 0));
          continue;
        }

        const x = lerp(pPrev.x, pNext.x, alpha);
        const y = lerp(pPrev.y, pNext.y, alpha);
        const z = lerp(pPrev.z, pNext.z, alpha);
        const vx = lerp(pPrev.vx, pNext.vx, alpha);
        const vy = lerp(pPrev.vy, pNext.vy, alpha);
        const vz = lerp(pPrev.vz, pNext.vz, alpha);
        const estimatedHorizSpeed =
          spanSec > 1e-4 ? Math.hypot(pNext.x - pPrev.x, pNext.z - pPrev.z) / spanSec : 0;
        const velHorizSpeed = Math.hypot(vx, vz);
        const speed = pNext.alive ? Math.max(estimatedHorizSpeed, velHorizSpeed) : 0;

        result.push({
          id: pNext.id,
          name: pNext.name,
          team: pNext.team,
          x,
          y,
          z,
          vx,
          vy,
          vz,
          speed,
          yaw: lerpAngle(pPrev.yaw, pNext.yaw, alpha),
          pitch: clampPitch(lerp(pPrev.pitch, pNext.pitch, alpha)),
          onGround: alpha < 0.5 ? pPrev.onGround : pNext.onGround,
          crouched: alpha < 0.5 ? pPrev.crouched : pNext.crouched,
          hp: pNext.hp,
          armor: pNext.armor,
          hasHelmet: pNext.hasHelmet,
          alive: pNext.alive,
          weaponId: pNext.weaponId,
          scoped: pNext.scoped,
          reloading: pNext.reloading,
          hasPrimary: pNext.hasPrimary,
          hasC4: pNext.hasC4,
          kills: pNext.kills,
          deaths: pNext.deaths,
        });
      }
      return result;
    }

    // Clamp or bounded extrapolation
    const { snap, extrapSec } = pair;
    for (const [id, p] of snap.players) {
      if (id === excludeId) continue;
      result.push(this.snapshotToInterpolatedPlayer(p, p.alive ? extrapSec : 0));
    }
    return result;
  }

  /** Sample interpolated grenade positions at `renderTimeMs` (already offset by interp delay). */
  sampleGrenadesAt(renderTimeMs: number): InterpolatedGrenadeState[] {
    if (this.buffer.length === 0) return [];

    const pair = this.findBracketingPair(renderTimeMs);
    const result: InterpolatedGrenadeState[] = [];

    if (pair.kind === 'interpolate') {
      const { prev, next, alpha } = pair;
      for (const [id, gNext] of next.grenades) {
        const gPrev = prev.grenades.get(id);
        if (!gPrev) {
          result.push({ ...gNext });
          continue;
        }
        result.push({
          id: gNext.id,
          ownerId: gNext.ownerId,
          team: gNext.team,
          kind: gNext.kind,
          x: lerp(gPrev.x, gNext.x, alpha),
          y: lerp(gPrev.y, gNext.y, alpha),
          z: lerp(gPrev.z, gNext.z, alpha),
          vx: lerp(gPrev.vx, gNext.vx, alpha),
          vy: lerp(gPrev.vy, gNext.vy, alpha),
          vz: lerp(gPrev.vz, gNext.vz, alpha),
          fuseRemainingSec: Math.max(0, lerp(gPrev.fuseRemainingSec, gNext.fuseRemainingSec, alpha)),
        });
      }
      return result;
    }

    const { snap, extrapSec } = pair;
    for (const g of snap.grenades.values()) {
      result.push({
        ...g,
        x: g.x + g.vx * extrapSec,
        y: Math.max(0.12, g.y + g.vy * extrapSec),
        z: g.z + g.vz * extrapSec,
        fuseRemainingSec: Math.max(0, g.fuseRemainingSec - extrapSec),
      });
    }
    return result;
  }

  /** Convenience helper using current server clock estimate minus `interpDelayMs`. */
  samplePlayers(nowServerTimeMs: number, excludeId?: string): InterpolatedPlayerState[] {
    return this.samplePlayersAt(nowServerTimeMs - this.interpDelayMs, excludeId);
  }

  /** Convenience helper using current server clock estimate minus `interpDelayMs`. */
  sampleGrenades(nowServerTimeMs: number): InterpolatedGrenadeState[] {
    return this.sampleGrenadesAt(nowServerTimeMs - this.interpDelayMs);
  }

  private snapshotToInterpolatedPlayer(
    p: PlayerSnapshot,
    extrapSec: number,
  ): InterpolatedPlayerState {
    const x = p.x + p.vx * extrapSec;
    const y = p.y + (p.onGround ? 0 : p.vy * extrapSec);
    const z = p.z + p.vz * extrapSec;
    return {
      id: p.id,
      name: p.name,
      team: p.team,
      x,
      y,
      z,
      vx: p.vx,
      vy: p.vy,
      vz: p.vz,
      speed: p.alive ? Math.hypot(p.vx, p.vz) : 0,
      yaw: p.yaw,
      pitch: clampPitch(p.pitch),
      onGround: p.onGround,
      crouched: p.crouched,
      hp: p.hp,
      armor: p.armor,
      hasHelmet: p.hasHelmet,
      alive: p.alive,
      weaponId: p.weaponId,
      scoped: p.scoped,
      reloading: p.reloading,
      hasPrimary: p.hasPrimary,
      hasC4: p.hasC4,
      kills: p.kills,
      deaths: p.deaths,
    };
  }

  private findBracketingPair(
    renderTimeMs: number,
  ):
    | {
        kind: 'interpolate';
        prev: BufferedWorldSnapshot;
        next: BufferedWorldSnapshot;
        alpha: number;
        spanSec: number;
      }
    | {
        kind: 'single';
        snap: BufferedWorldSnapshot;
        extrapSec: number;
      } {
    const first = this.buffer[0];
    const last = this.buffer[this.buffer.length - 1];

    if (renderTimeMs <= first.timeMs) {
      return { kind: 'single', snap: first, extrapSec: 0 };
    }

    if (renderTimeMs >= last.timeMs) {
      const extrapMs = Math.min(renderTimeMs - last.timeMs, MAX_EXTRAPOLATION_MS);
      return { kind: 'single', snap: last, extrapSec: extrapMs / 1000 };
    }

    for (let i = this.buffer.length - 2; i >= 0; i--) {
      const prev = this.buffer[i];
      const next = this.buffer[i + 1];
      if (renderTimeMs >= prev.timeMs && renderTimeMs <= next.timeMs) {
        const spanMs = next.timeMs - prev.timeMs;
        const alpha = spanMs > 0 ? (renderTimeMs - prev.timeMs) / spanMs : 1;
        return {
          kind: 'interpolate',
          prev,
          next,
          alpha: Math.max(0, Math.min(1, alpha)),
          spanSec: spanMs / 1000,
        };
      }
    }

    return { kind: 'single', snap: last, extrapSec: 0 };
  }
}

export interface CreateRoomParams {
  name: string;
  mapId: MapId;
  mode: GameMode;
  weaponPreset?: WeaponPreset;
  maxPlayers: number;
  scoreLimit: number;
  timeLimitSec: number;
  playerName: string;
}

export interface UpdateRoomSettingsParams {
  name?: string;
  mapId?: MapId;
  mode?: GameMode;
  weaponPreset?: WeaponPreset;
  scoreLimit?: number;
  timeLimitSec?: number;
}

export interface NetClientCallbacks {
  onConnect?: () => void;
  onDisconnect?: (reason?: string) => void;
  onWelcome?: (clientId: string, serverTime: number) => void;
  onError?: (code: string, message: string) => void;
  onRoomList?: (rooms: RoomSummary[]) => void;
  onRoomJoined?: (room: RoomDetail, selfId: string) => void;
  onRoomUpdated?: (room: RoomDetail) => void;
  onRoomLeft?: () => void;
  onMatchState?: (match: MatchState) => void;
  onSnapshot?: (msg: Extract<ServerMessage, { type: 'snapshot' }>) => void;
  onGameEvent?: (event: GameEvent) => void;
  onChat?: (msg: Extract<ServerMessage, { type: 'chat' }>) => void;
  onPingUpdate?: (rttMs: number) => void;
}

/**
 * Browser WebSocket client with `/api/info` discovery, periodic RTT ping/pong,
 * auto-reconnect, integrated LocalPredictor, and SnapshotInterpolator.
 */
export class NetClient {
  readonly predictor = new LocalPredictor();
  readonly interpolator: SnapshotInterpolator;

  private callbacks: NetClientCallbacks;
  private ws: WebSocket | null = null;
  private wsUrl: string | null = null;
  private clientId: string | null = null;
  private connected = false;
  private manualDisconnect = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  private rttMs = 0;
  private hasClockSync = false;
  private serverClockOffsetMs = 0;
  private latestSmokes: SmokeSnapshot[] = [];
  private latestBomb: BombSnapshot | null = null;

  constructor(callbacks: NetClientCallbacks = {}, interpDelayMs = DEFAULT_INTERP_DELAY_MS) {
    this.callbacks = callbacks;
    this.interpolator = new SnapshotInterpolator(interpDelayMs);
  }

  setCallbacks(callbacks: NetClientCallbacks): void {
    this.callbacks = callbacks;
  }

  getClientId(): string | null {
    return this.clientId;
  }

  getRttMs(): number {
    return this.rttMs;
  }

  isConnected(): boolean {
    return this.connected && this.ws?.readyState === WebSocket.OPEN;
  }

  /** Estimated current server timestamp in ms (synced via welcome/pong/snapshot). */
  getEstimatedServerTimeMs(localNowMs = performance.now()): number {
    if (!this.hasClockSync) {
      return this.interpolator.getLatestTimeMs() ?? Date.now();
    }
    return localNowMs + this.serverClockOffsetMs;
  }

  /** Sample interpolated remote players at current estimated server time minus interp delay. */
  getRemotePlayers(localNowMs = performance.now()): InterpolatedPlayerState[] {
    return this.interpolator.samplePlayers(
      this.getEstimatedServerTimeMs(localNowMs),
      this.clientId ?? undefined,
    );
  }

  /** Sample interpolated grenades at current estimated server time minus interp delay. */
  getInterpolatedGrenades(localNowMs = performance.now()): InterpolatedGrenadeState[] {
    return this.interpolator.sampleGrenades(this.getEstimatedServerTimeMs(localNowMs));
  }

  getLatestSmokes(): SmokeSnapshot[] {
    return this.latestSmokes;
  }

  getLatestBomb(): BombSnapshot | null {
    return this.latestBomb;
  }

  /** Fetch LAN server URLs and room/player counts from `/api/info`. */
  async fetchServerInfo(baseUrl = ''): Promise<ServerInfoResponse> {
    const res = await fetch(`${baseUrl}/api/info`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch /api/info: HTTP ${res.status}`);
    }
    return (await res.json()) as ServerInfoResponse;
  }

  /** Fetch persisted LAN player leaderboard from `/api/stats`. */
  async fetchStats(limit?: number, baseUrl = ''): Promise<StatsResponse> {
    const query =
      typeof limit === 'number' && Number.isFinite(limit) && limit > 0
        ? `?limit=${Math.floor(limit)}`
        : '';
    const res = await fetch(`${baseUrl}/api/stats${query}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch /api/stats: HTTP ${res.status}`);
    }
    return (await res.json()) as StatsResponse;
  }

  connect(url?: string): void {
    this.manualDisconnect = false;
    this.clearReconnectTimer();

    if (url) {
      this.wsUrl = url;
    } else if (!this.wsUrl && typeof window !== 'undefined') {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      this.wsUrl = `${proto}//${window.location.host}/ws`;
    }

    if (!this.wsUrl) {
      throw new Error('WebSocket URL is required outside browser environments');
    }

    this.closeSocketOnly();

    const ws = new WebSocket(this.wsUrl);
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      this.connected = true;
      this.reconnectAttempts = 0;
      this.startPingLoop();
      this.sendPing();
      this.callbacks.onConnect?.();
    });

    ws.addEventListener('message', (ev) => {
      if (this.ws !== ws) return;
      if (typeof ev.data !== 'string') return;
      let msg: ServerMessage;
      try {
        msg = JSON.parse(ev.data) as ServerMessage;
      } catch {
        return;
      }
      this.handleMessage(msg);
    });

    ws.addEventListener('close', (ev) => {
      if (this.ws !== ws) return;
      const wasConnected = this.connected;
      this.connected = false;
      this.stopPingLoop();
      if (wasConnected || this.reconnectAttempts === 0) {
        this.callbacks.onDisconnect?.(ev.reason || undefined);
      }
      if (!this.manualDisconnect) {
        this.scheduleReconnect();
      }
    });

    ws.addEventListener('error', () => {
      // Close event handles cleanup & reconnect scheduling
    });
  }

  disconnect(): void {
    this.manualDisconnect = true;
    this.clearReconnectTimer();
    this.stopPingLoop();
    this.closeSocketOnly();
    this.connected = false;
    this.predictor.clear();
    this.interpolator.clear();
    this.latestSmokes = [];
    this.latestBomb = null;
  }

  dispose(): void {
    this.disconnect();
  }

  send(msg: ClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  setName(name: string): boolean {
    return this.send({ type: 'set_name', name });
  }

  listRooms(): boolean {
    return this.send({ type: 'list_rooms' });
  }

  createRoom(params: CreateRoomParams): boolean {
    return this.send({ type: 'create_room', ...params });
  }

  joinRoom(roomId: string, playerName: string, team?: Team): boolean {
    return this.send({ type: 'join_room', roomId, playerName, team });
  }

  leaveRoom(): boolean {
    this.predictor.clear();
    this.interpolator.clear();
    this.latestSmokes = [];
    this.latestBomb = null;
    return this.send({ type: 'leave_room' });
  }

  selectTeam(team: Team): boolean {
    return this.send({ type: 'select_team', team });
  }

  selectLoadout(loadout: Loadout): boolean {
    return this.send({ type: 'select_loadout', loadout });
  }

  buyItem(item: BuyableItem): boolean {
    return this.send({ type: 'buy_item', item });
  }

  updateRoomSettings(settings: UpdateRoomSettingsParams): boolean {
    return this.send({ type: 'update_room_settings', ...settings });
  }

  kickPlayer(targetId: string): boolean {
    return this.send({ type: 'kick_player', targetId });
  }

  sendRadio(code: RadioCode): boolean {
    return this.send({ type: 'radio', code });
  }

  spectateTarget(targetId: string | 'next' | 'prev' | null): boolean {
    return this.send({ type: 'spectate_target', targetId });
  }

  startMatch(): boolean {
    return this.send({ type: 'start_match' });
  }

  restartMatch(): boolean {
    return this.send({ type: 'restart_match' });
  }

  sendInput(packet: InputPacket): boolean {
    return this.send({ type: 'input', packet });
  }

  sendChat(text: string): boolean {
    return this.send({ type: 'chat', text });
  }

  private handleMessage(msg: ServerMessage): void {
    const localNow = performance.now();

    switch (msg.type) {
      case 'welcome':
        this.clientId = msg.clientId;
        this.syncServerClock(msg.serverTime, localNow);
        this.callbacks.onWelcome?.(msg.clientId, msg.serverTime);
        break;

      case 'pong': {
        const rtt = Math.max(0, localNow - msg.clientTime);
        this.rttMs = this.rttMs === 0 ? Math.round(rtt) : Math.round(this.rttMs * 0.7 + rtt * 0.3);
        this.syncServerClock(msg.serverTime + rtt * 0.5, localNow);
        this.callbacks.onPingUpdate?.(this.rttMs);
        break;
      }

      case 'error':
        this.callbacks.onError?.(msg.code, msg.message);
        break;

      case 'room_list':
        this.callbacks.onRoomList?.(msg.rooms);
        break;

      case 'room_joined':
        this.clientId = msg.selfId;
        this.predictor.clear();
        this.interpolator.clear();
        this.latestSmokes = [];
        this.latestBomb = null;
        this.callbacks.onRoomJoined?.(msg.room, msg.selfId);
        break;

      case 'room_updated':
        this.callbacks.onRoomUpdated?.(msg.room);
        break;

      case 'room_left':
        this.predictor.clear();
        this.interpolator.clear();
        this.latestSmokes = [];
        this.latestBomb = null;
        this.callbacks.onRoomLeft?.();
        break;

      case 'match_state':
        this.callbacks.onMatchState?.(msg.match);
        break;

      case 'snapshot':
        this.syncServerClock(msg.serverTime, localNow, 0.15);
        this.interpolator.pushSnapshot(msg.serverTime, msg.players, msg.grenades);
        this.latestSmokes = msg.smokes ?? [];
        this.latestBomb = msg.bomb ?? null;
        this.callbacks.onSnapshot?.(msg);
        break;

      case 'game_event':
        this.callbacks.onGameEvent?.(msg.event);
        break;

      case 'chat':
        this.callbacks.onChat?.(msg);
        break;
    }
  }

  private syncServerClock(estimatedServerNowMs: number, localNowMs: number, blend = 0.25): void {
    const sampleOffset = estimatedServerNowMs - localNowMs;
    if (!this.hasClockSync || Math.abs(sampleOffset - this.serverClockOffsetMs) > 400) {
      this.serverClockOffsetMs = sampleOffset;
      this.hasClockSync = true;
    } else {
      this.serverClockOffsetMs = lerp(this.serverClockOffsetMs, sampleOffset, blend);
    }
  }

  private sendPing(): void {
    this.send({ type: 'ping', clientTime: performance.now() });
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    this.pingTimer = setInterval(() => {
      this.sendPing();
    }, PING_INTERVAL_MS);
  }

  private stopPingLoop(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const delayMs = Math.min(5000, 1000 * Math.pow(1.5, this.reconnectAttempts));
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => {
      if (!this.manualDisconnect) {
        this.connect();
      }
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private closeSocketOnly(): void {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
  }
}
