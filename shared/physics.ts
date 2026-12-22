import type { MapBox, MapDef, Vec3 } from './maps';

// Core physics constants
export const PLAYER_RADIUS = 0.35;
export const PLAYER_HEIGHT = 1.75;
export const PLAYER_CROUCH_HEIGHT = 1.15;
export const EYE_HEIGHT = 1.58;
export const EYE_CROUCH_HEIGHT = 1.0;
export const STEP_HEIGHT = 0.55;
export const GRAVITY = 22;
export const JUMP_SPEED = 7.6;
export const BASE_SPEED = 5.8;
export const CROUCH_SPEED = 3.0;
export const WALK_SPEED = 3.2;
export const MAX_PITCH = Math.PI / 2 - 0.01;

// Hitbox dimensions (derived from PLAYER_RADIUS and PLAYER_HEIGHT / PLAYER_CROUCH_HEIGHT)
export const HEAD_RADIUS = 0.2;
export const HEAD_HEIGHT = 0.32;

// Grenade physics constants
export const GRENADE_RADIUS = 0.12;
export const GRENADE_GRAVITY = 18;
export const GRENADE_RESTITUTION = 0.45;
export const GRENADE_FRICTION = 0.72;
export const GRENADE_ROLL_DRAG = 2.5;
const GRENADE_MIN_BOUNCE_SPEED = 0.8;

const GROUND_ACCEL = 55;
const AIR_ACCEL = 12;
const EPS = 1e-4;
const MAX_SUBSTEP_DT = 1 / 60;

export interface AABB {
  min: Vec3;
  max: Vec3;
}

export interface PlayerPhysicsState {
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
}

export interface PlayerMoveInput {
  /** +1 = forward (W), -1 = backward (S) */
  forward: number;
  /** +1 = right (D), -1 = left (A) */
  right: number;
  jump: boolean;
  crouch: boolean;
  walk: boolean;
  yaw: number;
  pitch: number;
  /** Optional weapon movement speed multiplier (default 1.0). */
  speedMult?: number;
}

export interface MapRaycastHit {
  distance: number;
  point: Vec3;
  normal: Vec3;
  boxId: string;
}

export interface PlayerHitTarget {
  id: string;
  x: number;
  y: number;
  z: number;
  crouched: boolean;
  alive?: boolean;
}

export interface PlayerRaycastHit {
  playerId: string;
  hitbox: 'head' | 'body';
  distance: number;
  point: Vec3;
}

export interface GrenadePhysicsState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  bounced?: boolean;
  bounceNormal?: Vec3 | null;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function clampPitch(pitch: number): number {
  return clamp(pitch, -MAX_PITCH, MAX_PITCH);
}

/** Normalize yaw into (-PI, PI]. */
export function normalizeYaw(yaw: number): number {
  let y = yaw % (Math.PI * 2);
  if (y > Math.PI) y -= Math.PI * 2;
  if (y <= -Math.PI) y += Math.PI * 2;
  return y;
}

/**
 * Look direction convention (matches Three.js PerspectiveCamera with rotation.order = 'YXZ'):
 * - Right-handed Y-up coordinate system.
 * - yaw = 0 looks along -Z (North).
 * - Positive yaw turns LEFT (CCW from +Y): yaw = +PI/2 looks along -X (West).
 * - Negative yaw turns RIGHT (CW from +Y): yaw = -PI/2 looks along +X (East).
 * - yaw = PI looks along +Z (South).
 * - pitch = 0 is horizontal; positive pitch looks UP (+Y), negative looks DOWN (-Y).
 *
 * Client camera alignment:
 *   camera.rotation.order = 'YXZ';
 *   camera.rotation.y = yaw;
 *   camera.rotation.x = pitch;
 *   camera.rotation.z = 0;
 */
export function getLookDirection(yaw: number, pitch: number): Vec3 {
  const cp = Math.cos(pitch);
  return {
    x: -Math.sin(yaw) * cp,
    y: Math.sin(pitch),
    z: -Math.cos(yaw) * cp,
  };
}

export function getForwardHorizontal(yaw: number): Vec3 {
  return {
    x: -Math.sin(yaw),
    y: 0,
    z: -Math.cos(yaw),
  };
}

export function getRightHorizontal(yaw: number): Vec3 {
  return {
    x: Math.cos(yaw),
    y: 0,
    z: -Math.sin(yaw),
  };
}

export function getEyePosition(pos: Vec3, crouched: boolean): Vec3 {
  return {
    x: pos.x,
    y: pos.y + (crouched ? EYE_CROUCH_HEIGHT : EYE_HEIGHT),
    z: pos.z,
  };
}

export function getPlayerHeight(crouched: boolean): number {
  return crouched ? PLAYER_CROUCH_HEIGHT : PLAYER_HEIGHT;
}

export function aabbIntersects(aMin: Vec3, aMax: Vec3, bMin: Vec3, bMax: Vec3): boolean {
  return (
    aMin.x < bMax.x &&
    aMax.x > bMin.x &&
    aMin.y < bMax.y &&
    aMax.y > bMin.y &&
    aMin.z < bMax.z &&
    aMax.z > bMin.z
  );
}

export function getPlayerAABB(pos: Vec3, crouched: boolean, extraMargin = 0): AABB {
  const r = PLAYER_RADIUS + extraMargin;
  const h = getPlayerHeight(crouched);
  return {
    min: { x: pos.x - r, y: pos.y, z: pos.z - r },
    max: { x: pos.x + r, y: pos.y + h, z: pos.z + r },
  };
}

export function getPlayerHitboxes(target: PlayerHitTarget): { head: AABB; body: AABB } {
  const h = getPlayerHeight(target.crouched);
  const bodyTop = h - HEAD_HEIGHT;
  return {
    body: {
      min: {
        x: target.x - PLAYER_RADIUS,
        y: target.y,
        z: target.z - PLAYER_RADIUS,
      },
      max: {
        x: target.x + PLAYER_RADIUS,
        y: target.y + bodyTop,
        z: target.z + PLAYER_RADIUS,
      },
    },
    head: {
      min: {
        x: target.x - HEAD_RADIUS,
        y: target.y + bodyTop,
        z: target.z - HEAD_RADIUS,
      },
      max: {
        x: target.x + HEAD_RADIUS,
        y: target.y + h,
        z: target.z + HEAD_RADIUS,
      },
    },
  };
}

function overlapsAnyBox(min: Vec3, max: Vec3, boxes: readonly MapBox[]): boolean {
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (aabbIntersects(min, max, b.min, b.max)) {
      return true;
    }
  }
  return false;
}

/** Check if a player at `pos` has full clearance from all map solid boxes (strict AABB non-overlap). */
export function isPositionClear(
  pos: Vec3,
  crouched: boolean,
  map: MapDef,
  extraMargin = 0,
): boolean {
  const aabb = getPlayerAABB(pos, crouched, extraMargin);
  // Slightly lift min.y by EPS so touching the supporting floor beneath feet does not count as overlap.
  const testMin: Vec3 = { x: aabb.min.x, y: aabb.min.y + EPS, z: aabb.min.z };
  const testMax: Vec3 = { x: aabb.max.x, y: aabb.max.y - EPS, z: aabb.max.z };
  if (
    aabb.min.x < map.bounds.minX ||
    aabb.max.x > map.bounds.maxX ||
    aabb.min.y < map.bounds.minY - EPS ||
    aabb.max.y > map.bounds.maxY ||
    aabb.min.z < map.bounds.minZ ||
    aabb.max.z > map.bounds.maxZ
  ) {
    return false;
  }
  return !overlapsAnyBox(testMin, testMax, map.boxes);
}

/** Check if a standing point rests cleanly on top of a solid box surface at `y = pos.y`. */
export function isPointSupported(pos: Vec3, map: MapDef): boolean {
  const r = PLAYER_RADIUS - EPS;
  for (let i = 0; i < map.boxes.length; i++) {
    const b = map.boxes[i];
    if (
      Math.abs(b.max.y - pos.y) <= 1e-3 &&
      pos.x + r > b.min.x &&
      pos.x - r < b.max.x &&
      pos.z + r > b.min.z &&
      pos.z - r < b.max.z
    ) {
      return true;
    }
  }
  return false;
}

interface HorizontalSlideResult {
  nx: number;
  nz: number;
  hitX: boolean;
  hitZ: boolean;
}

function slideHorizontal(
  x: number,
  y: number,
  z: number,
  dx: number,
  dz: number,
  height: number,
  boxes: readonly MapBox[],
): HorizontalSlideResult {
  let nx = x + dx;
  let nz = z;
  let hitX = false;
  let hitZ = false;

  const yMin = y + EPS;
  const yMax = y + height - EPS;

  // Resolve X axis
  if (dx !== 0) {
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (yMin >= b.max.y || yMax <= b.min.y) continue;
      if (z - PLAYER_RADIUS >= b.max.z || z + PLAYER_RADIUS <= b.min.z) continue;
      if (nx + PLAYER_RADIUS > b.min.x && nx - PLAYER_RADIUS < b.max.x) {
        if (dx > 0) {
          nx = Math.min(nx, b.min.x - PLAYER_RADIUS);
        } else {
          nx = Math.max(nx, b.max.x + PLAYER_RADIUS);
        }
        hitX = true;
      }
    }
  }

  // Resolve Z axis using resolved nx
  nz = z + dz;
  if (dz !== 0) {
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (yMin >= b.max.y || yMax <= b.min.y) continue;
      if (nx - PLAYER_RADIUS >= b.max.x || nx + PLAYER_RADIUS <= b.min.x) continue;
      if (nz + PLAYER_RADIUS > b.min.z && nz - PLAYER_RADIUS < b.max.z) {
        if (dz > 0) {
          nz = Math.min(nz, b.min.z - PLAYER_RADIUS);
        } else {
          nz = Math.max(nz, b.max.z + PLAYER_RADIUS);
        }
        hitZ = true;
      }
    }
  }

  return { nx, nz, hitX, hitZ };
}

function stepPlayerSubstep(
  state: PlayerPhysicsState,
  input: PlayerMoveInput,
  dt: number,
  map: MapDef,
): PlayerPhysicsState {
  const boxes = map.boxes;
  let { x, y, z, vx, vy, vz, onGround, crouched } = state;
  const yaw = normalizeYaw(input.yaw);
  const pitch = clampPitch(input.pitch);

  // Crouch / stand headroom check
  if (input.crouch) {
    crouched = true;
  } else if (crouched) {
    // Only stand up if standing height fits without overlapping ceiling boxes
    const standMin: Vec3 = {
      x: x - PLAYER_RADIUS + EPS,
      y: y + EPS,
      z: z - PLAYER_RADIUS + EPS,
    };
    const standMax: Vec3 = {
      x: x + PLAYER_RADIUS - EPS,
      y: y + PLAYER_HEIGHT - EPS,
      z: z + PLAYER_RADIUS - EPS,
    };
    if (!overlapsAnyBox(standMin, standMax, boxes)) {
      crouched = false;
    }
  }

  const height = getPlayerHeight(crouched);

  // Horizontal wish velocity
  const f = clamp(input.forward, -1, 1);
  const r = clamp(input.right, -1, 1);
  const fwd = getForwardHorizontal(yaw);
  const rightVec = getRightHorizontal(yaw);

  let wishX = fwd.x * f + rightVec.x * r;
  let wishZ = fwd.z * f + rightVec.z * r;
  const wishLen = Math.hypot(wishX, wishZ);
  if (wishLen > 1e-6) {
    wishX /= wishLen;
    wishZ /= wishLen;
  } else {
    wishX = 0;
    wishZ = 0;
  }

  const speedMult = input.speedMult ?? 1.0;
  const baseMoveSpeed = crouched ? CROUCH_SPEED : input.walk ? WALK_SPEED : BASE_SPEED;
  const maxSpeed = baseMoveSpeed * speedMult;

  const targetVx = wishX * maxSpeed;
  const targetVz = wishZ * maxSpeed;

  const accel = onGround ? GROUND_ACCEL : AIR_ACCEL;
  const dvx = targetVx - vx;
  const dvz = targetVz - vz;
  const dvLen = Math.hypot(dvx, dvz);
  const maxDv = accel * dt;
  if (dvLen <= maxDv || dvLen < 1e-6) {
    vx = targetVx;
    vz = targetVz;
  } else {
    vx += (dvx / dvLen) * maxDv;
    vz += (dvz / dvLen) * maxDv;
  }

  // Jump & gravity
  if (onGround && input.jump) {
    vy = JUMP_SPEED;
    onGround = false;
  }
  vy -= GRAVITY * dt;

  // Horizontal movement with smooth stair auto-step-up
  const dx = vx * dt;
  const dz = vz * dt;
  const normalMove = slideHorizontal(x, y, z, dx, dz, height, boxes);
  let nextX = normalMove.nx;
  let nextZ = normalMove.nz;
  let nextY = y;
  let hitX = normalMove.hitX;
  let hitZ = normalMove.hitZ;

  if ((hitX || hitZ) && (onGround || vy <= 0.5)) {
    // Find highest step surface overlapping desired swept footprint within STEP_HEIGHT
    const sweepMinX = Math.min(x, x + dx) - PLAYER_RADIUS - EPS;
    const sweepMaxX = Math.max(x, x + dx) + PLAYER_RADIUS + EPS;
    const sweepMinZ = Math.min(z, z + dz) - PLAYER_RADIUS - EPS;
    const sweepMaxZ = Math.max(z, z + dz) + PLAYER_RADIUS + EPS;

    let bestStepTop = -Infinity;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (b.max.y <= y + EPS || b.max.y > y + STEP_HEIGHT + EPS) continue;
      if (b.max.x <= sweepMinX || b.min.x >= sweepMaxX) continue;
      if (b.max.z <= sweepMinZ || b.min.z >= sweepMaxZ) continue;
      if (b.max.y > bestStepTop) {
        bestStepTop = b.max.y;
      }
    }

    if (bestStepTop > y + EPS) {
      // Check headroom at current (x, z) when raised to bestStepTop
      const upMin: Vec3 = {
        x: x - PLAYER_RADIUS + EPS,
        y: bestStepTop + EPS,
        z: z - PLAYER_RADIUS + EPS,
      };
      const upMax: Vec3 = {
        x: x + PLAYER_RADIUS - EPS,
        y: bestStepTop + height - EPS,
        z: z + PLAYER_RADIUS - EPS,
      };
      if (!overlapsAnyBox(upMin, upMax, boxes)) {
        const steppedMove = slideHorizontal(x, bestStepTop, z, dx, dz, height, boxes);
        const normalDistSq = (normalMove.nx - x) ** 2 + (normalMove.nz - z) ** 2;
        const stepDistSq = (steppedMove.nx - x) ** 2 + (steppedMove.nz - z) ** 2;
        if (stepDistSq > normalDistSq + 1e-6) {
          nextX = steppedMove.nx;
          nextZ = steppedMove.nz;
          nextY = bestStepTop;
          hitX = steppedMove.hitX;
          hitZ = steppedMove.hitZ;
          if (vy > 0) vy = 0;
        }
      }
    }
  }

  x = nextX;
  z = nextZ;
  y = nextY;
  if (hitX) vx = 0;
  if (hitZ) vz = 0;

  // Vertical movement & ground/ceiling collision
  const dy = vy * dt;
  const targetY = y + dy;
  const hMinX = x - PLAYER_RADIUS + EPS;
  const hMaxX = x + PLAYER_RADIUS - EPS;
  const hMinZ = z - PLAYER_RADIUS + EPS;
  const hMaxZ = z + PLAYER_RADIUS - EPS;

  if (dy <= 0) {
    let landingY = -Infinity;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (hMaxX <= b.min.x || hMinX >= b.max.x) continue;
      if (hMaxZ <= b.min.z || hMinZ >= b.max.z) continue;
      if (b.max.y <= y + 1e-3 && b.max.y >= targetY - 1e-4) {
        if (b.max.y > landingY) {
          landingY = b.max.y;
        }
      }
    }
    if (landingY > -Infinity) {
      y = landingY;
      vy = 0;
      onGround = true;
    } else {
      y = targetY;
      onGround = false;
    }
  } else {
    let ceilingY = Infinity;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (hMaxX <= b.min.x || hMinX >= b.max.x) continue;
      if (hMaxZ <= b.min.z || hMinZ >= b.max.z) continue;
      if (b.min.y >= y + height - 1e-3 && b.min.y <= targetY + height + 1e-4) {
        if (b.min.y < ceilingY) {
          ceilingY = b.min.y;
        }
      }
    }
    if (ceilingY < Infinity) {
      y = ceilingY - height;
      vy = 0;
      onGround = false;
    } else {
      y = targetY;
      onGround = false;
    }
  }

  // Clamp to map bounds
  const minAllowedX = map.bounds.minX + PLAYER_RADIUS;
  const maxAllowedX = map.bounds.maxX - PLAYER_RADIUS;
  const minAllowedZ = map.bounds.minZ + PLAYER_RADIUS;
  const maxAllowedZ = map.bounds.maxZ - PLAYER_RADIUS;

  if (x < minAllowedX) {
    x = minAllowedX;
    vx = 0;
  } else if (x > maxAllowedX) {
    x = maxAllowedX;
    vx = 0;
  }

  if (z < minAllowedZ) {
    z = minAllowedZ;
    vz = 0;
  } else if (z > maxAllowedZ) {
    z = maxAllowedZ;
    vz = 0;
  }

  if (y < map.bounds.minY) {
    y = map.bounds.minY;
    vy = 0;
    onGround = true;
  } else if (y + height > map.bounds.maxY) {
    y = map.bounds.maxY - height;
    if (vy > 0) vy = 0;
  }

  return { x, y, z, vx, vy, vz, yaw, pitch, onGround, crouched };
}

/**
 * Pure deterministic player physics step.
 * Handles movement, wall collision, smooth stair auto-step-up (<= STEP_HEIGHT),
 * gravity, jumping, crouching (with headroom check), and map bounds clamping.
 */
export function stepPlayerPhysics(
  state: PlayerPhysicsState,
  input: PlayerMoveInput,
  dt: number,
  map: MapDef,
): PlayerPhysicsState {
  if (dt <= 0) {
    return {
      ...state,
      yaw: normalizeYaw(input.yaw),
      pitch: clampPitch(input.pitch),
    };
  }

  if (dt <= MAX_SUBSTEP_DT + 1e-5) {
    return stepPlayerSubstep(state, input, dt, map);
  }

  // Sub-step larger deltas to prevent wall/floor tunneling
  const steps = Math.ceil(dt / MAX_SUBSTEP_DT);
  const subDt = dt / steps;
  let current = state;
  for (let i = 0; i < steps; i++) {
    // Only trigger jump on first substep to avoid double-jump artifacts
    const subInput = i === 0 ? input : { ...input, jump: false };
    current = stepPlayerSubstep(current, subInput, subDt, map);
  }
  return current;
}

interface RayAABBResult {
  distance: number;
  normal: Vec3;
}

/** Ray-AABB slab intersection with normalized direction vector `dir`. */
export function raycastAABB(
  origin: Vec3,
  dir: Vec3,
  maxDist: number,
  min: Vec3,
  max: Vec3,
): RayAABBResult | null {
  let tNear = -Infinity;
  let tFar = Infinity;
  let normalX = 0;
  let normalY = 0;
  let normalZ = 0;

  // X slab
  if (Math.abs(dir.x) < 1e-8) {
    if (origin.x < min.x || origin.x > max.x) return null;
  } else {
    const inv = 1 / dir.x;
    let t1 = (min.x - origin.x) * inv;
    let t2 = (max.x - origin.x) * inv;
    let nx = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      nx = 1;
    }
    if (t1 > tNear) {
      tNear = t1;
      normalX = nx;
      normalY = 0;
      normalZ = 0;
    }
    if (t2 < tFar) tFar = t2;
    if (tNear > tFar) return null;
  }

  // Y slab
  if (Math.abs(dir.y) < 1e-8) {
    if (origin.y < min.y || origin.y > max.y) return null;
  } else {
    const inv = 1 / dir.y;
    let t1 = (min.y - origin.y) * inv;
    let t2 = (max.y - origin.y) * inv;
    let ny = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      ny = 1;
    }
    if (t1 > tNear) {
      tNear = t1;
      normalX = 0;
      normalY = ny;
      normalZ = 0;
    }
    if (t2 < tFar) tFar = t2;
    if (tNear > tFar) return null;
  }

  // Z slab
  if (Math.abs(dir.z) < 1e-8) {
    if (origin.z < min.z || origin.z > max.z) return null;
  } else {
    const inv = 1 / dir.z;
    let t1 = (min.z - origin.z) * inv;
    let t2 = (max.z - origin.z) * inv;
    let nz = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      nz = 1;
    }
    if (t1 > tNear) {
      tNear = t1;
      normalX = 0;
      normalY = 0;
      normalZ = nz;
    }
    if (t2 < tFar) tFar = t2;
    if (tNear > tFar) return null;
  }

  if (tFar < 0 || tNear > maxDist) return null;

  if (tNear >= 0) {
    return {
      distance: tNear,
      normal: { x: normalX, y: normalY, z: normalZ },
    };
  }

  // Ray started inside the AABB
  if (tFar > EPS) {
    return {
      distance: 0,
      normal: { x: -dir.x, y: -dir.y, z: -dir.z },
    };
  }

  return null;
}

function normalizeVec3(v: Vec3): Vec3 | null {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len < 1e-8) return null;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

/** Raycast against all solid boxes in `map`, returning nearest hit or null. */
export function raycastMap(
  origin: Vec3,
  dir: Vec3,
  maxDist: number,
  map: MapDef,
): MapRaycastHit | null {
  const ndir = normalizeVec3(dir);
  if (!ndir || maxDist <= 0) return null;

  let bestDist = maxDist;
  let bestHit: MapRaycastHit | null = null;

  const boxes = map.boxes;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    const hit = raycastAABB(origin, ndir, bestDist, b.min, b.max);
    if (hit && hit.distance <= bestDist) {
      bestDist = hit.distance;
      bestHit = {
        distance: hit.distance,
        point: {
          x: origin.x + ndir.x * hit.distance,
          y: origin.y + ndir.y * hit.distance,
          z: origin.z + ndir.z * hit.distance,
        },
        normal: hit.normal,
        boxId: b.id,
      };
    }
  }

  return bestHit;
}

/**
 * Raycast against player head & body hitboxes (respecting crouch height).
 * Pass `worldHit.distance` as `maxDist` to apply world occlusion.
 */
export function raycastPlayers(
  origin: Vec3,
  dir: Vec3,
  maxDist: number,
  targets: readonly PlayerHitTarget[],
  excludeId?: string,
): PlayerRaycastHit | null {
  const ndir = normalizeVec3(dir);
  if (!ndir || maxDist <= 0) return null;

  let bestDist = maxDist;
  let bestHit: PlayerRaycastHit | null = null;

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    if (target.id === excludeId || target.alive === false) continue;

    const { head, body } = getPlayerHitboxes(target);
    const headHit = raycastAABB(origin, ndir, bestDist, head.min, head.max);
    const bodyHit = raycastAABB(origin, ndir, bestDist, body.min, body.max);

    let chosenHitbox: 'head' | 'body' | null = null;
    let chosenDist = Infinity;

    if (headHit && bodyHit) {
      // Prefer head when ray hits head first or at virtually the same distance
      if (headHit.distance <= bodyHit.distance + 1e-4) {
        chosenHitbox = 'head';
        chosenDist = headHit.distance;
      } else {
        chosenHitbox = 'body';
        chosenDist = bodyHit.distance;
      }
    } else if (headHit) {
      chosenHitbox = 'head';
      chosenDist = headHit.distance;
    } else if (bodyHit) {
      chosenHitbox = 'body';
      chosenDist = bodyHit.distance;
    }

    if (chosenHitbox && chosenDist <= bestDist) {
      bestDist = chosenDist;
      bestHit = {
        playerId: target.id,
        hitbox: chosenHitbox,
        distance: chosenDist,
        point: {
          x: origin.x + ndir.x * chosenDist,
          y: origin.y + ndir.y * chosenDist,
          z: origin.z + ndir.z * chosenDist,
        },
      };
    }
  }

  return bestHit;
}

/** Check unobstructed line of sight between points `a` and `b` against map boxes. */
export function hasLineOfSight(a: Vec3, b: Vec3, map: MapDef): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 1e-5) return true;
  const hit = raycastMap(a, { x: dx / dist, y: dy / dist, z: dz / dist }, dist, map);
  return hit === null || hit.distance >= dist - 1e-4;
}

export interface SmokeVolume {
  x: number;
  y: number;
  z: number;
  radius: number;
}

/** Check if a point lies inside any active smoke cloud sphere. */
export function isPointInSmoke(point: Vec3, smokes: readonly SmokeVolume[]): boolean {
  for (let i = 0; i < smokes.length; i++) {
    const s = smokes[i];
    const dx = point.x - s.x;
    const dy = point.y - (s.y + s.radius * 0.45);
    const dz = point.z - s.z;
    if (dx * dx + dy * dy + dz * dz <= s.radius * s.radius) {
      return true;
    }
  }
  return false;
}

/** Check if line segment [a, b] intersects any active smoke cloud sphere (vision occlusion). */
export function segmentIntersectsSmoke(
  a: Vec3,
  b: Vec3,
  smokes: readonly SmokeVolume[],
): boolean {
  const abX = b.x - a.x;
  const abY = b.y - a.y;
  const abZ = b.z - a.z;
  const abLenSq = abX * abX + abY * abY + abZ * abZ;
  if (abLenSq < 1e-8) return isPointInSmoke(a, smokes);

  for (let i = 0; i < smokes.length; i++) {
    const s = smokes[i];
    const cx = s.x;
    const cy = s.y + s.radius * 0.45;
    const cz = s.z;
    const t = clamp(
      ((cx - a.x) * abX + (cy - a.y) * abY + (cz - a.z) * abZ) / abLenSq,
      0,
      1,
    );
    const px = a.x + abX * t;
    const py = a.y + abY * t;
    const pz = a.z + abZ * t;
    const dx = px - cx;
    const dy = py - cy;
    const dz = pz - cz;
    if (dx * dx + dy * dy + dz * dz <= s.radius * s.radius) {
      return true;
    }
  }
  return false;
}

/**
 * Pure deterministic grenade physics step with gravity, surface bounce,
 * restitution damping, tangential friction, and zero tunneling via swept Minkowski AABB checks.
 */
export function stepGrenade(
  grenade: GrenadePhysicsState,
  dt: number,
  map: MapDef,
): GrenadePhysicsState {
  if (dt <= 0) {
    return { ...grenade, bounced: false, bounceNormal: null };
  }

  let { x, y, z, vx, vy, vz } = grenade;
  let bounced = false;
  let lastBounceNormal: Vec3 | null = null;

  vy -= GRENADE_GRAVITY * dt;

  let remainingDt = dt;
  const boxes = map.boxes;
  const r = GRENADE_RADIUS;

  for (let iter = 0; iter < 3 && remainingDt > 1e-6; iter++) {
    const dx = vx * remainingDt;
    const dy = vy * remainingDt;
    const dz = vz * remainingDt;
    const moveDist = Math.hypot(dx, dy, dz);
    if (moveDist < 1e-7) break;

    const dir: Vec3 = { x: dx / moveDist, y: dy / moveDist, z: dz / moveDist };
    const origin: Vec3 = { x, y, z };

    let bestDist = moveDist;
    let hitNormal: Vec3 | null = null;

    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      const expandedMin: Vec3 = { x: b.min.x - r, y: b.min.y - r, z: b.min.z - r };
      const expandedMax: Vec3 = { x: b.max.x + r, y: b.max.y + r, z: b.max.z + r };
      const hit = raycastAABB(origin, dir, bestDist, expandedMin, expandedMax);
      if (hit && hit.distance <= bestDist) {
        bestDist = hit.distance;
        hitNormal = hit.normal;
      }
    }

    if (hitNormal) {
      // Advance to contact point and nudge cleanly outside along normal
      const travel = Math.max(0, bestDist - 1e-4);
      x += dir.x * travel + hitNormal.x * 1e-4;
      y += dir.y * travel + hitNormal.y * 1e-4;
      z += dir.z * travel + hitNormal.z * 1e-4;

      const vn = vx * hitNormal.x + vy * hitNormal.y + vz * hitNormal.z;
      if (vn < 0) {
        const vtX = vx - vn * hitNormal.x;
        const vtY = vy - vn * hitNormal.y;
        const vtZ = vz - vn * hitNormal.z;

        const impactSpeed = -vn;
        if (hitNormal.y > 0.5 && impactSpeed < GRENADE_MIN_BOUNCE_SPEED) {
          // Resting/rolling smoothly on floor: framerate-independent rolling drag, no bounce spam
          const rollFactor = Math.exp(-GRENADE_ROLL_DRAG * dt);
          vx = vtX * rollFactor;
          vy = 0;
          vz = vtZ * rollFactor;
          if (Math.hypot(vx, vz) < 0.05) {
            vx = 0;
            vz = 0;
          }
        } else {
          const bounceSpeed = impactSpeed * GRENADE_RESTITUTION;
          vx = vtX * GRENADE_FRICTION + hitNormal.x * bounceSpeed;
          vy = vtY * GRENADE_FRICTION + hitNormal.y * bounceSpeed;
          vz = vtZ * GRENADE_FRICTION + hitNormal.z * bounceSpeed;

          bounced = true;
          lastBounceNormal = hitNormal;
        }
      }

      const fractionUsed = bestDist / moveDist;
      remainingDt *= Math.max(0, 1 - fractionUsed);
    } else {
      x += dx;
      y += dy;
      z += dz;
      remainingDt = 0;
    }
  }

  // Clamp inside map bounds with bounce fallback
  const minX = map.bounds.minX + r;
  const maxX = map.bounds.maxX - r;
  const minY = map.bounds.minY + r;
  const maxY = map.bounds.maxY - r;
  const minZ = map.bounds.minZ + r;
  const maxZ = map.bounds.maxZ - r;

  if (x < minX) {
    x = minX;
    if (-vx >= GRENADE_MIN_BOUNCE_SPEED) {
      bounced = true;
      lastBounceNormal = { x: 1, y: 0, z: 0 };
    }
    vx = Math.abs(vx) * GRENADE_RESTITUTION;
  } else if (x > maxX) {
    x = maxX;
    if (vx >= GRENADE_MIN_BOUNCE_SPEED) {
      bounced = true;
      lastBounceNormal = { x: -1, y: 0, z: 0 };
    }
    vx = -Math.abs(vx) * GRENADE_RESTITUTION;
  }

  if (y < minY) {
    y = minY;
    if (-vy < GRENADE_MIN_BOUNCE_SPEED) {
      const rollFactor = Math.exp(-GRENADE_ROLL_DRAG * dt);
      vy = 0;
      vx *= rollFactor;
      vz *= rollFactor;
      if (Math.hypot(vx, vz) < 0.05) {
        vx = 0;
        vz = 0;
      }
    } else {
      vy = Math.abs(vy) * GRENADE_RESTITUTION;
      vx *= GRENADE_FRICTION;
      vz *= GRENADE_FRICTION;
      bounced = true;
      lastBounceNormal = { x: 0, y: 1, z: 0 };
    }
  } else if (y > maxY) {
    y = maxY;
    if (vy >= GRENADE_MIN_BOUNCE_SPEED) {
      bounced = true;
      lastBounceNormal = { x: 0, y: -1, z: 0 };
    }
    vy = -Math.abs(vy) * GRENADE_RESTITUTION;
  }

  if (z < minZ) {
    z = minZ;
    if (-vz >= GRENADE_MIN_BOUNCE_SPEED) {
      bounced = true;
      lastBounceNormal = { x: 0, y: 0, z: 1 };
    }
    vz = Math.abs(vz) * GRENADE_RESTITUTION;
  } else if (z > maxZ) {
    z = maxZ;
    if (vz >= GRENADE_MIN_BOUNCE_SPEED) {
      bounced = true;
      lastBounceNormal = { x: 0, y: 0, z: -1 };
    }
    vz = -Math.abs(vz) * GRENADE_RESTITUTION;
  }

  return {
    x,
    y,
    z,
    vx,
    vy,
    vz,
    bounced,
    bounceNormal: lastBounceNormal,
  };
}
