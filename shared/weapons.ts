export type PrimaryWeaponId = 'ak47' | 'm4a1' | 'awp';
export type SecondaryWeaponId = 'usp' | 'deagle';
export type GrenadeWeaponId = 'he' | 'flash';
export type WeaponId = PrimaryWeaponId | SecondaryWeaponId | 'knife' | GrenadeWeaponId;

export type WeaponSlot = 1 | 2 | 3 | 4 | 5;
export type WeaponKind = 'hitscan' | 'melee' | 'grenade';

export interface WeaponDef {
  id: WeaponId;
  name: string;
  shortName: string;
  slot: WeaponSlot;
  kind: WeaponKind;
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
  /** Grenade parameters (only set when kind === 'grenade'). */
  grenadeType?: GrenadeWeaponId;
  fuseTimeSec?: number;
  blastRadius?: number;
  maxBlindDurationSec?: number;
  throwSpeed?: number;
}

export const DEFAULT_FOV = 75;

export const PRIMARY_WEAPONS: readonly PrimaryWeaponId[] = ['ak47', 'm4a1', 'awp'];
export const SECONDARY_WEAPONS: readonly SecondaryWeaponId[] = ['usp', 'deagle'];

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  ak47: {
    id: 'ak47',
    name: 'AK-47',
    shortName: 'AK-47',
    slot: 1,
    kind: 'hitscan',
    damage: 36,
    headshotMultiplier: 3.2,
    headDamage: 115,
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
  },
  m4a1: {
    id: 'm4a1',
    name: 'M4A1',
    shortName: 'M4A1',
    slot: 1,
    kind: 'hitscan',
    damage: 32,
    headshotMultiplier: 2.9,
    headDamage: 93,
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
  },
  awp: {
    id: 'awp',
    name: 'AWP',
    shortName: 'AWP',
    slot: 1,
    kind: 'hitscan',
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
  },
  usp: {
    id: 'usp',
    name: 'USP-S',
    shortName: 'USP',
    slot: 2,
    kind: 'hitscan',
    damage: 28,
    headshotMultiplier: 2.8,
    headDamage: 78,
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
  },
  deagle: {
    id: 'deagle',
    name: 'Desert Eagle',
    shortName: 'Deagle',
    slot: 2,
    kind: 'hitscan',
    damage: 54,
    headshotMultiplier: 2.5,
    headDamage: 135,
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
  },
  knife: {
    id: 'knife',
    name: 'Combat Knife',
    shortName: 'Knife',
    slot: 3,
    kind: 'melee',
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
  },
  he: {
    id: 'he',
    name: 'HE Grenade',
    shortName: 'HE',
    slot: 4,
    kind: 'grenade',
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
    grenadeType: 'flash',
    fuseTimeSec: 1.5,
    blastRadius: 14.0,
    maxBlindDurationSec: 3.2,
    throwSpeed: 19,
  },
};

export const WEAPON_LIST: readonly WeaponDef[] = Object.values(WEAPONS);

export interface LoadoutSelection {
  primary: PrimaryWeaponId;
  secondary: SecondaryWeaponId;
}

export const DEFAULT_LOADOUT: LoadoutSelection = {
  primary: 'ak47',
  secondary: 'deagle',
};

export function getDefaultLoadoutForTeam(team: 'ct' | 't' | 'ffa'): LoadoutSelection {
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
  }
}

export function getFireIntervalSec(weaponId: WeaponId): number {
  return 60 / WEAPONS[weaponId].fireRateRpm;
}

export function isPrimaryWeapon(id: string): id is PrimaryWeaponId {
  return id === 'ak47' || id === 'm4a1' || id === 'awp';
}

export function isSecondaryWeapon(id: string): id is SecondaryWeaponId {
  return id === 'usp' || id === 'deagle';
}
