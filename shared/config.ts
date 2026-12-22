/**
 * Central tactical configuration (Bomb Defusal mode).
 * Every tunable number for the new systems lives here so it can be edited in one place.
 * Units: 1 unit = 1 cm in the design docs; this engine stores distances in meters (1 m = 100 u).
 */
import type { BoxMaterial, Vec3 } from './maps';
import { WEAPONS, KNIFE_SKINS, PRIMARY_WEAPONS, SECONDARY_WEAPONS, getWeaponCategory } from './weapons';
import type {
  WeaponDef,
  WeaponId,
  WeaponSlot,
  WeaponKind,
  WeaponCategory,
  GrenadeWeaponId,
} from './weapons';

// ============================================================================
// Round flow & economy
// ============================================================================
export interface RoundConfig {
  warmupSec: number;
  buyTimeSec: number;
  roundTimeSec: number;
  bombTimerSec: number;
  roundEndSec: number;
  roundsToWin: number;
  /** Spawn protection granted when a live round begins. */
  roundStartProtectionSec: number;
  /** Bomb plant / defuse hold durations (seconds). */
  plantTimeSec: number;
  defuseTimeSec: number;
  defuseKitTimeSec: number;
  /** Distance (m) from planted bomb a CT may hold interact to defuse. */
  defuseRangeM: number;
  /** Pickup range (m) for dropped C4 by T players. */
  bombPickupRangeM: number;
  /** Plant zone radius is taken from map trigger size; defuse uses map site trigger containment. */
  bombDamageRadiusM: number;
  bombDamage: number;
}

export interface EconomyConfig {
  startMoney: number;
  maxMoney: number;
  winReward: number;
  /** Loss bonus ladder indexed by consecutive losses (capped at last entry). */
  lossRewards: number[];
  /** T team bonus per player when bomb was planted this round. */
  plantBonusWin: number;
  plantBonusLoss: number;
  /** Bonus paid to the CT that defused the bomb. */
  defuseBonus: number;
  /** Kill reward by weapon id (round-start kill reward, CS style). */
  killReward: Partial<Record<WeaponId, number>>;
  defaultKillReward: number;
}

export interface BuyItemDef {
  id: BuyItemId;
  label: string;
  price: number;
  kind: 'primary' | 'secondary' | 'armor' | 'defuse' | 'grenade' | 'knifeSkin';
  /** Section header in the buy popup. */
  category: string;
  weaponId?: WeaponId;
  teamOnly?: 'ct' | 't';
  /** Grenade weapon id for kind === 'grenade'. */
  grenadeType?: GrenadeWeaponId;
  /** Knife skin id for kind === 'knifeSkin'. */
  knifeSkin?: string;
}

export type BuyItemId = string;

export const BUY_CATEGORY_ORDER: readonly string[] = [
  '手枪',
  '冲锋枪',
  '步枪',
  '狙击枪',
  '霰弹枪',
  '机枪',
  '投掷物',
  '装备',
  '刀皮',
];

const WEAPON_CATEGORY_LABEL: Record<WeaponCategory, string> = {
  pistol: '手枪',
  smg: '冲锋枪',
  rifle: '步枪',
  sniper: '狙击枪',
  shotgun: '霰弹枪',
  lmg: '机枪',
  knife: '刀皮',
  grenade: '投掷物',
};

/** CS:GO-style shop prices: [weaponId, price, teamOnly?]. */
const GUN_SHOP: ReadonlyArray<[WeaponId, number, ('ct' | 't')?]> = [
  // Pistols
  ['glock18', 200, 't'],
  ['p2000', 200, 'ct'],
  ['dual_berettas', 300],
  ['p250', 300],
  ['five_seven', 500, 'ct'],
  ['tec9', 500, 't'],
  ['cz75', 500],
  ['r8_revolver', 600],
  // SMGs
  ['mp9', 1250, 'ct'],
  ['mac10', 1050, 't'],
  ['mp7', 1500],
  ['mp5sd', 1500],
  ['ump45', 1200],
  ['p90', 2350],
  ['bizon', 1400],
  // Rifles
  ['galil', 1800, 't'],
  ['famas', 2050, 'ct'],
  ['m4a4', 3100, 'ct'],
  ['sg553', 3000, 't'],
  ['aug', 3300, 'ct'],
  ['ssg08', 1700],
  ['g3sg1', 5000, 't'],
  ['scar20', 5000, 'ct'],
  // Heavy
  ['nova', 1050],
  ['xm1014', 2000],
  ['mag7', 1300, 'ct'],
  ['sawedoff', 1100, 't'],
  ['m249', 5200],
  ['negev', 1700],
  // Grenades
  ['smoke', 300],
  ['molotov', 400, 't'],
  ['incendiary', 600, 'ct'],
  ['decoy', 50],
];

function buildBuyItems(): Record<string, BuyItemDef> {
  const items: Record<string, BuyItemDef> = {
    ak47: { id: 'ak47', label: 'AK-47', price: 2700, kind: 'primary', category: '步枪', weaponId: 'ak47', teamOnly: 't' },
    m4a1: { id: 'm4a1', label: 'M4A1-S', price: 3100, kind: 'primary', category: '步枪', weaponId: 'm4a1', teamOnly: 'ct' },
    awp: { id: 'awp', label: 'AWP', price: 4750, kind: 'primary', category: '狙击枪', weaponId: 'awp' },
    usp: { id: 'usp', label: 'USP-S', price: 200, kind: 'secondary', category: '手枪', weaponId: 'usp', teamOnly: 'ct' },
    deagle: { id: 'deagle', label: 'Desert Eagle', price: 700, kind: 'secondary', category: '手枪', weaponId: 'deagle' },
    armor: { id: 'armor', label: '防弹衣 (Kevlar)', price: 650, kind: 'armor', category: '装备' },
    defuse: { id: 'defuse', label: '拆弹器', price: 400, kind: 'defuse', category: '装备', teamOnly: 'ct' },
    he: { id: 'he', label: '高爆手雷 HE', price: 300, kind: 'grenade', category: '投掷物', grenadeType: 'he' },
    flash: { id: 'flash', label: '闪光弹 Flashbang', price: 200, kind: 'grenade', category: '投掷物', grenadeType: 'flash' },
  };
  for (const [weaponId, price, teamOnly] of GUN_SHOP) {
    const def = WEAPONS[weaponId];
    if (!def || items[weaponId]) continue;
    const cat = getWeaponCategory(weaponId);
    if (cat === 'grenade') {
      items[weaponId] = {
        id: weaponId,
        label: def.name,
        price,
        kind: 'grenade',
        category: '投掷物',
        grenadeType: weaponId as GrenadeWeaponId,
        teamOnly,
      };
    } else {
      items[weaponId] = {
        id: weaponId,
        label: def.name,
        price,
        kind: cat === 'pistol' ? 'secondary' : 'primary',
        category: WEAPON_CATEGORY_LABEL[cat],
        weaponId,
        teamOnly,
      };
    }
  }
  for (const skin of KNIFE_SKINS) {
    items[skin.id] = {
      id: skin.id,
      label: skin.name,
      price: skin.price,
      kind: 'knifeSkin',
      category: '刀皮',
      weaponId: 'knife',
      knifeSkin: skin.id,
    };
  }
  return items;
}

export const BUY_ITEMS: Record<BuyItemId, BuyItemDef> = buildBuyItems();

/** Grenade lingering effects (smoke cloud / Molotov fire) shared by server & client. */
export const GRENADE_CONFIG = {
  smokeRadiusM: 4.0,
  smokeDurationSec: 14,
  fireRadiusM: 3.4,
  fireDurationSec: 7,
  fireDamagePerTick: 8,
  fireTickSec: 0.25,
} as const;

// ============================================================================
// Damage model
// ============================================================================
export interface DamageModelConfig {
  partMultipliers: {
    head: number;
    chest: number;
    abdomen: number;
    legs: number;
    arms: number;
  };
  /** Armor absorbs this fraction of incoming damage (before durability runs out). */
  armorAbsorbFraction: number;
  /** Damage dealt to armor durability is 1:1 with absorbed HP damage. */
  armorDurabilityLossPerDamage: number;
  /** Hit priority when raycast distances tie (higher wins). */
  partPriority: Record<'head' | 'chest' | 'abdomen' | 'legs' | 'arms', number>;
}

export const DAMAGE_MODEL: DamageModelConfig = {
  partMultipliers: {
    head: 4.0,
    chest: 1.0,
    abdomen: 1.0,
    legs: 0.75,
    arms: 0.9,
  },
  armorAbsorbFraction: 0.5,
  armorDurabilityLossPerDamage: 1.0,
  partPriority: { head: 5, chest: 4, abdomen: 3, legs: 2, arms: 1 },
};

/** Distance falloff: evaluate segments in order, first whose maxDist >= distance applies. */
export interface DistanceSegment {
  maxDist: number;
  mult: number;
}

export interface RecoilPatternEntry {
  /** Upward pitch kick in degrees. */
  pitchDeg: number;
  /** Horizontal yaw kick in degrees (positive = left/CCW in this engine's yaw convention). */
  yawDeg: number;
}

export interface TacticalWeaponStats {
  damage: number;
  headshotMultiplier: number;
  fireRateRpm: number;
  magSize: number;
  reserveAmmo: number;
  reloadTimeSec: number;
  automatic: boolean;
  baseSpread: number;
  moveSpread: number;
  airSpread: number;
  crouchSpreadMult: number;
  scopeSpreadMult?: number;
  recoilPitch: number;
  recoilYaw: number;
  moveSpeedMult: number;
  scopeMoveSpeedMult?: number;
  range: number;
  canScope: boolean;
  scopeFov: number;
  deployTimeSec: number;
  distanceSegments: DistanceSegment[];
  /** Number of thin surfaces the bullet may pass through. */
  wallPenetrationCount: number;
  /** Max penetrable surface thickness in meters. */
  wallPenetrationPower: number;
  /** Fixed first-10-shots recoil pattern (CS style, learnable). */
  recoilPattern: RecoilPatternEntry[];
  /** Random recoil bounds after the fixed pattern ends (degrees per shot). */
  recoilRandom: { pitchMin: number; pitchMax: number; yawMin: number; yawMax: number };
  /** Extra spread added per consecutive shot (radians). */
  spreadPerShot: number;
  /** Exponential decay rate of spray bloom once firing stops (1/s). */
  spreadDecayPerSec: number;
  /** After this idle time, recoil recovery starts. */
  recoilRecoverDelaySec: number;
  /** Fraction of accumulated recoil recovered within recoverDelaySec of stopping. */
  recoilRecoverFraction: number;
}

// ============================================================================
// Weapon balance for tactical / bomb mode (Prompt 3 values)
// ============================================================================
const AK_PATTERN: RecoilPatternEntry[] = [
  { pitchDeg: 1.5, yawDeg: 0.0 },
  { pitchDeg: 2.0, yawDeg: 0.18 },
  { pitchDeg: 2.1, yawDeg: -0.22 },
  { pitchDeg: 2.2, yawDeg: 0.32 },
  { pitchDeg: 2.3, yawDeg: 0.25 },
  { pitchDeg: 2.3, yawDeg: -0.4 },
  { pitchDeg: 2.2, yawDeg: -0.25 },
  { pitchDeg: 2.0, yawDeg: 0.45 },
  { pitchDeg: 1.9, yawDeg: -0.35 },
  { pitchDeg: 1.5, yawDeg: 0.2 },
];

const M4_PATTERN: RecoilPatternEntry[] = [
  { pitchDeg: 1.5, yawDeg: 0.0 },
  { pitchDeg: 1.8, yawDeg: -0.15 },
  { pitchDeg: 2.0, yawDeg: 0.2 },
  { pitchDeg: 2.1, yawDeg: -0.28 },
  { pitchDeg: 2.2, yawDeg: -0.22 },
  { pitchDeg: 2.2, yawDeg: 0.36 },
  { pitchDeg: 2.1, yawDeg: 0.22 },
  { pitchDeg: 2.0, yawDeg: -0.4 },
  { pitchDeg: 1.8, yawDeg: 0.3 },
  { pitchDeg: 1.5, yawDeg: -0.2 },
];

const AWP_PATTERN: RecoilPatternEntry[] = [
  { pitchDeg: 4.0, yawDeg: 0.1 },
  { pitchDeg: 1.5, yawDeg: -0.1 },
  { pitchDeg: 1.2, yawDeg: 0.1 },
  { pitchDeg: 1.0, yawDeg: -0.05 },
  { pitchDeg: 0.9, yawDeg: 0.05 },
  { pitchDeg: 0.8, yawDeg: 0.0 },
  { pitchDeg: 0.8, yawDeg: 0.0 },
  { pitchDeg: 0.8, yawDeg: 0.0 },
  { pitchDeg: 0.8, yawDeg: 0.0 },
  { pitchDeg: 0.8, yawDeg: 0.0 },
];

const DEFAULT_DISTANCE_SEGMENTS: DistanceSegment[] = [
  { maxDist: 20, mult: 1.0 },
  { maxDist: 40, mult: 0.9 },
  { maxDist: 999, mult: 0.8 },
];

export const TACTICAL_WEAPONS: Partial<Record<WeaponId, TacticalWeaponStats>> = {
  ak47: {
    damage: 36,
    headshotMultiplier: 4.0,
    fireRateRpm: 600,
    magSize: 30,
    reserveAmmo: 90,
    reloadTimeSec: 2.5,
    automatic: true,
    baseSpread: 0.0,
    moveSpread: 0.06,
    airSpread: 0.13,
    crouchSpreadMult: 0.75,
    recoilPitch: 0.026,
    recoilYaw: 0.01,
    moveSpeedMult: 0.92,
    range: 160,
    canScope: false,
    scopeFov: 75,
    deployTimeSec: 0.65,
    // near chest 36, far chest ~28 (36 * 0.78 = 28.08), near head 144 (~143 ref)
    distanceSegments: [
      { maxDist: 15, mult: 1.0 },
      { maxDist: 35, mult: 0.9 },
      { maxDist: 999, mult: 0.78 },
    ],
    wallPenetrationCount: 1,
    wallPenetrationPower: 0.08,
    recoilPattern: AK_PATTERN,
    recoilRandom: { pitchMin: 1.6, pitchMax: 2.6, yawMin: -0.6, yawMax: 0.6 },
    spreadPerShot: 0.0075,
    spreadDecayPerSec: 5.5,
    recoilRecoverDelaySec: 0.35,
    recoilRecoverFraction: 0.7,
  },
  m4a1: {
    damage: 33,
    headshotMultiplier: 4.0,
    fireRateRpm: 666,
    magSize: 30,
    reserveAmmo: 90,
    reloadTimeSec: 3.1,
    automatic: true,
    baseSpread: 0.0,
    moveSpread: 0.05,
    airSpread: 0.12,
    crouchSpreadMult: 0.72,
    recoilPitch: 0.022,
    recoilYaw: 0.008,
    moveSpeedMult: 0.94,
    range: 160,
    canScope: false,
    scopeFov: 75,
    deployTimeSec: 0.6,
    distanceSegments: [
      { maxDist: 15, mult: 1.0 },
      { maxDist: 40, mult: 0.9 },
      { maxDist: 999, mult: 0.8 },
    ],
    wallPenetrationCount: 1,
    wallPenetrationPower: 0.08,
    recoilPattern: M4_PATTERN,
    recoilRandom: { pitchMin: 1.5, pitchMax: 2.4, yawMin: -0.6, yawMax: 0.6 },
    spreadPerShot: 0.0062,
    spreadDecayPerSec: 6.0,
    recoilRecoverDelaySec: 0.35,
    recoilRecoverFraction: 0.7,
  },
  awp: {
    // High enough to stay a guaranteed one-shot to the chest even through 50% armor absorption
    damage: 210,
    headshotMultiplier: 4.0,
    fireRateRpm: 41,
    magSize: 10,
    reserveAmmo: 30,
    reloadTimeSec: 3.7,
    automatic: false,
    baseSpread: 0.06,
    moveSpread: 0.08,
    airSpread: 0.16,
    crouchSpreadMult: 0.75,
    scopeSpreadMult: 0.0008,
    recoilPitch: 0.06,
    recoilYaw: 0.006,
    moveSpeedMult: 0.8,
    scopeMoveSpeedMult: 0.3,
    range: 220,
    canScope: true,
    scopeFov: 40,
    deployTimeSec: 0.85,
    // keeps armored chest one-shot at all ranges (210 * 0.96 = 201.6 -> 100.8 hp after armor > 100)
    distanceSegments: [
      { maxDist: 30, mult: 1.0 },
      { maxDist: 60, mult: 0.98 },
      { maxDist: 999, mult: 0.96 },
    ],
    wallPenetrationCount: 1,
    wallPenetrationPower: 0.2,
    recoilPattern: AWP_PATTERN,
    recoilRandom: { pitchMin: 0.6, pitchMax: 1.2, yawMin: -0.3, yawMax: 0.3 },
    spreadPerShot: 0.02,
    spreadDecayPerSec: 5.0,
    recoilRecoverDelaySec: 0.35,
    recoilRecoverFraction: 0.7,
  },
  usp: {
    damage: 28,
    headshotMultiplier: 4.0,
    fireRateRpm: 360,
    magSize: 12,
    reserveAmmo: 48,
    reloadTimeSec: 1.8,
    automatic: false,
    baseSpread: 0.0,
    moveSpread: 0.03,
    airSpread: 0.07,
    crouchSpreadMult: 0.7,
    recoilPitch: 0.016,
    recoilYaw: 0.006,
    moveSpeedMult: 1.0,
    range: 120,
    canScope: false,
    scopeFov: 75,
    deployTimeSec: 0.45,
    distanceSegments: DEFAULT_DISTANCE_SEGMENTS,
    wallPenetrationCount: 0,
    wallPenetrationPower: 0,
    recoilPattern: [
      { pitchDeg: 1.1, yawDeg: 0 },
      { pitchDeg: 1.0, yawDeg: 0.1 },
      { pitchDeg: 1.0, yawDeg: -0.12 },
      { pitchDeg: 0.9, yawDeg: 0.12 },
      { pitchDeg: 0.9, yawDeg: -0.1 },
      { pitchDeg: 0.9, yawDeg: 0.1 },
      { pitchDeg: 0.8, yawDeg: -0.1 },
      { pitchDeg: 0.8, yawDeg: 0.08 },
      { pitchDeg: 0.8, yawDeg: -0.08 },
      { pitchDeg: 0.8, yawDeg: 0.05 },
    ],
    recoilRandom: { pitchMin: 0.6, pitchMax: 1.0, yawMin: -0.25, yawMax: 0.25 },
    spreadPerShot: 0.006,
    spreadDecayPerSec: 6.0,
    recoilRecoverDelaySec: 0.35,
    recoilRecoverFraction: 0.7,
  },
  deagle: {
    damage: 54,
    headshotMultiplier: 4.0,
    fireRateRpm: 220,
    magSize: 7,
    reserveAmmo: 35,
    reloadTimeSec: 2.1,
    automatic: false,
    baseSpread: 0.0,
    moveSpread: 0.055,
    airSpread: 0.11,
    crouchSpreadMult: 0.65,
    recoilPitch: 0.036,
    recoilYaw: 0.012,
    moveSpeedMult: 0.96,
    range: 130,
    canScope: false,
    scopeFov: 75,
    deployTimeSec: 0.55,
    distanceSegments: [
      { maxDist: 15, mult: 1.0 },
      { maxDist: 35, mult: 0.9 },
      { maxDist: 999, mult: 0.8 },
    ],
    wallPenetrationCount: 0,
    wallPenetrationPower: 0,
    recoilPattern: [
      { pitchDeg: 2.2, yawDeg: 0 },
      { pitchDeg: 1.6, yawDeg: 0.2 },
      { pitchDeg: 1.4, yawDeg: -0.2 },
      { pitchDeg: 1.2, yawDeg: 0.18 },
      { pitchDeg: 1.2, yawDeg: -0.15 },
      { pitchDeg: 1.1, yawDeg: 0.12 },
      { pitchDeg: 1.0, yawDeg: -0.1 },
      { pitchDeg: 1.0, yawDeg: 0.1 },
      { pitchDeg: 0.9, yawDeg: -0.08 },
      { pitchDeg: 0.9, yawDeg: 0.06 },
    ],
    recoilRandom: { pitchMin: 0.8, pitchMax: 1.4, yawMin: -0.35, yawMax: 0.35 },
    spreadPerShot: 0.012,
    spreadDecayPerSec: 5.0,
    recoilRecoverDelaySec: 0.35,
    recoilRecoverFraction: 0.7,
  },
};


// --- Remaining CS:GO arsenal: derive tactical stats from the base WeaponDef table ---
const TACTICAL_CATEGORY_DEFAULTS: Record<
  Exclude<WeaponCategory, 'knife' | 'grenade'>,
  {
    firstKick: number;
    totalKick: number;
    dist: DistanceSegment[];
    penCount: number;
    penPower: number;
    yawMax: number;
  }
> = {
  rifle: { firstKick: 1.4, totalKick: 19.2, dist: [{ maxDist: 15, mult: 1.0 }, { maxDist: 35, mult: 0.9 }, { maxDist: 999, mult: 0.78 }], penCount: 1, penPower: 0.08, yawMax: 0.45 },
  sniper: { firstKick: 4.0, totalKick: 13, dist: [{ maxDist: 30, mult: 1.0 }, { maxDist: 60, mult: 0.98 }, { maxDist: 999, mult: 0.96 }], penCount: 1, penPower: 0.2, yawMax: 0.15 },
  smg: { firstKick: 1.1, totalKick: 12.5, dist: [{ maxDist: 10, mult: 1.0 }, { maxDist: 25, mult: 0.85 }, { maxDist: 999, mult: 0.7 }], penCount: 0, penPower: 0, yawMax: 0.35 },
  pistol: { firstKick: 1.0, totalKick: 10.5, dist: [{ maxDist: 10, mult: 1.0 }, { maxDist: 25, mult: 0.85 }, { maxDist: 999, mult: 0.7 }], penCount: 0, penPower: 0, yawMax: 0.3 },
  shotgun: { firstKick: 3.0, totalKick: 20, dist: [{ maxDist: 8, mult: 1.0 }, { maxDist: 16, mult: 0.7 }, { maxDist: 999, mult: 0.4 }], penCount: 0, penPower: 0, yawMax: 0.5 },
  lmg: { firstKick: 1.5, totalKick: 22, dist: [{ maxDist: 20, mult: 1.0 }, { maxDist: 40, mult: 0.9 }, { maxDist: 999, mult: 0.8 }], penCount: 1, penPower: 0.1, yawMax: 0.5 },
};

function buildTacticalRecoilPattern(
  first: number,
  total: number,
  yawMax: number,
  seed: number,
): RecoilPatternEntry[] {
  const shape = [0.42, 0.58, 0.72, 0.84, 0.96, 1.0, 0.92, 0.82, 0.68, 0.52];
  const yawSeq = [0, 0.5, -0.7, 0.9, 0.4, -1, -0.6, 1, -0.8, 0.3];
  const rest = Math.max(0.2, total - first);
  const restShape = shape.slice(1);
  const sum = restShape.reduce((a, b) => a + b, 0);
  const out: RecoilPatternEntry[] = [{ pitchDeg: first, yawDeg: 0 }];
  for (let i = 1; i < 10; i++) {
    out.push({
      pitchDeg: Number(((rest * restShape[i - 1]) / sum).toFixed(2)),
      yawDeg: Number((yawSeq[(i + seed) % 10] * yawMax).toFixed(2)),
    });
  }
  return out;
}

let tacticalSeed = 0;
for (const wid of [...PRIMARY_WEAPONS, ...SECONDARY_WEAPONS]) {
  if (TACTICAL_WEAPONS[wid]) continue;
  const def = WEAPONS[wid];
  const cat = getWeaponCategory(wid);
  if (cat === 'knife' || cat === 'grenade') continue;
  const defaults = TACTICAL_CATEGORY_DEFAULTS[cat];
  tacticalSeed += 1;
  TACTICAL_WEAPONS[wid] = {
    damage: def.damage,
    headshotMultiplier: def.headshotMultiplier,
    fireRateRpm: def.fireRateRpm,
    magSize: def.magSize,
    reserveAmmo: def.reserveAmmo,
    reloadTimeSec: def.reloadTimeSec,
    automatic: def.automatic,
    baseSpread: def.baseSpread,
    moveSpread: def.moveSpread,
    airSpread: def.airSpread,
    crouchSpreadMult: def.crouchSpreadMult,
    scopeSpreadMult: def.scopeSpreadMult,
    recoilPitch: def.recoilPitch,
    recoilYaw: def.recoilYaw,
    moveSpeedMult: def.moveSpeedMult,
    scopeMoveSpeedMult: def.scopeMoveSpeedMult,
    range: def.range,
    canScope: def.canScope,
    scopeFov: def.scopeFov,
    deployTimeSec: def.deployTimeSec,
    distanceSegments: defaults.dist,
    wallPenetrationCount: defaults.penCount,
    wallPenetrationPower: defaults.penPower,
    recoilPattern: buildTacticalRecoilPattern(
      defaults.firstKick,
      defaults.totalKick,
      defaults.yawMax,
      tacticalSeed,
    ),
    recoilRandom: {
      pitchMin: defaults.firstKick * 0.7,
      pitchMax: defaults.firstKick * 1.5,
      yawMin: -defaults.yawMax,
      yawMax: defaults.yawMax,
    },
    spreadPerShot: Math.min(0.02, Math.max(0.004, def.recoilPitch * 0.3)),
    spreadDecayPerSec: 5.5,
    recoilRecoverDelaySec: 0.35,
    recoilRecoverFraction: 0.7,
  };
}

/** Runtime debug overrides (set from in-game debug panel; server & client apply separately). */
export interface WeaponDebugOverride {
  damage?: number;
  fireRateRpm?: number;
  headshotMultiplier?: number;
  reloadTimeSec?: number;
  magSize?: number;
}

const debugOverrides: Partial<Record<WeaponId, WeaponDebugOverride>> = {};

export function setWeaponDebugOverride(weaponId: WeaponId, patch: WeaponDebugOverride): void {
  const prev = debugOverrides[weaponId] ?? {};
  debugOverrides[weaponId] = { ...prev, ...patch };
}

export function resetWeaponDebugOverrides(): void {
  for (const key of Object.keys(debugOverrides) as WeaponId[]) {
    delete debugOverrides[key];
  }
}

export function getWeaponDebugOverride(weaponId: WeaponId): WeaponDebugOverride | undefined {
  return debugOverrides[weaponId];
}

function getTacticalStatsRaw(weaponId: WeaponId): TacticalWeaponStats | null {
  const base = TACTICAL_WEAPONS[weaponId];
  if (!base) return null;
  const ov = debugOverrides[weaponId];
  if (!ov) return base;
  return {
    ...base,
    damage: ov.damage ?? base.damage,
    fireRateRpm: ov.fireRateRpm ?? base.fireRateRpm,
    headshotMultiplier: ov.headshotMultiplier ?? base.headshotMultiplier,
    reloadTimeSec: ov.reloadTimeSec ?? base.reloadTimeSec,
    magSize: ov.magSize ?? base.magSize,
  };
}

export function getTacticalWeaponStats(weaponId: WeaponId): TacticalWeaponStats | null {
  return getTacticalStatsRaw(weaponId);
}

/**
 * Effective WeaponDef for a game mode. For non-bomb modes this returns the legacy
 * WEAPONS entry unchanged (unless a debug override is active), so existing TDM/FFA
 * logic keeps its exact original values.
 */
export function getEffectiveWeapon(weaponId: WeaponId, mode: 'tdm' | 'ffa' | 'bomb'): WeaponDef {
  const base = WEAPONS[weaponId];
  const stats = getTacticalStatsRaw(weaponId);
  if (mode !== 'bomb' || !stats) {
    const ov = debugOverrides[weaponId];
    if (!ov) return base;
    return {
      ...base,
      damage: ov.damage ?? base.damage,
      fireRateRpm: ov.fireRateRpm ?? base.fireRateRpm,
      reloadTimeSec: ov.reloadTimeSec ?? base.reloadTimeSec,
      magSize: ov.magSize ?? base.magSize,
    };
  }
  return {
    ...base,
    damage: stats.damage,
    headshotMultiplier: stats.headshotMultiplier,
    headDamage: Math.round(stats.damage * stats.headshotMultiplier),
    fireRateRpm: stats.fireRateRpm,
    magSize: stats.magSize,
    reserveAmmo: stats.reserveAmmo,
    reloadTimeSec: stats.reloadTimeSec,
    automatic: stats.automatic,
    baseSpread: stats.baseSpread,
    moveSpread: stats.moveSpread,
    airSpread: stats.airSpread,
    crouchSpreadMult: stats.crouchSpreadMult,
    scopeSpreadMult: stats.scopeSpreadMult,
    recoilPitch: stats.recoilPitch,
    recoilYaw: stats.recoilYaw,
    moveSpeedMult: stats.moveSpeedMult,
    scopeMoveSpeedMult: stats.scopeMoveSpeedMult,
    range: stats.range,
    canScope: stats.canScope,
    scopeFov: stats.scopeFov,
    deployTimeSec: stats.deployTimeSec,
  };
}

/** Convenience helpers for catalog / docs. */
export function getWeaponSlotForId(id: WeaponId): WeaponSlot {
  return WEAPONS[id].slot;
}

export function isHitscanWeaponId(id: WeaponId): boolean {
  return (WEAPONS[id].kind as WeaponKind) === 'hitscan';
}

// ============================================================================
// Material penetration (Prompt 4: bullets don't pass players, can pass wood / thin metal)
// ============================================================================
export interface MaterialPenetrationDef {
  penetrable: boolean;
  /** Effective surface thickness in meters. */
  thicknessM: number;
  /** Damage retained after passing through. */
  damageRetention: number;
}

export const MATERIAL_PENETRATION: Record<BoxMaterial, MaterialPenetrationDef> = {
  sand_ground: { penetrable: false, thicknessM: 1.0, damageRetention: 0 },
  sandstone: { penetrable: false, thicknessM: 0.5, damageRetention: 0 },
  concrete: { penetrable: false, thicknessM: 0.5, damageRetention: 0 },
  brick: { penetrable: false, thicknessM: 0.5, damageRetention: 0 },
  wall_dark: { penetrable: false, thicknessM: 0.5, damageRetention: 0 },
  floor_tile: { penetrable: false, thicknessM: 0.5, damageRetention: 0 },
  accent_ct: { penetrable: false, thicknessM: 0.5, damageRetention: 0 },
  accent_t: { penetrable: false, thicknessM: 0.5, damageRetention: 0 },
  crate_wood: { penetrable: true, thicknessM: 0.06, damageRetention: 0.65 },
  crate_metal: { penetrable: true, thicknessM: 0.12, damageRetention: 0.45 },
  site_mark_a: { penetrable: false, thicknessM: 0.5, damageRetention: 0 },
  site_mark_b: { penetrable: false, thicknessM: 0.5, damageRetention: 0 },
};

// ============================================================================
// Hitbox layout (prompt 4: head, chest, abdomen, legs, arms)
// ============================================================================
export interface HitboxLayoutConfig {
  headHeightM: number;
  headHalfExtentM: number;
  chestTopFromTopM: number;
  chestBottomFrac: number;
  abdomenBottomFrac: number;
  legsHalfExtentM: number;
  torsoHalfExtentM: number;
  armHalfExtentM: number;
  armThicknessM: number;
  armMinFrac: number;
  armMaxFrac: number;
}

export const HITBOX_LAYOUT: HitboxLayoutConfig = {
  headHeightM: 0.32,
  headHalfExtentM: 0.18,
  chestTopFromTopM: 0.0, // chest top == head bottom
  chestBottomFrac: 0.62,
  abdomenBottomFrac: 0.42,
  legsHalfExtentM: 0.32,
  torsoHalfExtentM: 0.36,
  armHalfExtentM: 0.14,
  armThicknessM: 0.15,
  armMinFrac: 0.5,
  armMaxFrac: 0.84,
};

// ============================================================================
// Movement (Source-style, Prompt 4)
// ============================================================================
export interface MovementConfig {
  /** 250 u/s. */
  maxSpeed: number;
  /** 85 u/s. */
  crouchSpeed: number;
  /** 130 u/s (Shift walk). */
  walkSpeed: number;
  accelerate: number;
  friction: number;
  /** Speed below which friction snaps horizontal velocity to zero. */
  stopSpeed: number;
  airAccelerate: number;
  /** Air strafing wish-speed cap (30 u/s = 0.3 m/s). */
  airSpeedCap: number;
  /** 800 u/s^2. */
  gravity: number;
  /** 301 u/s (jump apex ~57 u = 0.57 m). */
  jumpSpeed: number;
  playerRadius: number;
  standHeight: number;
  crouchHeight: number;
  eyeHeight: number;
  eyeCrouchHeight: number;
  /** Smooth crouch height interpolation duration (s). */
  crouchTransitionSec: number;
  /** <= 45 u step up. */
  stepHeight: number;
  /** Landing penalty: fall speed threshold & duration range. */
  landingMinFallSpeed: number;
  landingMaxFallSpeed: number;
  landingPenaltyMinSec: number;
  landingPenaltyMaxSec: number;
  landingSlowMult: number;
  /** Camera shake on taking damage (visual). */
  hitShakeIntensity: number;
}

export const MOVEMENT_CONFIG: MovementConfig = {
  maxSpeed: 2.5,
  crouchSpeed: 0.85,
  walkSpeed: 1.3,
  accelerate: 5.5,
  friction: 5.2,
  stopSpeed: 0.1,
  airAccelerate: 12,
  airSpeedCap: 0.3,
  gravity: 8.0,
  jumpSpeed: 3.01,
  playerRadius: 0.4,
  standHeight: 1.8,
  crouchHeight: 1.2,
  eyeHeight: 1.58,
  eyeCrouchHeight: 1.0,
  crouchTransitionSec: 0.12,
  stepHeight: 0.45,
  landingMinFallSpeed: 4.5,
  landingMaxFallSpeed: 9.0,
  landingPenaltyMinSec: 0.2,
  landingPenaltyMaxSec: 0.4,
  landingSlowMult: 0.6,
  hitShakeIntensity: 0.16,
};

// ============================================================================
// Round & economy values
// ============================================================================
export const ROUND_CONFIG: RoundConfig = {
  warmupSec: 3,
  buyTimeSec: 20,
  roundTimeSec: 115,
  bombTimerSec: 40,
  roundEndSec: 5,
  roundsToWin: 8,
  roundStartProtectionSec: 2,
  plantTimeSec: 3.2,
  defuseTimeSec: 10,
  defuseKitTimeSec: 5,
  defuseRangeM: 2.4,
  bombPickupRangeM: 1.3,
  bombDamageRadiusM: 8,
  bombDamage: 500,
};

export const ECONOMY_CONFIG: EconomyConfig = {
  startMoney: 800,
  maxMoney: 16000,
  winReward: 3250,
  lossRewards: [1400, 1900, 2400, 2900, 3400],
  plantBonusWin: 300,
  plantBonusLoss: 800,
  defuseBonus: 300,
  killReward: {
    ak47: 300,
    m4a1: 300,
    awp: 100,
    usp: 300,
    deagle: 300,
    knife: 1500,
    he: 300,
    flash: 300,
  },
  defaultKillReward: 300,
};

// ============================================================================
// Visual / post-processing / HUD defaults (Prompt 5)
// ============================================================================
export const VISUAL_CONFIG = {
  // Fixed manual exposure (no auto exposure)
  exposure: 1.0,
  // Sun ~5500K, elevation 45-60 deg
  sunColor: '#fff5e8',
  sunIntensity: 1.9,
  sunDir: { x: 0.45, y: 0.8, z: 0.4 } as Vec3,
  skyColor: '#9fb8cc',
  fogColor: '#c9c2b4',
  fogNear: 48,
  fogFar: 120,
  hemisphereSky: '#fff2dc',
  hemisphereGround: '#c9b089',
  hemisphereIntensity: 1.25,
  fillColor: '#c6e0f8',
  fillIntensity: 0.5,
  // Indoor warm point lights (B tunnels, catwalk, lower tunnels) — dimmer than outdoors
  indoorLightColor: '#ffb870',
  indoorLightIntensity: 6.0,
  indoorLightDistance: 14,
  indoorLightHeight: 3.2,
  // Rendering
  pixelRatioCap: 2,
  antialias: true,
  // CSS post grade (fixed, no auto-exposure / blur / DOF / CA / lens flare)
  cssFilter: 'contrast(1.06) saturate(0.94)',
  crosshair: {
    color: '#5cff9a',
    size: 10,
    thickness: 2,
    gap: 4,
  },
  hud: {
    scale: 1.0,
    opacity: 1.0,
  },
} as const;

export const HUD_CUSTOMIZATION_LIMITS = {
  crosshairSize: { min: 4, max: 24, step: 1 },
  crosshairGap: { min: 0, max: 18, step: 1 },
  hudScale: { min: 0.75, max: 1.35, step: 0.05 },
  hudOpacity: { min: 0.35, max: 1.0, step: 0.05 },
} as const;

/** 5 readability check points on dust2_bomb (Prompt 5 checklist). */
export const READABILITY_CHECKPOINTS = [
  { id: 'a_long_entrance', label: 'A 大入口', x: 33, y: 1.6, z: 22, yaw: 0 },
  { id: 'mid_doors', label: '中门', x: 0, y: 1.6, z: 4, yaw: 0 },
  { id: 'b_tunnel_exit', label: 'B 洞出口', x: -14, y: 1.6, z: 2, yaw: 0 },
  { id: 'catwalk', label: 'A 小出口', x: 20, y: 1.6, z: -12, yaw: -Math.PI / 2 },
  { id: 'a_platform', label: 'A 平台', x: 35, y: 2.8, z: -16.5, yaw: Math.PI },
] as const;
