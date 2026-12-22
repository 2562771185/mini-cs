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
const CLOCK_SAMPLE_WINDOW = 8;
const CLOCK_MAX_SLEW_RATE = 0.05;
const CLOCK_FORWARD_JUMP_THRESHOLD_MS = 1500;

function copyPhysicsState(src: PlayerPhysicsState, dst: PlayerPhysicsState): void {
  dst.x = src.x;
  dst.y = src.y;
  dst.z = src.z;
  dst.vx = src.vx;
  dst.vy = src.vy;
  dst.vz = src.vz;
  dst.yaw = src.yaw;
  dst.pitch = src.pitch;
  dst.onGround = src.onGround;
  dst.crouched = src.crouched;
}

interface ClockOffsetSample {
  rttMs: number;
  offsetMs: number;
}

/**
 * Pong-only monotonic server clock estimator:
 * - Tracks a sliding window of recent `pong` samples and selects the minimum-RTT
 *   sample to minimize asymmetric queueing delay.
 * - Slews the rendered server timestamp smoothly within +/-5% of elapsed local time
 *   toward the target offset and guarantees strictly monotonic forward progress.
 */
export class MonotonicServerClock {
  private readonly samples: ClockOffsetSample[] = [];
  private initialized = false;
  private targetOffsetMs = 0;
  private lastLocalMs = 0;
  private lastRenderServerMs = 0;

  reset(): void {
    this.samples.length = 0;
    this.initialized = false;
    this.targetOffsetMs = 0;
    this.lastLocalMs = 0;
    this.lastRenderServerMs = 0;
  }

  isSynced(): boolean {
    return this.initialized;
  }

  getTargetOffsetMs(): number {
    return this.targetOffsetMs;
  }

  /** Seed initial clock estimate from `welcome` before the first `pong` arrives. */
  seed(serverTimeMs: number, localNowMs: number): void {
    if (this.initialized) return;
    this.targetOffsetMs = serverTimeMs - localNowMs;
    this.lastLocalMs = localNowMs;
    this.lastRenderServerMs = serverTimeMs;
    this.initialized = true;
  }

  /** Record a `pong` RTT sample and update target offset using the min-RTT window filter. */
  onPong(serverTimeMs: number, clientSendMs: number, localReceiveMs: number): number {
    const rttMs = Math.max(0, localReceiveMs - clientSendMs);
    const offsetMs = serverTimeMs + rttMs * 0.5 - localReceiveMs;

    this.samples.push({ rttMs, offsetMs });
    if (this.samples.length > CLOCK_SAMPLE_WINDOW) {
      this.samples.shift();
    }

    let best = this.samples[0];
    for (let i = 1; i < this.samples.length; i++) {
      if (this.samples[i].rttMs < best.rttMs) {
        best = this.samples[i];
      }
    }
    this.targetOffsetMs = best.offsetMs;

    if (!this.initialized) {
      this.lastLocalMs = localReceiveMs;
      this.lastRenderServerMs = localReceiveMs + this.targetOffsetMs;
      this.initialized = true;
    }

    return rttMs;
  }

  /**
   * Sample the monotonically advancing estimated server time at `localNowMs`.
   * Returns `null` before the clock has been seeded or synced by `pong`.
   */
  sample(localNowMs: number): number | null {
    if (!this.initialized) return null;

    const dtMs = Math.max(0, localNowMs - this.lastLocalMs);
    if (localNowMs > this.lastLocalMs) {
      this.lastLocalMs = localNowMs;
    }
    if (dtMs === 0) {
      return this.lastRenderServerMs;
    }

    const targetServerMs = localNowMs + this.targetOffsetMs;
    const nominalNext = this.lastRenderServerMs + dtMs;
    const errMs = targetServerMs - nominalNext;

    let nextMs: number;
    if (errMs > CLOCK_FORWARD_JUMP_THRESHOLD_MS) {
      // Recover immediately after long background tab suspension (forward only)
      nextMs = targetServerMs;
    } else {
      const maxSlew = dtMs * CLOCK_MAX_SLEW_RATE;
      const adjustment = Math.max(-maxSlew, Math.min(maxSlew, errMs));
      nextMs = nominalNext + adjustment;
    }

    if (nextMs > this.lastRenderServerMs) {
      this.lastRenderServerMs = nextMs;
    }
    return this.lastRenderServerMs;
  }
}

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
  private prevState: PlayerPhysicsState = {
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
    copyPhysicsState(this.state, this.prevState);
    this.pendingInputs = [];
    this.renderError.x = 0;
    this.renderError.y = 0;
    this.renderError.z = 0;
    this.initialized = true;
    this.lastAlive = snapshot.alive;
  }

  clear(): void {
    this.pendingInputs = [];
    this.renderError.x = 0;
    this.renderError.y = 0;
    this.renderError.z = 0;
    this.initialized = false;
    this.lastAlive = false;
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  getState(): PlayerPhysicsState {
    return { ...this.state };
  }

  /** Zero-allocation readonly view of the latest predicted state. */
  getStateRef(): Readonly<PlayerPhysicsState> {
    return this.state;
  }

  getPendingCount(): number {
    return this.pendingInputs.length;
  }

  /** Smoothed visual position (predicted state + decaying reconciliation offset). */
  getRenderPosition(out?: Vec3): Vec3 {
    const x = this.state.x + this.renderError.x;
    const y = this.state.y + this.renderError.y;
    const z = this.state.z + this.renderError.z;
    if (out) {
      out.x = x;
      out.y = y;
      out.z = z;
      return out;
    }
    return { x, y, z };
  }

  /**
   * Fixed-timestep interpolated render position:
   * `lerp(prevState, state, clamp(alpha, 0, 1)) + renderError`.
   * Optionally writes into `out` to avoid per-frame allocations.
   */
  getInterpolatedPosition(alpha: number, out?: Vec3): Vec3 {
    const t = alpha <= 0 ? 0 : alpha >= 1 ? 1 : alpha;
    const x = this.prevState.x + (this.state.x - this.prevState.x) * t + this.renderError.x;
    const y = this.prevState.y + (this.state.y - this.prevState.y) * t + this.renderError.y;
    const z = this.prevState.z + (this.state.z - this.prevState.z) * t + this.renderError.z;
    if (out) {
      out.x = x;
      out.y = y;
      out.z = z;
      return out;
    }
    return { x, y, z };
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

    copyPhysicsState(this.state, this.prevState);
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
   * 4. Smooth tiny discrepancies via `renderError` and shift `prevState` by `(replayed - oldState)`
   *    so sub-tick interpolation remains continuous (or snap cleanly on teleports/respawns).
   */
  reconcile(serverSnap: PlayerSnapshot, map: MapDef): ReconcileResult {
    if (!this.initialized || !serverSnap.alive || !this.lastAlive) {
      this.reset(serverSnap);
      return { state: this.getState(), correctionDist: 0, replayedCount: 0 };
    }

    const oldStateX = this.state.x;
    const oldStateY = this.state.y;
    const oldStateZ = this.state.z;
    const prevVisualX = oldStateX + this.renderError.x;
    const prevVisualY = oldStateY + this.renderError.y;
    const prevVisualZ = oldStateZ + this.renderError.z;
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

    const dx = prevVisualX - replayed.x;
    const dy = prevVisualY - replayed.y;
    const dz = prevVisualZ - replayed.z;
    const correctionDist = Math.hypot(dx, dy, dz);

    if (correctionDist >= SNAP_CORRECTION_THRESHOLD) {
      // Respawn / teleport: snap both state and prevState cleanly
      this.renderError.x = 0;
      this.renderError.y = 0;
      this.renderError.z = 0;
      copyPhysicsState(replayed, this.prevState);
    } else {
      if (correctionDist > 0.002) {
        this.renderError.x = dx;
        this.renderError.y = dy;
        this.renderError.z = dz;
      } else {
        this.renderError.x = 0;
        this.renderError.y = 0;
        this.renderError.z = 0;
      }
      // Shift prevState by the same correction delta to preserve sub-tick stride continuity
      this.prevState.x += replayed.x - oldStateX;
      this.prevState.y += replayed.y - oldStateY;
      this.prevState.z += replayed.z - oldStateZ;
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
  private readonly playerPool: InterpolatedPlayerState[] = [];
  private readonly playerResult: InterpolatedPlayerState[] = [];
  private readonly grenadePool: InterpolatedGrenadeState[] = [];
  private readonly grenadeResult: InterpolatedGrenadeState[] = [];
  private readonly bracketScratch: {
    kind: 'interpolate' | 'single';
    prev: BufferedWorldSnapshot | null;
    next: BufferedWorldSnapshot | null;
    snap: BufferedWorldSnapshot | null;
    alpha: number;
    spanSec: number;
    extrapSec: number;
  } = {
    kind: 'single',
    prev: null,
    next: null,
    snap: null,
    alpha: 0,
    spanSec: 0,
    extrapSec: 0,
  };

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
    this.buffer.length = 0;
    this.playerResult.length = 0;
    this.grenadeResult.length = 0;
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
    this.playerResult.length = 0;
    if (this.buffer.length === 0) return this.playerResult;

    const pair = this.findBracketingPair(renderTimeMs);
    let poolIdx = 0;

    if (pair.kind === 'interpolate' && pair.prev && pair.next) {
      const { prev, next, alpha, spanSec } = pair;
      for (const [id, pNext] of next.players) {
        if (id === excludeId) continue;
        const pPrev = prev.players.get(id);
        const out = this.acquirePlayerSlot(poolIdx++);
        if (!pPrev) {
          this.writeInterpolatedPlayer(out, pNext, 0);
          this.playerResult.push(out);
          continue;
        }

        const jumpDist = Math.hypot(pNext.x - pPrev.x, pNext.y - pPrev.y, pNext.z - pPrev.z);
        const respawned = !pPrev.alive && pNext.alive;

        if (respawned || jumpDist >= REMOTE_TELEPORT_THRESHOLD) {
          this.writeInterpolatedPlayer(out, pNext, 0);
          this.playerResult.push(out);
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

        out.id = pNext.id;
        out.name = pNext.name;
        out.team = pNext.team;
        out.x = x;
        out.y = y;
        out.z = z;
        out.vx = vx;
        out.vy = vy;
        out.vz = vz;
        out.speed = speed;
        out.yaw = lerpAngle(pPrev.yaw, pNext.yaw, alpha);
        out.pitch = clampPitch(lerp(pPrev.pitch, pNext.pitch, alpha));
        out.onGround = alpha < 0.5 ? pPrev.onGround : pNext.onGround;
        out.crouched = alpha < 0.5 ? pPrev.crouched : pNext.crouched;
        out.hp = pNext.hp;
        out.armor = pNext.armor;
        out.hasHelmet = pNext.hasHelmet;
        out.alive = pNext.alive;
        out.weaponId = pNext.weaponId;
        out.scoped = pNext.scoped;
        out.reloading = pNext.reloading;
        out.hasPrimary = pNext.hasPrimary;
        out.hasC4 = pNext.hasC4;
        out.kills = pNext.kills;
        out.deaths = pNext.deaths;
        this.playerResult.push(out);
      }
      return this.playerResult;
    }

    // Clamp or bounded extrapolation
    const snap = pair.snap;
    if (!snap) return this.playerResult;
    const extrapSec = pair.extrapSec;
    for (const [id, p] of snap.players) {
      if (id === excludeId) continue;
      const out = this.acquirePlayerSlot(poolIdx++);
      this.writeInterpolatedPlayer(out, p, p.alive ? extrapSec : 0);
      this.playerResult.push(out);
    }
    return this.playerResult;
  }

  /** Sample interpolated grenade positions at `renderTimeMs` (already offset by interp delay). */
  sampleGrenadesAt(renderTimeMs: number): InterpolatedGrenadeState[] {
    this.grenadeResult.length = 0;
    if (this.buffer.length === 0) return this.grenadeResult;

    const pair = this.findBracketingPair(renderTimeMs);
    let poolIdx = 0;

    if (pair.kind === 'interpolate' && pair.prev && pair.next) {
      const { prev, next, alpha } = pair;
      for (const [id, gNext] of next.grenades) {
        const out = this.acquireGrenadeSlot(poolIdx++);
        const gPrev = prev.grenades.get(id);
        out.id = gNext.id;
        out.ownerId = gNext.ownerId;
        out.team = gNext.team;
        out.kind = gNext.kind;
        if (!gPrev) {
          out.x = gNext.x;
          out.y = gNext.y;
          out.z = gNext.z;
          out.vx = gNext.vx;
          out.vy = gNext.vy;
          out.vz = gNext.vz;
          out.fuseRemainingSec = gNext.fuseRemainingSec;
        } else {
          out.x = lerp(gPrev.x, gNext.x, alpha);
          out.y = lerp(gPrev.y, gNext.y, alpha);
          out.z = lerp(gPrev.z, gNext.z, alpha);
          out.vx = lerp(gPrev.vx, gNext.vx, alpha);
          out.vy = lerp(gPrev.vy, gNext.vy, alpha);
          out.vz = lerp(gPrev.vz, gNext.vz, alpha);
          out.fuseRemainingSec = Math.max(
            0,
            lerp(gPrev.fuseRemainingSec, gNext.fuseRemainingSec, alpha),
          );
        }
        this.grenadeResult.push(out);
      }
      return this.grenadeResult;
    }

    const snap = pair.snap;
    if (!snap) return this.grenadeResult;
    const extrapSec = pair.extrapSec;
    for (const g of snap.grenades.values()) {
      const out = this.acquireGrenadeSlot(poolIdx++);
      out.id = g.id;
      out.ownerId = g.ownerId;
      out.team = g.team;
      out.kind = g.kind;
      out.x = g.x + g.vx * extrapSec;
      out.y = Math.max(0.12, g.y + g.vy * extrapSec);
      out.z = g.z + g.vz * extrapSec;
      out.vx = g.vx;
      out.vy = g.vy;
      out.vz = g.vz;
      out.fuseRemainingSec = Math.max(0, g.fuseRemainingSec - extrapSec);
      this.grenadeResult.push(out);
    }
    return this.grenadeResult;
  }

  /** Convenience helper using current server clock estimate minus `interpDelayMs`. */
  samplePlayers(nowServerTimeMs: number, excludeId?: string): InterpolatedPlayerState[] {
    return this.samplePlayersAt(nowServerTimeMs - this.interpDelayMs, excludeId);
  }

  /** Convenience helper using current server clock estimate minus `interpDelayMs`. */
  sampleGrenades(nowServerTimeMs: number): InterpolatedGrenadeState[] {
    return this.sampleGrenadesAt(nowServerTimeMs - this.interpDelayMs);
  }

  private acquirePlayerSlot(index: number): InterpolatedPlayerState {
    let slot = this.playerPool[index];
    if (!slot) {
      slot = {
        id: '',
        name: '',
        team: 'ct',
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        speed: 0,
        yaw: 0,
        pitch: 0,
        onGround: true,
        crouched: false,
        hp: 0,
        armor: 0,
        hasHelmet: false,
        alive: false,
        weaponId: 'knife',
        scoped: false,
        reloading: false,
        hasPrimary: false,
        hasC4: false,
        kills: 0,
        deaths: 0,
      };
      this.playerPool[index] = slot;
    }
    return slot;
  }

  private acquireGrenadeSlot(index: number): InterpolatedGrenadeState {
    let slot = this.grenadePool[index];
    if (!slot) {
      slot = {
        id: '',
        ownerId: '',
        team: 'ct',
        kind: 'he',
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        fuseRemainingSec: 0,
      };
      this.grenadePool[index] = slot;
    }
    return slot;
  }

  private writeInterpolatedPlayer(
    out: InterpolatedPlayerState,
    p: PlayerSnapshot,
    extrapSec: number,
  ): void {
    out.id = p.id;
    out.name = p.name;
    out.team = p.team;
    out.x = p.x + p.vx * extrapSec;
    out.y = p.y + (p.onGround ? 0 : p.vy * extrapSec);
    out.z = p.z + p.vz * extrapSec;
    out.vx = p.vx;
    out.vy = p.vy;
    out.vz = p.vz;
    out.speed = p.alive ? Math.hypot(p.vx, p.vz) : 0;
    out.yaw = p.yaw;
    out.pitch = clampPitch(p.pitch);
    out.onGround = p.onGround;
    out.crouched = p.crouched;
    out.hp = p.hp;
    out.armor = p.armor;
    out.hasHelmet = p.hasHelmet;
    out.alive = p.alive;
    out.weaponId = p.weaponId;
    out.scoped = p.scoped;
    out.reloading = p.reloading;
    out.hasPrimary = p.hasPrimary;
    out.hasC4 = p.hasC4;
    out.kills = p.kills;
    out.deaths = p.deaths;
  }

  private findBracketingPair(renderTimeMs: number) {
    const res = this.bracketScratch;
    const first = this.buffer[0];
    const last = this.buffer[this.buffer.length - 1];

    if (renderTimeMs <= first.timeMs) {
      res.kind = 'single';
      res.snap = first;
      res.prev = null;
      res.next = null;
      res.extrapSec = 0;
      return res;
    }

    if (renderTimeMs >= last.timeMs) {
      const extrapMs = Math.min(renderTimeMs - last.timeMs, MAX_EXTRAPOLATION_MS);
      res.kind = 'single';
      res.snap = last;
      res.prev = null;
      res.next = null;
      res.extrapSec = extrapMs / 1000;
      return res;
    }

    for (let i = this.buffer.length - 2; i >= 0; i--) {
      const prev = this.buffer[i];
      const next = this.buffer[i + 1];
      if (renderTimeMs >= prev.timeMs && renderTimeMs <= next.timeMs) {
        const spanMs = next.timeMs - prev.timeMs;
        const alpha = spanMs > 0 ? (renderTimeMs - prev.timeMs) / spanMs : 1;
        res.kind = 'interpolate';
        res.prev = prev;
        res.next = next;
        res.snap = null;
        res.alpha = Math.max(0, Math.min(1, alpha));
        res.spanSec = spanMs / 1000;
        res.extrapSec = 0;
        return res;
      }
    }

    res.kind = 'single';
    res.snap = last;
    res.prev = null;
    res.next = null;
    res.extrapSec = 0;
    return res;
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
  readonly clock = new MonotonicServerClock();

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

  /** Monotonically advancing estimated server timestamp in ms (synced exclusively via pong). */
  getEstimatedServerTimeMs(localNowMs = performance.now()): number {
    const sampled = this.clock.sample(localNowMs);
    if (sampled !== null) {
      return sampled;
    }
    return this.interpolator.getLatestTimeMs() ?? Date.now();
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
    this.clock.reset();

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
    this.clock.reset();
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
        this.clock.seed(msg.serverTime, localNow);
        this.callbacks.onWelcome?.(msg.clientId, msg.serverTime);
        break;

      case 'pong': {
        const rtt = this.clock.onPong(msg.serverTime, msg.clientTime, localNow);
        this.rttMs = this.rttMs === 0 ? Math.round(rtt) : Math.round(this.rttMs * 0.7 + rtt * 0.3);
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
