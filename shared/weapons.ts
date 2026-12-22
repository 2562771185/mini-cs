export type PrimaryWeaponId =
  | 'ak47'
  | 'm4a1'
  | 'awp'
  | 'mp5'
  | 'p90'
  | 'nova'
  | 'xm1014';
export type SecondaryWeaponId = 'usp' | 'deagle';
export type GrenadeWeaponId = 'he' | 'flash' | 'smoke';
export type WeaponId =
  | PrimaryWeaponId
  | SecondaryWeaponId
  | 'knife'
  | GrenadeWeaponId
  | 'c4';

export type WeaponSlot = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type WeaponKind = 'hitscan' | 'melee' | 'grenade' | 'c4';
export type WeaponCategory =
  | 'rifle'
  | 'smg'
  | 'shotgun'
  | 'sniper'
  | 'pistol'
  | 'melee'
  | 'grenade'
  | 'equipment';

export type WeaponPreset = 'all' | 'awp_only' | 'pistol_only' | 'knife_only';
export type BuyableItem =
  | PrimaryWeaponId
  | SecondaryWeaponId
  | 'he'
  | 'flash'
  | 'smoke'
  | 'kevlar'
  | 'kevlar_helmet';

export interface WeaponDef {
  id: WeaponId;
  name: string;
  shortName: string;
  slot: WeaponSlot;
  kind: WeaponKind;
  category: WeaponCategory;
  damage: number;
  headshotMultiplier: number;
  headDamage: number;
  fireRateRpm: number;
  magSize: number;
  reserveAmmo: number;
  reloadTimeSec: number;
  automatic: boolean;
  /** Standing first-shot spread (radians). */
  baseSpread: number;
  /** Additional spread at full movement speed (radians). */
  moveSpread: number;
  /** Additional spread while airborne (radians). */
  airSpread: number;
  /** Spread multiplier while crouched. */
  crouchSpreadMult: number;
  /** Spread multiplier while scoped (only for weapons with canScope). */
  scopeSpreadMult?: number;
  /** Upward pitch kick per shot (radians). */
  recoilPitch: number;
  /** Max horizontal yaw kick per shot (radians). */
  recoilYaw: number;
  /** Multiplier applied to BASE_SPEED when wielding this weapon. */
  moveSpeedMult: number;
  /** Multiplier applied to BASE_SPEED while scoped. */
  scopeMoveSpeedMult?: number;
  /** Effective max range in meters (or melee reach for knife). */
  range: number;
  canScope: boolean;
  scopeFov: number;
  deployTimeSec: number;
  /** Buy menu cost in dollars (defuse mode). */
  price: number;
  /** Cash bounty awarded per kill in dollars. */
  killReward: number;
  /** Armor penetration ratio (0..1): fraction of damage that bypasses armor/helmet. */
  armorPen: number;
  /** Number of hitscan pellets fired per shot (1 for normal guns, >1 for shotguns). */
  pellets: number;
  /** Extra per-pellet cone spread in radians (shotguns). */
  pelletSpread?: number;
  /** Grenade parameters (only set when kind === 'grenade'). */
  grenadeType?: GrenadeWeaponId;
  fuseTimeSec?: number;
  blastRadius?: number;
  maxBlindDurationSec?: number;
  smokeRadius?: number;
  smokeDurationSec?: number;
  throwSpeed?: number;
}

export const DEFAULT_FOV = 75;

// Economy & armor constants
export const KEVLAR_PRICE = 650;
export const KEVLAR_HELMET_PRICE = 1000;
export const HELMET_UPGRADE_PRICE = 350;
export const START_MONEY = 800;
export const MAX_MONEY = 16000;

export const PRIMARY_WEAPONS: readonly PrimaryWeaponId[] = [
  'ak47',
  'm4a1',
  'awp',
  'mp5',
  'p90',
  'nova',
  'xm1014',
];
export const SECONDARY_WEAPONS: readonly SecondaryWeaponId[] = ['usp', 'deagle'];
export const GRENADE_WEAPONS: readonly GrenadeWeaponId[] = ['he', 'flash', 'smoke'];

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  ak47: {
    id: 'ak47',
    name: 'AK-47',
    shortName: 'AK-47',
    slot: 1,
    kind: 'hitscan',
    category: 'rifle',
    damage: 36,
    headshotMultiplier: 3.8,
    headDamage: 137,
    fireRateRpm: 600,
    magSize: 30,
    reserveAmmo: 90,
    reloadTimeSec: 2.4,
    automatic: true,
    baseSpread: 0.008,
    moveSpread: 0.055,
    airSpread: 0.09,
    crouchSpreadMult: 0.6,
    recoilPitch: 0.028,
    recoilYaw: 0.014,
    moveSpeedMult: 0.9,
    range: 160,
    canScope: false,
    scopeFov: DEFAULT_FOV,
    deployTimeSec: 0.65,
    price: 2700,
    killReward: 300,
    armorPen: 0.775,
    pellets: 1,
  },
  m4a1: {
    id: 'm4a1',
    name: 'M4A1-S',
    shortName: 'M4A1',
    slot: 1,
    kind: 'hitscan',
    category: 'rifle',
    damage: 32,
    headshotMultiplier: 3.9,
    headDamage: 125,
    fireRateRpm: 680,
    magSize: 30,
    reserveAmmo: 90,
    reloadTimeSec: 2.2,
    automatic: true,
    baseSpread: 0.005,
    moveSpread: 0.042,
    airSpread: 0.075,
    crouchSpreadMult: 0.55,
    recoilPitch: 0.02,
    recoilYaw: 0.009,
    moveSpeedMult: 0.92,
    range: 160,
    canScope: false,
    scopeFov: DEFAULT_FOV,
    deployTimeSec: 0.6,
    price: 2900,
    killReward: 300,
    armorPen: 0.7,
    pellets: 1,
  },
  mp5: {
    id: 'mp5',
    name: 'MP5-SD',
    shortName: 'MP5',
    slot: 1,
    kind: 'hitscan',
    category: 'smg',
    damage: 26,
    headshotMultiplier: 3.5,
    headDamage: 91,
    fireRateRpm: 750,
    magSize: 30,
    reserveAmmo: 90,
    reloadTimeSec: 2.3,
    automatic: true,
    baseSpread: 0.009,
    moveSpread: 0.02,
    airSpread: 0.055,
    crouchSpreadMult: 0.65,
    recoilPitch: 0.014,
    recoilYaw: 0.008,
    moveSpeedMult: 0.98,
    range: 120,
    canScope: false,
    scopeFov: DEFAULT_FOV,
    deployTimeSec: 0.5,
    price: 1500,
    killReward: 600,
    armorPen: 0.625,
    pellets: 1,
  },
  p90: {
    id: 'p90',
    name: 'P90',
    shortName: 'P90',
    slot: 1,
    kind: 'hitscan',
    category: 'smg',
    damage: 24,
    headshotMultiplier: 3.4,
    headDamage: 82,
    fireRateRpm: 857,
    magSize: 50,
    reserveAmmo: 100,
    reloadTimeSec: 2.9,
    automatic: true,
    baseSpread: 0.013,
    moveSpread: 0.023,
    airSpread: 0.062,
    crouchSpreadMult: 0.7,
    recoilPitch: 0.015,
    recoilYaw: 0.011,
    moveSpeedMult: 0.96,
    range: 115,
    canScope: false,
    scopeFov: DEFAULT_FOV,
    deployTimeSec: 0.55,
    price: 2350,
    killReward: 300,
    armorPen: 0.69,
    pellets: 1,
  },
  nova: {
    id: 'nova',
    name: 'Nova',
    shortName: 'Nova',
    slot: 1,
    kind: 'hitscan',
    category: 'shotgun',
    damage: 24,
    headshotMultiplier: 2.5,
    headDamage: 60,
    fireRateRpm: 68,
    magSize: 8,
    reserveAmmo: 32,
    reloadTimeSec: 2.6,
    automatic: false,
    baseSpread: 0.012,
    moveSpread: 0.026,
    airSpread: 0.06,
    crouchSpreadMult: 0.85,
    recoilPitch: 0.055,
    recoilYaw: 0.012,
    moveSpeedMult: 0.93,
    range: 38,
    canScope: false,
    scopeFov: DEFAULT_FOV,
    deployTimeSec: 0.65,
    price: 1050,
    killReward: 900,
    armorPen: 0.5,
    pellets: 8,
    pelletSpread: 0.044,
  },
  xm1014: {
    id: 'xm1014',
    name: 'XM1014',
    shortName: 'XM1014',
    slot: 1,
    kind: 'hitscan',
    category: 'shotgun',
    damage: 20,
    headshotMultiplier: 2.4,
    headDamage: 48,
    fireRateRpm: 171,
    magSize: 7,
    reserveAmmo: 28,
    reloadTimeSec: 2.8,
    automatic: true,
    baseSpread: 0.016,
    moveSpread: 0.032,
    airSpread: 0.07,
    crouchSpreadMult: 0.85,
    recoilPitch: 0.044,
    recoilYaw: 0.014,
    moveSpeedMult: 0.91,
    range: 34,
    canScope: false,
    scopeFov: DEFAULT_FOV,
    deployTimeSec: 0.68,
    price: 2000,
    killReward: 900,
    armorPen: 0.8,
    pellets: 6,
    pelletSpread: 0.056,
  },
  awp: {
    id: 'awp',
    name: 'AWP',
    shortName: 'AWP',
    slot: 1,
    kind: 'hitscan',
    category: 'sniper',
    damage: 115,
    headshotMultiplier: 4.0,
    headDamage: 460,
    fireRateRpm: 42,
    magSize: 5,
    reserveAmmo: 25,
    reloadTimeSec: 3.2,
    automatic: false,
    baseSpread: 0.065,
    moveSpread: 0.08,
    airSpread: 0.14,
    crouchSpreadMult: 0.7,
    scopeSpreadMult: 0.015,
    recoilPitch: 0.065,
    recoilYaw: 0.012,
    moveSpeedMult: 0.82,
    scopeMoveSpeedMult: 0.45,
    range: 220,
    canScope: true,
    scopeFov: 25,
    deployTimeSec: 0.85,
    price: 4750,
    killReward: 100,
    armorPen: 0.975,
    pellets: 1,
  },
  usp: {
    id: 'usp',
    name: 'USP-S',
    shortName: 'USP',
    slot: 2,
    kind: 'hitscan',
    category: 'pistol',
    damage: 28,
    headshotMultiplier: 3.6,
    headDamage: 101,
    fireRateRpm: 360,
    magSize: 12,
    reserveAmmo: 48,
    reloadTimeSec: 1.8,
    automatic: false,
    baseSpread: 0.006,
    moveSpread: 0.026,
    airSpread: 0.06,
    crouchSpreadMult: 0.65,
    recoilPitch: 0.016,
    recoilYaw: 0.006,
    moveSpeedMult: 1.0,
    range: 120,
    canScope: false,
    scopeFov: DEFAULT_FOV,
    deployTimeSec: 0.45,
    price: 200,
    killReward: 300,
    armorPen: 0.505,
    pellets: 1,
  },
  deagle: {
    id: 'deagle',
    name: 'Desert Eagle',
    shortName: 'Deagle',
    slot: 2,
    kind: 'hitscan',
    category: 'pistol',
    damage: 54,
    headshotMultiplier: 3.2,
    headDamage: 173,
    fireRateRpm: 220,
    magSize: 7,
    reserveAmmo: 35,
    reloadTimeSec: 2.1,
    automatic: false,
    baseSpread: 0.01,
    moveSpread: 0.055,
    airSpread: 0.1,
    crouchSpreadMult: 0.65,
    recoilPitch: 0.042,
    recoilYaw: 0.016,
    moveSpeedMult: 0.96,
    range: 130,
    canScope: false,
    scopeFov: DEFAULT_FOV,
    deployTimeSec: 0.55,
    price: 700,
    killReward: 300,
    armorPen: 0.93,
    pellets: 1,
  },
  knife: {
    id: 'knife',
    name: 'Combat Knife',
    shortName: 'Knife',
    slot: 3,
    kind: 'melee',
    category: 'melee',
    damage: 55,
    headshotMultiplier: 1.6,
    headDamage: 88,
    fireRateRpm: 110,
    magSize: 0,
    reserveAmmo: 0,
    reloadTimeSec: 0,
    automatic: true,
    baseSpread: 0,
    moveSpread: 0,
    airSpread: 0,
    crouchSpreadMult: 1,
    recoilPitch: 0,
    recoilYaw: 0,
    moveSpeedMult: 1.08,
    range: 2.4,
    canScope: false,
    scopeFov: DEFAULT_FOV,
    deployTimeSec: 0.35,
    price: 0,
    killReward: 1500,
    armorPen: 0.85,
    pellets: 1,
  },
  he: {
    id: 'he',
    name: 'HE Grenade',
    shortName: 'HE',
    slot: 4,
    kind: 'grenade',
    category: 'grenade',
    damage: 95,
    headshotMultiplier: 1.0,
    headDamage: 95,
    fireRateRpm: 60,
    magSize: 1,
    reserveAmmo: 0,
    reloadTimeSec: 0,
    automatic: false,
    baseSpread: 0,
    moveSpread: 0,
    airSpread: 0,
    crouchSpreadMult: 1,
    recoilPitch: 0,
    recoilYaw: 0,
    moveSpeedMult: 1.0,
    range: 30,
    canScope: false,
    scopeFov: DEFAULT_FOV,
    deployTimeSec: 0.4,
    price: 300,
    killReward: 300,
    armorPen: 0.55,
    pellets: 1,
    grenadeType: 'he',
    fuseTimeSec: 1.8,
    blastRadius: 6.5,
    throwSpeed: 18,
  },
  flash: {
    id: 'flash',
    name: 'Flashbang',
    shortName: 'Flash',
    slot: 5,
    kind: 'grenade',
    category: 'grenade',
    damage: 0,
    headshotMultiplier: 1.0,
    headDamage: 0,
    fireRateRpm: 60,
    magSize: 1,
    reserveAmmo: 0,
    reloadTimeSec: 0,
    automatic: false,
    baseSpread: 0,
    moveSpread: 0,
    airSpread: 0,
    crouchSpreadMult: 1,
    recoilPitch: 0,
    recoilYaw: 0,
    moveSpeedMult: 1.0,
    range: 30,
    canScope: false,
    scopeFov: DEFAULT_FOV,
    deployTimeSec: 0.4,
    price: 200,
    killReward: 300,
    armorPen: 1.0,
    pellets: 1,
    grenadeType: 'flash',
    fuseTimeSec: 1.5,
    blastRadius: 14.0,
    maxBlindDurationSec: 3.2,
    throwSpeed: 19,
  },
  smoke: {
    id: 'smoke',
    name: 'Smoke Grenade',
    shortName: 'Smoke',
    slot: 6,
    kind: 'grenade',
    category: 'grenade',
    damage: 0,
    headshotMultiplier: 1.0,
    headDamage: 0,
    fireRateRpm: 60,
    magSize: 1,
    reserveAmmo: 0,
    reloadTimeSec: 0,
    automatic: false,
    baseSpread: 0,
    moveSpread: 0,
    airSpread: 0,
    crouchSpreadMult: 1,
    recoilPitch: 0,
    recoilYaw: 0,
    moveSpeedMult: 1.0,
    range: 30,
    canScope: false,
    scopeFov: DEFAULT_FOV,
    deployTimeSec: 0.4,
    price: 300,
    killReward: 0,
    armorPen: 1.0,
    pellets: 1,
    grenadeType: 'smoke',
    fuseTimeSec: 1.5,
    blastRadius: 4.5,
    smokeRadius: 4.5,
    smokeDurationSec: 15,
    throwSpeed: 17,
  },
  c4: {
    id: 'c4',
    name: 'C4 Explosive',
    shortName: 'C4',
    slot: 7,
    kind: 'c4',
    category: 'equipment',
    damage: 0,
    headshotMultiplier: 1.0,
    headDamage: 0,
    fireRateRpm: 60,
    magSize: 1,
    reserveAmmo: 0,
    reloadTimeSec: 0,
    automatic: false,
    baseSpread: 0,
    moveSpread: 0,
    airSpread: 0,
    crouchSpreadMult: 1,
    recoilPitch: 0,
    recoilYaw: 0,
    moveSpeedMult: 1.0,
    range: 0,
    canScope: false,
    scopeFov: DEFAULT_FOV,
    deployTimeSec: 0.5,
    price: 0,
    killReward: 0,
    armorPen: 1.0,
    pellets: 1,
  },
};

export const WEAPON_LIST: readonly WeaponDef[] = Object.values(WEAPONS);

export const GUN_GAME_LADDER: readonly WeaponId[] = [
  'ak47',
  'm4a1',
  'mp5',
  'p90',
  'xm1014',
  'nova',
  'awp',
  'deagle',
  'usp',
  'knife',
];

export interface WeaponPresetDef {
  id: WeaponPreset;
  name: string;
  description: string;
  allowedSlots: readonly WeaponSlot[];
  allowedPrimary: readonly PrimaryWeaponId[];
  allowedSecondary: readonly SecondaryWeaponId[];
  forcedPrimary: PrimaryWeaponId | null;
  forcedSecondary: SecondaryWeaponId | null;
  allowGrenades: boolean;
}

export const WEAPON_PRESETS: Record<WeaponPreset, WeaponPresetDef> = {
  all: {
    id: 'all',
    name: '全武器',
    description: '开放全部主副武器、战术刀与投掷物',
    allowedSlots: [1, 2, 3, 4, 5, 6, 7],
    allowedPrimary: PRIMARY_WEAPONS,
    allowedSecondary: SECONDARY_WEAPONS,
    forcedPrimary: null,
    forcedSecondary: null,
    allowGrenades: true,
  },
  awp_only: {
    id: 'awp_only',
    name: '仅 AWP 狙击',
    description: '强制装备 AWP 狙击步枪与战术刀',
    allowedSlots: [1, 3],
    allowedPrimary: ['awp'],
    allowedSecondary: [],
    forcedPrimary: 'awp',
    forcedSecondary: null,
    allowGrenades: false,
  },
  pistol_only: {
    id: 'pistol_only',
    name: '仅手枪',
    description: '仅允许使用 USP-S / Desert Eagle 与战术刀',
    allowedSlots: [2, 3],
    allowedPrimary: [],
    allowedSecondary: SECONDARY_WEAPONS,
    forcedPrimary: null,
    forcedSecondary: null,
    allowGrenades: false,
  },
  knife_only: {
    id: 'knife_only',
    name: '纯刀战',
    description: '全员仅限战术刀近身对决',
    allowedSlots: [3],
    allowedPrimary: [],
    allowedSecondary: [],
    forcedPrimary: null,
    forcedSecondary: null,
    allowGrenades: false,
  },
};

export const WEAPON_PRESET_LIST: readonly WeaponPresetDef[] = Object.values(WEAPON_PRESETS);

export interface LoadoutSelection {
  primary: PrimaryWeaponId;
  secondary: SecondaryWeaponId;
}

export const DEFAULT_LOADOUT: LoadoutSelection = {
  primary: 'ak47',
  secondary: 'deagle',
};

export function getDefaultLoadoutForTeam(
  team: 'ct' | 't' | 'ffa' | 'spec',
): LoadoutSelection {
  if (team === 'ct') {
    return { primary: 'm4a1', secondary: 'usp' };
  }
  return { primary: 'ak47', secondary: 'deagle' };
}

export function getWeaponBySlot(loadout: LoadoutSelection, slot: WeaponSlot): WeaponId {
  switch (slot) {
    case 1:
      return loadout.primary;
    case 2:
      return loadout.secondary;
    case 3:
      return 'knife';
    case 4:
      return 'he';
    case 5:
      return 'flash';
    case 6:
      return 'smoke';
    case 7:
      return 'c4';
  }
}

export function getFireIntervalSec(weaponId: WeaponId): number {
  return 60 / WEAPONS[weaponId].fireRateRpm;
}

export function isPrimaryWeapon(id: string): id is PrimaryWeaponId {
  return (
    id === 'ak47' ||
    id === 'm4a1' ||
    id === 'awp' ||
    id === 'mp5' ||
    id === 'p90' ||
    id === 'nova' ||
    id === 'xm1014'
  );
}

export function isSecondaryWeapon(id: string): id is SecondaryWeaponId {
  return id === 'usp' || id === 'deagle';
}

export function isGrenadeWeapon(id: string): id is GrenadeWeaponId {
  return id === 'he' || id === 'flash' || id === 'smoke';
}

export function isWeaponPreset(id: string): id is WeaponPreset {
  return id === 'all' || id === 'awp_only' || id === 'pistol_only' || id === 'knife_only';
}

export function isSlotAllowedByPreset(preset: WeaponPreset, slot: WeaponSlot): boolean {
  return WEAPON_PRESETS[preset].allowedSlots.includes(slot);
}

export function getDefaultSlotForPreset(preset: WeaponPreset): WeaponSlot {
  return WEAPON_PRESETS[preset].allowedSlots[0] ?? 1;
}

export function isBuyableItem(id: string): id is BuyableItem {
  return (
    isPrimaryWeapon(id) ||
    isSecondaryWeapon(id) ||
    isGrenadeWeapon(id) ||
    id === 'kevlar' ||
    id === 'kevlar_helmet'
  );
}

export function getBuyableItemPrice(item: BuyableItem): number {
  if (item === 'kevlar') return KEVLAR_PRICE;
  if (item === 'kevlar_helmet') return KEVLAR_HELMET_PRICE;
  return WEAPONS[item].price;
}

export interface ArmorDamageResult {
  hpDamage: number;
  armorLoss: number;
}

/**
 * CS-style armor & helmet damage calculation.
 * - Headshots are mitigated only when `armor > 0 && hasHelmet`.
 * - Body shots are mitigated whenever `armor > 0`.
 * - High-penetration weapons (AK-47, AWP, Deagle) still 1-tap through helmets,
 *   while M4A1-S and USP-S deal reduced helmeted headshot damage.
 */
export function calculateDamageWithArmor(
  baseDamage: number,
  headshot: boolean,
  armorPen: number,
  armor: number,
  hasHelmet: boolean,
): ArmorDamageResult {
  if (baseDamage <= 0) {
    return { hpDamage: 0, armorLoss: 0 };
  }

  const clampedArmor = Math.max(0, armor);
  const isProtected = clampedArmor > 0 && (!headshot || hasHelmet);
  if (!isProtected) {
    return { hpDamage: Math.round(baseDamage), armorLoss: 0 };
  }

  const pen = Math.max(0.1, Math.min(1, armorPen));
  let hpRaw = baseDamage * pen;
  const blocked = baseDamage - hpRaw;
  const armorRatio = 0.5;
  const armorNeeded = blocked * armorRatio;

  let armorLoss: number;
  if (armorNeeded > clampedArmor) {
    armorLoss = Math.round(clampedArmor);
    const unabsorbed = (armorNeeded - clampedArmor) / armorRatio;
    hpRaw += unabsorbed;
  } else {
    armorLoss = Math.min(Math.round(clampedArmor), Math.ceil(armorNeeded));
  }

  return {
    hpDamage: Math.max(1, Math.round(hpRaw)),
    armorLoss: Math.max(0, armorLoss),
  };
}

export interface SprayOffset {
  /** Cumulative upward pitch climb in radians (>0 tilts shot upward). */
  pitchOffsetRad: number;
  /** Cumulative horizontal yaw drift in radians (+left, -right, matching shared yaw convention). */
  yawOffsetRad: number;
}

// Deterministic CS-style spray tables: [pitchRad, yawRad] indexed by consecutive shot (0-based).
// Positive pitch = upward climb; positive yaw = pull left, negative yaw = pull right.
const AK47_SPRAY: ReadonlyArray<readonly [number, number]> = [
  [0.0, 0.0],
  [0.011, -0.002],
  [0.025, -0.004],
  [0.041, -0.006],
  [0.056, -0.008],
  [0.07, -0.007],
  [0.081, -0.002],
  [0.089, 0.007],
  [0.093, 0.018],
  [0.095, 0.029],
  [0.096, 0.038],
  [0.097, 0.042],
  [0.096, 0.034],
  [0.095, 0.021],
  [0.096, 0.006],
  [0.098, -0.011],
  [0.099, -0.026],
  [0.101, -0.038],
  [0.102, -0.044],
  [0.101, -0.042],
  [0.099, -0.031],
  [0.098, -0.016],
  [0.097, 0.0],
  [0.098, 0.015],
  [0.099, 0.026],
  [0.1, 0.029],
  [0.099, 0.021],
  [0.098, 0.008],
  [0.097, -0.006],
  [0.098, -0.016],
];

const M4A1_SPRAY: ReadonlyArray<readonly [number, number]> = [
  [0.0, 0.0],
  [0.007, 0.001],
  [0.016, 0.002],
  [0.026, 0.002],
  [0.036, 0.0],
  [0.045, -0.004],
  [0.052, -0.009],
  [0.057, -0.015],
  [0.06, -0.02],
  [0.062, -0.023],
  [0.063, -0.019],
  [0.063, -0.011],
  [0.064, -0.001],
  [0.065, 0.01],
  [0.065, 0.019],
  [0.066, 0.025],
  [0.066, 0.026],
  [0.065, 0.02],
  [0.064, 0.011],
  [0.064, 0.001],
  [0.065, -0.009],
  [0.065, -0.016],
  [0.066, -0.019],
  [0.065, -0.014],
  [0.064, -0.005],
  [0.064, 0.005],
  [0.065, 0.013],
  [0.065, 0.015],
  [0.064, 0.008],
  [0.064, 0.0],
];

const MP5_SPRAY: ReadonlyArray<readonly [number, number]> = [
  [0.0, 0.0],
  [0.005, 0.001],
  [0.011, 0.002],
  [0.017, 0.001],
  [0.023, -0.002],
  [0.029, -0.006],
  [0.034, -0.01],
  [0.038, -0.013],
  [0.041, -0.012],
  [0.043, -0.006],
  [0.044, 0.002],
  [0.045, 0.009],
  [0.045, 0.014],
  [0.046, 0.013],
  [0.046, 0.007],
  [0.045, -0.001],
  [0.045, -0.009],
  [0.046, -0.014],
  [0.046, -0.012],
  [0.045, -0.004],
];

const P90_SPRAY: ReadonlyArray<readonly [number, number]> = [
  [0.0, 0.0],
  [0.005, -0.001],
  [0.011, -0.003],
  [0.017, -0.006],
  [0.024, -0.01],
  [0.031, -0.014],
  [0.037, -0.018],
  [0.042, -0.02],
  [0.046, -0.017],
  [0.049, -0.009],
  [0.052, 0.002],
  [0.054, 0.013],
  [0.055, 0.021],
  [0.056, 0.024],
  [0.056, 0.02],
  [0.055, 0.011],
  [0.054, 0.0],
  [0.055, -0.012],
  [0.056, -0.021],
  [0.056, -0.023],
  [0.055, -0.016],
  [0.054, -0.005],
  [0.054, 0.007],
  [0.055, 0.017],
  [0.055, 0.02],
];

function sampleSprayTable(
  table: ReadonlyArray<readonly [number, number]>,
  shotIndex: number,
): SprayOffset {
  const idx = Math.max(0, Math.floor(shotIndex));
  const entry =
    idx < table.length ? table[idx] : table[(idx - table.length) % (table.length - 6) + 6];
  return {
    pitchOffsetRad: entry[0],
    yawOffsetRad: entry[1],
  };
}

/**
 * Deterministic controllable spray pattern offset for consecutive shot `shotIndex` (0-based).
 * Shot 0 always returns `{ pitchOffsetRad: 0, yawOffsetRad: 0 }`.
 * Shared by authoritative server bullet traces and client camera recoil feel.
 */
export function getSprayOffset(weaponId: WeaponId, shotIndex: number): SprayOffset {
  const idx = Math.max(0, Math.floor(shotIndex));
  if (idx === 0) {
    return { pitchOffsetRad: 0, yawOffsetRad: 0 };
  }

  switch (weaponId) {
    case 'ak47':
      return sampleSprayTable(AK47_SPRAY, idx);
    case 'm4a1':
      return sampleSprayTable(M4A1_SPRAY, idx);
    case 'mp5':
      return sampleSprayTable(MP5_SPRAY, idx);
    case 'p90':
      return sampleSprayTable(P90_SPRAY, idx);
    case 'knife':
    case 'he':
    case 'flash':
    case 'smoke':
    case 'c4':
      return { pitchOffsetRad: 0, yawOffsetRad: 0 };
    default: {
      // Semi-auto pistols, snipers, and shotguns: simple progressive vertical climb with tiny sway
      const w = WEAPONS[weaponId];
      const clamped = Math.min(idx, 5);
      const pitchOffsetRad = w.recoilPitch * 0.65 * clamped;
      const swaySign = idx % 2 === 0 ? 1 : -1;
      const yawOffsetRad = swaySign * w.recoilYaw * 0.25 * Math.min(idx, 3);
      return { pitchOffsetRad, yawOffsetRad };
    }
  }
}

/** Incremental recoil step delta between shot `shotIndex - 1` and `shotIndex`. */
export function getSprayStepDelta(weaponId: WeaponId, shotIndex: number): SprayOffset {
  const idx = Math.max(0, Math.floor(shotIndex));
  const curr = getSprayOffset(weaponId, idx);
  if (idx === 0) return curr;
  const prev = getSprayOffset(weaponId, idx - 1);
  return {
    pitchOffsetRad: curr.pitchOffsetRad - prev.pitchOffsetRad,
    yawOffsetRad: curr.yawOffsetRad - prev.yawOffsetRad,
  };
}
