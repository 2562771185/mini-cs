/**
 * Source-style player movement for tactical / bomb mode (Prompt 4).
 * Pure & deterministic so client prediction and the authoritative server agree.
 * Existing `shared/physics.ts` remains untouched for TDM/FFA.
 */
import { MOVEMENT_CONFIG } from './config';
import type { MapBox, MapDef, Vec3 } from './maps';
import { clampPitch, normalizeYaw } from './physics';
import type { PlayerMoveInput, PlayerPhysicsState } from './physics';

export interface SourcePlayerState extends PlayerPhysicsState {
  /** Remaining landing slow-down time (seconds). */
  landSlowSec?: number;
  landSlowTotalSec?: number;
  /** 0 = standing height, 1 = full crouch height. */
  crouchBlend?: number;
  /** Last landing impact speed (m/s), informational. */
  landImpact?: number;
}

const EPS = 1e-4;
const MAX_SUBSTEP_DT = 1 / 60;

interface SlideResult {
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
  radius: number,
  height: number,
  boxes: readonly MapBox[],
): SlideResult {
  let nx = x + dx;
  let nz = z;
  let hitX = false;
  let hitZ = false;
  const yMin = y + EPS;
  const yMax = y + height - EPS;

  if (dx !== 0) {
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (yMin >= b.max.y || yMax <= b.min.y) continue;
      if (z - radius >= b.max.z || z + radius <= b.min.z) continue;
      if (nx + radius > b.min.x && nx - radius < b.max.x) {
        if (dx > 0) nx = Math.min(nx, b.min.x - radius);
        else nx = Math.max(nx, b.max.x + radius);
        hitX = true;
      }
    }
  }

  nz = z + dz;
  if (dz !== 0) {
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (yMin >= b.max.y || yMax <= b.min.y) continue;
      if (nx - radius >= b.max.x || nx + radius <= b.min.x) continue;
      if (nz + radius > b.min.z && nz - radius < b.max.z) {
        if (dz > 0) nz = Math.min(nz, b.min.z - radius);
        else nz = Math.max(nz, b.max.z + radius);
        hitZ = true;
      }
    }
  }
  return { nx, nz, hitX, hitZ };
}

function overlapsAnyBox(min: Vec3, max: Vec3, boxes: readonly MapBox[]): boolean {
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (
      min.x < b.max.x &&
      max.x > b.min.x &&
      min.y < b.max.y &&
      max.y > b.min.y &&
      min.z < b.max.z &&
      max.z > b.min.z
    ) {
      return true;
    }
  }
  return false;
}

function stepSourceSubstep(
  state: SourcePlayerState,
  input: PlayerMoveInput,
  dt: number,
  map: MapDef,
): SourcePlayerState {
  const cfg = MOVEMENT_CONFIG;
  const boxes = map.boxes;
  const radius = cfg.playerRadius;
  let { x, y, z, vx, vy, vz, onGround } = state;
  const yaw = normalizeYaw(input.yaw);
  const pitch = clampPitch(input.pitch);
  let landSlowSec = state.landSlowSec ?? 0;
  let landSlowTotalSec = state.landSlowTotalSec ?? 0;
  const landImpact = state.landImpact ?? 0;

  // --- Crouch height transition (smooth, blocked when no headroom) ---
  let crouchBlend = state.crouchBlend ?? (state.crouched ? 1 : 0);
  const targetBlend = input.crouch ? 1 : 0;
  if (crouchBlend !== targetBlend) {
    const rate = 1 / Math.max(0.01, cfg.crouchTransitionSec);
    const delta = Math.max(-rate * dt, Math.min(rate * dt, targetBlend - crouchBlend));
    const proposed = Math.max(0, Math.min(1, crouchBlend + delta));
    const proposedHeight = cfg.standHeight - (cfg.standHeight - cfg.crouchHeight) * proposed;
    // Crouching down (blend grows) never needs headroom; standing up does.
    if (proposed >= crouchBlend) {
      crouchBlend = proposed;
    } else {
      const min: Vec3 = { x: x - radius + EPS, y: y + EPS, z: z - radius + EPS };
      const max: Vec3 = { x: x + radius - EPS, y: y + proposedHeight - EPS, z: z + radius - EPS };
      if (!overlapsAnyBox(min, max, boxes)) {
        crouchBlend = proposed;
      }
    }
  }
  const height = cfg.standHeight - (cfg.standHeight - cfg.crouchHeight) * crouchBlend;
  const crouched = crouchBlend > 0.5;

  // --- Landing penalty timer ---
  if (landSlowSec > 0) {
    landSlowSec = Math.max(0, landSlowSec - dt);
  }

  // --- Wish velocity ---
  const f = Math.max(-1, Math.min(1, input.forward));
  const r = Math.max(-1, Math.min(1, input.right));
  let wishX = -Math.sin(yaw) * f + Math.cos(yaw) * r;
  let wishZ = -Math.cos(yaw) * f - Math.sin(yaw) * r;
  const wishLen = Math.hypot(wishX, wishZ);
  if (wishLen > 1e-6) {
    wishX /= wishLen;
    wishZ /= wishLen;
  } else {
    wishX = 0;
    wishZ = 0;
  }

  const speedMult = input.speedMult ?? 1.0;
  const baseSpeed = input.crouch ? cfg.crouchSpeed : input.walk ? cfg.walkSpeed : cfg.maxSpeed;
  const landMult = landSlowSec > 0 ? cfg.landingSlowMult : 1;
  const wishSpeed = baseSpeed * speedMult * landMult;

  if (onGround) {
    // Ground friction (Source style)
    const speed = Math.hypot(vx, vz);
    if (speed > 0) {
      const control = Math.max(speed, cfg.stopSpeed);
      const drop = control * cfg.friction * dt;
      const newSpeed = Math.max(0, speed - drop);
      const scale = newSpeed / speed;
      vx *= scale;
      vz *= scale;
    }
    // Ground acceleration
    const currentSpeed = vx * wishX + vz * wishZ;
    const addSpeed = wishSpeed - currentSpeed;
    if (addSpeed > 0 && wishSpeed > 0) {
      const accelSpeed = Math.min(cfg.accelerate * wishSpeed * dt, addSpeed);
      vx += wishX * accelSpeed;
      vz += wishZ * accelSpeed;
    }
  } else {
    // Air acceleration with the 30 u/s wish-speed cap (air strafing, no infinite speed)
    const airWishSpeed = Math.min(wishSpeed, cfg.airSpeedCap);
    const currentSpeed = vx * wishX + vz * wishZ;
    const addSpeed = airWishSpeed - currentSpeed;
    if (addSpeed > 0 && wishSpeed > 0) {
      const accelSpeed = Math.min(cfg.airAccelerate * airWishSpeed * dt, addSpeed);
      vx += wishX * accelSpeed;
      vz += wishZ * accelSpeed;
    }
  }

  // --- Jump & gravity ---
  if (onGround && input.jump) {
    vy = cfg.jumpSpeed;
    onGround = false;
  }
  vy -= cfg.gravity * dt;

  // --- Horizontal move + step-up (<= 45 cm) ---
  const dx = vx * dt;
  const dz = vz * dt;
  const normalMove = slideHorizontal(x, y, z, dx, dz, radius, height, boxes);
  let nextX = normalMove.nx;
  let nextZ = normalMove.nz;
  let nextY = y;
  let hitX = normalMove.hitX;
  let hitZ = normalMove.hitZ;

  if ((hitX || hitZ) && onGround) {
    const sweepMinX = Math.min(x, x + dx) - radius - EPS;
    const sweepMaxX = Math.max(x, x + dx) + radius + EPS;
    const sweepMinZ = Math.min(z, z + dz) - radius - EPS;
    const sweepMaxZ = Math.max(z, z + dz) + radius + EPS;

    let bestStepTop = -Infinity;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (b.max.y <= y + EPS || b.max.y > y + cfg.stepHeight + EPS) continue;
      if (b.max.x <= sweepMinX || b.min.x >= sweepMaxX) continue;
      if (b.max.z <= sweepMinZ || b.min.z >= sweepMaxZ) continue;
      if (b.max.y > bestStepTop) bestStepTop = b.max.y;
    }
    if (bestStepTop > y + EPS) {
      const upMin: Vec3 = { x: x - radius + EPS, y: bestStepTop + EPS, z: z - radius + EPS };
      const upMax: Vec3 = { x: x + radius - EPS, y: bestStepTop + height - EPS, z: z + radius - EPS };
      if (!overlapsAnyBox(upMin, upMax, boxes)) {
        const stepped = slideHorizontal(x, bestStepTop, z, dx, dz, radius, height, boxes);
        const normalDistSq = (normalMove.nx - x) ** 2 + (normalMove.nz - z) ** 2;
        const stepDistSq = (stepped.nx - x) ** 2 + (stepped.nz - z) ** 2;
        if (stepDistSq > normalDistSq + 1e-6) {
          nextX = stepped.nx;
          nextZ = stepped.nz;
          nextY = bestStepTop;
          hitX = stepped.hitX;
          hitZ = stepped.hitZ;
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

  // --- Vertical move, landing & ceiling ---
  const dy = vy * dt;
  const targetY = y + dy;
  const hMinX = x - radius + EPS;
  const hMaxX = x + radius - EPS;
  const hMinZ = z - radius + EPS;
  const hMaxZ = z + radius - EPS;
  let landedImpact = 0;

  if (dy <= 0) {
    let landingY = -Infinity;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (hMaxX <= b.min.x || hMinX >= b.max.x) continue;
      if (hMaxZ <= b.min.z || hMinZ >= b.max.z) continue;
      if (b.max.y <= y + 1e-3 && b.max.y >= targetY - 1e-4) {
        if (b.max.y > landingY) landingY = b.max.y;
      }
    }
    if (landingY > -Infinity) {
      const wasAirborne = !onGround;
      landedImpact = wasAirborne ? -vy : 0;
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
        if (b.min.y < ceilingY) ceilingY = b.min.y;
      }
    }
    if (ceilingY < Infinity) {
      y = ceilingY - height;
      vy = 0;
    } else {
      y = targetY;
    }
    onGround = false;
  }

  let newLandImpact = landImpact;
  if (landedImpact > 0) {
    newLandImpact = landedImpact;
    if (landedImpact >= cfg.landingMinFallSpeed) {
      const t = Math.max(
        0,
        Math.min(
          1,
          (landedImpact - cfg.landingMinFallSpeed) /
            Math.max(0.01, cfg.landingMaxFallSpeed - cfg.landingMinFallSpeed),
        ),
      );
      const total =
        cfg.landingPenaltyMinSec + (cfg.landingPenaltyMaxSec - cfg.landingPenaltyMinSec) * t;
      landSlowSec = Math.max(landSlowSec, total);
      landSlowTotalSec = total;
    }
  }

  // --- Map bounds clamp ---
  const minAllowedX = map.bounds.minX + radius;
  const maxAllowedX = map.bounds.maxX - radius;
  const minAllowedZ = map.bounds.minZ + radius;
  const maxAllowedZ = map.bounds.maxZ - radius;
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
    if (vy < 0) vy = 0;
    onGround = true;
  } else if (y + height > map.bounds.maxY) {
    y = map.bounds.maxY - height;
    if (vy > 0) vy = 0;
  }

  return {
    x,
    y,
    z,
    vx,
    vy,
    vz,
    yaw,
    pitch,
    onGround,
    crouched,
    landSlowSec,
    landSlowTotalSec,
    crouchBlend,
    landImpact: newLandImpact,
  };
}

/** Deterministic Source-style movement step. */
export function stepSourcePhysics(
  state: SourcePlayerState,
  input: PlayerMoveInput,
  dt: number,
  map: MapDef,
): SourcePlayerState {
  if (dt <= 0) {
    return {
      ...state,
      yaw: normalizeYaw(input.yaw),
      pitch: clampPitch(input.pitch),
    };
  }
  if (dt <= MAX_SUBSTEP_DT + 1e-5) {
    return stepSourceSubstep(state, input, dt, map);
  }
  const steps = Math.ceil(dt / MAX_SUBSTEP_DT);
  const subDt = dt / steps;
  let current: SourcePlayerState = state;
  for (let i = 0; i < steps; i++) {
    const subInput = i === 0 ? input : { ...input, jump: false };
    current = stepSourceSubstep(current, subInput, subDt, map);
  }
  return current;
}

/** Eye position for the Source movement profile. */
export function getSourceEyePosition(pos: Vec3, crouched: boolean): Vec3 {
  const cfg = MOVEMENT_CONFIG;
  return {
    x: pos.x,
    y: pos.y + (crouched ? cfg.eyeCrouchHeight : cfg.eyeHeight),
    z: pos.z,
  };
}
