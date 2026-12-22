import {
  DAMAGE_MODEL,
  HITBOX_LAYOUT,
  MATERIAL_PENETRATION,
  MOVEMENT_CONFIG,
  getTacticalWeaponStats,
} from './config';
import type { RecoilPatternEntry } from './config';
import type { MapBox, MapDef, Vec3 } from './maps';
import { raycastAABB } from './physics';
import type { WeaponId } from './weapons';

// ============================================================================
// Damage model: part × distance falloff × armor
// ============================================================================

export type HitPart = 'head' | 'chest' | 'abdomen' | 'legs' | 'arm_l' | 'arm_r';
export type HitCategory = 'head' | 'chest' | 'abdomen' | 'legs' | 'arms';

export interface DamageInput {
  weaponId: WeaponId;
  /** Override base chest damage (e.g. debug panel / tests). */
  baseDamage?: number;
  part: HitPart;
  /** Shot distance in meters. */
  distanceM: number;
  /** Victim remaining armor (0..100). */
  armor: number;
  /** Skip armor absorption (explosions etc.). */
  ignoreArmor?: boolean;
  /** Damage multiplier from wall penetration (0..1). */
  penetrationRetention?: number;
  /** Optional debug override for headshot multiplier. */
  headshotMultiplierOverride?: number;
}

export interface DamageResult {
  /** Final HP damage after armor absorption (rounded). */
  hpDamage: number;
  /** Armor durability removed (rounded). */
  armorDamage: number;
  armorAfter: number;
  /** Raw damage before rounding / armor. */
  rawDamage: number;
  headshot: boolean;
  category: HitCategory;
}

export function hitCategory(part: HitPart): HitCategory {
  switch (part) {
    case 'head':
      return 'head';
    case 'chest':
      return 'chest';
    case 'abdomen':
      return 'abdomen';
    case 'legs':
      return 'legs';
    case 'arm_l':
    case 'arm_r':
      return 'arms';
  }
}

export function distanceMultiplier(weaponId: WeaponId, distanceM: number): number {
  const stats = getTacticalWeaponStats(weaponId);
  if (!stats) return 1;
  for (let i = 0; i < stats.distanceSegments.length; i++) {
    const seg = stats.distanceSegments[i];
    if (distanceM <= seg.maxDist) return seg.mult;
  }
  return stats.distanceSegments[stats.distanceSegments.length - 1]?.mult ?? 1;
}

export function calculateDamage(input: DamageInput): DamageResult {
  const stats = getTacticalWeaponStats(input.weaponId);
  const category = hitCategory(input.part);
  const base = input.baseDamage ?? stats?.damage ?? 0;

  let partMult: number;
  if (category === 'head') {
    partMult =
      input.headshotMultiplierOverride ??
      stats?.headshotMultiplier ??
      DAMAGE_MODEL.partMultipliers.head;
  } else {
    partMult = DAMAGE_MODEL.partMultipliers[category];
  }

  const falloff = distanceMultiplier(input.weaponId, input.distanceM);
  const retention = input.penetrationRetention ?? 1;
  const rawDamage = base * partMult * falloff * retention;

  let hpDamage = rawDamage;
  let armorDamage = 0;
  let armorAfter = Math.max(0, input.armor);

  if (!input.ignoreArmor && input.armor > 0) {
    const wantedAbsorb = rawDamage * DAMAGE_MODEL.armorAbsorbFraction;
    const absorbed = Math.min(input.armor, wantedAbsorb);
    hpDamage = rawDamage - absorbed;
    armorDamage = Math.round(absorbed * DAMAGE_MODEL.armorDurabilityLossPerDamage);
    armorAfter = Math.max(0, input.armor - absorbed);
  }

  return {
    hpDamage: Math.round(hpDamage),
    armorDamage,
    armorAfter,
    rawDamage,
    headshot: category === 'head',
    category,
  };
}

// ============================================================================
// Recoil: fixed first-10 pattern, random after, 70% recovery in 0.35s
// ============================================================================

export const RECOIL_RECOVER_WINDOW_SEC = 0.35;

export interface RecoilTrack {
  shotIndex: number;
  idleSec: number;
  accumPitchDeg: number;
  accumYawDeg: number;
  recovering: boolean;
  recoveredPitchDeg: number;
  recoveredYawDeg: number;
}

export function createRecoilTrack(): RecoilTrack {
  return {
    shotIndex: 0,
    idleSec: 0,
    accumPitchDeg: 0,
    accumYawDeg: 0,
    recovering: false,
    recoveredPitchDeg: 0,
    recoveredYawDeg: 0,
  };
}

/**
 * Deterministic fixed pattern for the first 10 shots, then random within the
 * weapon's configured envelope. Returns degrees.
 */
export function getRecoilKick(
  weaponId: WeaponId,
  shotIndex: number,
  rng: () => number = Math.random,
): RecoilPatternEntry {
  const stats = getTacticalWeaponStats(weaponId);
  if (!stats) {
    return { pitchDeg: 1.0, yawDeg: 0 };
  }
  const pattern = stats.recoilPattern;
  if (shotIndex < pattern.length) {
    return pattern[shotIndex];
  }
  const r = stats.recoilRandom;
  return {
    pitchDeg: r.pitchMin + (r.pitchMax - r.pitchMin) * rng(),
    yawDeg: r.yawMin + (r.yawMax - r.yawMin) * rng(),
  };
}

/** Record a fired shot on the track and return the recoil kick in degrees. */
export function registerRecoilShot(
  track: RecoilTrack,
  weaponId: WeaponId,
  rng: () => number = Math.random,
): RecoilPatternEntry {
  const kick = getRecoilKick(weaponId, track.shotIndex, rng);
  track.accumPitchDeg += kick.pitchDeg;
  track.accumYawDeg += kick.yawDeg;
  track.shotIndex += 1;
  track.idleSec = 0;
  track.recovering = false;
  track.recoveredPitchDeg = 0;
  track.recoveredYawDeg = 0;
  return kick;
}

/**
 * Advance recoil recovery. Returns the delta (degrees) that has been recovered
 * this step, to be subtracted from the aim pitch/yaw (positive = recover up/left).
 */
export function stepRecoilRecovery(
  track: RecoilTrack,
  weaponId: WeaponId,
  dt: number,
): RecoilPatternEntry {
  if (dt <= 0) return { pitchDeg: 0, yawDeg: 0 };
  track.idleSec += dt;
  if (track.accumPitchDeg === 0 && track.accumYawDeg === 0) {
    return { pitchDeg: 0, yawDeg: 0 };
  }
  const stats = getTacticalWeaponStats(weaponId);
  const fraction = stats?.recoilRecoverFraction ?? 0.7;
  const windowSec = RECOIL_RECOVER_WINDOW_SEC;

  if (!track.recovering) {
    if (track.idleSec <= 1e-6) return { pitchDeg: 0, yawDeg: 0 };
    track.recovering = true;
  }

  // accum + recovered stays invariant (total recoil registered since the last shot reset),
  // so recovery never compounds on already-recovered recoil.
  const basePitch = track.accumPitchDeg + track.recoveredPitchDeg;
  const baseYaw = track.accumYawDeg + track.recoveredYawDeg;
  const progress = Math.min(1, track.idleSec / windowSec);
  const targetRecoveredPitch = basePitch * fraction * progress;
  const targetRecoveredYaw = baseYaw * fraction * progress;
  const deltaPitch = targetRecoveredPitch - track.recoveredPitchDeg;
  const deltaYaw = targetRecoveredYaw - track.recoveredYawDeg;
  if (deltaPitch === 0 && deltaYaw === 0) {
    return { pitchDeg: 0, yawDeg: 0 };
  }
  track.recoveredPitchDeg = targetRecoveredPitch;
  track.recoveredYawDeg = targetRecoveredYaw;
  track.accumPitchDeg -= deltaPitch;
  track.accumYawDeg -= deltaYaw;
  return { pitchDeg: deltaPitch, yawDeg: deltaYaw };
}

// ============================================================================
// Hitboxes & raycasting (head > chest > abdomen > legs, plus arms)
// ============================================================================

export interface HitboxTarget {
  id: string;
  x: number;
  y: number;
  z: number;
  crouched: boolean;
  alive?: boolean;
}

export interface PartBox {
  part: HitPart;
  category: HitCategory;
  priority: number;
  min: Vec3;
  max: Vec3;
}

export function getPartHitboxes(target: HitboxTarget): PartBox[] {
  const cfg = MOVEMENT_CONFIG;
  const h = target.crouched ? cfg.crouchHeight : cfg.standHeight;
  const hb = HITBOX_LAYOUT;
  const headBottom = h - hb.headHeightM;
  const chestBottom = h * hb.chestBottomFrac;
  const abdomenBottom = h * hb.abdomenBottomFrac;
  const armMinY = h * hb.armMinFrac;
  const armMaxY = h * hb.armMaxFrac;
  const torso = hb.torsoHalfExtentM;
  const legHalf = hb.legsHalfExtentM;
  const armInner = torso - 0.02;
  const armOuter = torso + 0.12;
  const armZ = hb.armThicknessM;

  return [
    {
      part: 'head',
      category: 'head',
      priority: DAMAGE_MODEL.partPriority.head,
      min: { x: target.x - hb.headHalfExtentM, y: target.y + headBottom, z: target.z - hb.headHalfExtentM },
      max: { x: target.x + hb.headHalfExtentM, y: target.y + h, z: target.z + hb.headHalfExtentM },
    },
    {
      part: 'chest',
      category: 'chest',
      priority: DAMAGE_MODEL.partPriority.chest,
      min: { x: target.x - torso, y: target.y + chestBottom, z: target.z - torso },
      max: { x: target.x + torso, y: target.y + headBottom, z: target.z + torso },
    },
    {
      part: 'abdomen',
      category: 'abdomen',
      priority: DAMAGE_MODEL.partPriority.abdomen,
      min: { x: target.x - torso, y: target.y + abdomenBottom, z: target.z - torso },
      max: { x: target.x + torso, y: target.y + chestBottom, z: target.z + torso },
    },
    {
      part: 'legs',
      category: 'legs',
      priority: DAMAGE_MODEL.partPriority.legs,
      min: { x: target.x - legHalf, y: target.y, z: target.z - legHalf },
      max: { x: target.x + legHalf, y: target.y + abdomenBottom, z: target.z + legHalf },
    },
    {
      part: 'arm_r',
      category: 'arms',
      priority: DAMAGE_MODEL.partPriority.arms,
      min: { x: target.x + armInner, y: target.y + armMinY, z: target.z - armZ },
      max: { x: target.x + armOuter, y: target.y + armMaxY, z: target.z + armZ },
    },
    {
      part: 'arm_l',
      category: 'arms',
      priority: DAMAGE_MODEL.partPriority.arms,
      min: { x: target.x - armOuter, y: target.y + armMinY, z: target.z - armZ },
      max: { x: target.x - armInner, y: target.y + armMaxY, z: target.z + armZ },
    },
  ];
}

export interface PlayerPartHit {
  playerId: string;
  part: HitPart;
  category: HitCategory;
  distance: number;
  point: Vec3;
}

function normalizeDir(dir: Vec3): Vec3 | null {
  const len = Math.hypot(dir.x, dir.y, dir.z);
  if (len < 1e-8) return null;
  return { x: dir.x / len, y: dir.y / len, z: dir.z / len };
}

/**
 * Raycast against all body-part hitboxes. Nearest hit wins; ties are broken by
 * part priority (head > chest > abdomen > legs > arms).
 */
export function raycastPlayerParts(
  origin: Vec3,
  dir: Vec3,
  maxDist: number,
  targets: readonly HitboxTarget[],
  excludeId?: string,
): PlayerPartHit | null {
  const ndir = normalizeDir(dir);
  if (!ndir || maxDist <= 0) return null;

  let best: PlayerPartHit | null = null;
  let bestPriority = -1;
  let bestDist = maxDist;

  for (let ti = 0; ti < targets.length; ti++) {
    const target = targets[ti];
    if (target.id === excludeId || target.alive === false) continue;
    const boxes = getPartHitboxes(target);
    for (let bi = 0; bi < boxes.length; bi++) {
      const box = boxes[bi];
      const hit = raycastAABB(origin, ndir, maxDist, box.min, box.max);
      if (!hit || hit.distance > bestDist + 1e-6) continue;
      const better =
        !best ||
        hit.distance < bestDist - 1e-4 ||
        (Math.abs(hit.distance - bestDist) <= 1e-4 && box.priority > bestPriority);
      if (better) {
        bestDist = hit.distance;
        bestPriority = box.priority;
        best = {
          playerId: target.id,
          part: box.part,
          category: box.category,
          distance: hit.distance,
          point: {
            x: origin.x + ndir.x * hit.distance,
            y: origin.y + ndir.y * hit.distance,
            z: origin.z + ndir.z * hit.distance,
          },
        };
      }
    }
  }
  return best;
}

// ============================================================================
// World raycast with material-based penetration
// ============================================================================

interface AABBRange {
  tNear: number;
  tFar: number;
  normal: Vec3;
}

function rayAABBRange(origin: Vec3, dir: Vec3, min: Vec3, max: Vec3): AABBRange | null {
  let tNear = -Infinity;
  let tFar = Infinity;
  let normal: Vec3 = { x: 0, y: 0, z: 0 };

  const axes: Array<{ o: number; d: number; lo: number; hi: number; ax: 'x' | 'y' | 'z' }> = [
    { o: origin.x, d: dir.x, lo: min.x, hi: max.x, ax: 'x' },
    { o: origin.y, d: dir.y, lo: min.y, hi: max.y, ax: 'y' },
    { o: origin.z, d: dir.z, lo: min.z, hi: max.z, ax: 'z' },
  ];
  for (let i = 0; i < 3; i++) {
    const { o, d, lo, hi, ax } = axes[i];
    if (Math.abs(d) < 1e-9) {
      if (o < lo || o > hi) return null;
      continue;
    }
    const inv = 1 / d;
    let t1 = (lo - o) * inv;
    let t2 = (hi - o) * inv;
    let sign = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      sign = 1;
    }
    if (t1 > tNear) {
      tNear = t1;
      normal = { x: 0, y: 0, z: 0 };
      normal[ax] = sign;
    }
    if (t2 < tFar) tFar = t2;
    if (tNear > tFar) return null;
  }
  if (tFar < 0) return null;
  return { tNear, tFar, normal };
}

export interface WorldPenetrationHit {
  boxId: string;
  box: MapBox;
  material: MapBox['material'];
  distance: number;
  point: Vec3;
  normal: Vec3;
  /** Number of surfaces passed through before this hit. */
  penetratedCount: number;
  /** Damage retention multiplier after penetration. */
  retention: number;
}

/** Returns first non-penetrated box hit along the ray (may pass through thin penetrable covers). */
export function raycastWorldPenetrable(
  origin: Vec3,
  dir: Vec3,
  maxDist: number,
  map: MapDef,
  penetrationCount: number,
  penetrationPower: number,
): { hit: WorldPenetrationHit | null; retention: number; penetratedCount: number } {
  const ndir = normalizeDir(dir);
  if (!ndir || maxDist <= 0) return { hit: null, retention: 1, penetratedCount: 0 };

  let remaining = maxDist;
  let curOrigin = origin;
  let pensLeft = Math.max(0, penetrationCount);
  let retention = 1;
  let penetratedCount = 0;

  for (let guard = 0; guard < 4; guard++) {
    let bestT = remaining;
    let bestBox: MapBox | null = null;
    let bestNormal: Vec3 = { x: 0, y: 0, z: 0 };

    const boxes = map.boxes;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (b.id === 'ground') continue;
      const near = raycastAABB(curOrigin, ndir, bestT, b.min, b.max);
      if (near && near.distance <= bestT) {
        bestT = near.distance;
        bestBox = b;
        bestNormal = near.normal;
      }
    }
    if (!bestBox) {
      return { hit: null, retention, penetratedCount };
    }

    const matDef = MATERIAL_PENETRATION[bestBox.material];
    if (pensLeft > 0 && matDef.penetrable && matDef.thicknessM <= penetrationPower) {
      const range = rayAABBRange(curOrigin, ndir, bestBox.min, bestBox.max);
      if (range && range.tFar > range.tNear) {
        const used = Math.min(remaining, range.tFar + 0.002);
        curOrigin = {
          x: curOrigin.x + ndir.x * used,
          y: curOrigin.y + ndir.y * used,
          z: curOrigin.z + ndir.z * used,
        };
        remaining -= used;
        if (remaining <= 0.001) {
          return { hit: null, retention, penetratedCount };
        }
        pensLeft -= 1;
        retention *= matDef.damageRetention;
        penetratedCount += 1;
        continue;
      }
    }

    const hitPoint: Vec3 = {
      x: curOrigin.x + ndir.x * bestT,
      y: curOrigin.y + ndir.y * bestT,
      z: curOrigin.z + ndir.z * bestT,
    };
    return {
      hit: {
        boxId: bestBox.id,
        box: bestBox,
        material: bestBox.material,
        distance: bestT,
        point: hitPoint,
        normal: bestNormal,
        penetratedCount,
        retention,
      },
      retention,
      penetratedCount,
    };
  }
  return { hit: null, retention, penetratedCount };
}
