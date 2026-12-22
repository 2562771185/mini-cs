export type PistolId =
  | 'glock18'
  | 'p2000'
  | 'usp'
  | 'dual_berettas'
  | 'p250'
  | 'five_seven'
  | 'tec9'
  | 'cz75'
  | 'deagle'
  | 'r8_revolver';
export type SmgId = 'mp9' | 'mac10' | 'mp7' | 'mp5sd' | 'ump45' | 'p90' | 'bizon';
export type RifleId =
  | 'galil'
  | 'famas'
  | 'ak47'
  | 'm4a4'
  | 'm4a1'
  | 'ssg08'
  | 'sg553'
  | 'aug'
  | 'awp'
  | 'g3sg1'
  | 'scar20';
export type HeavyId = 'nova' | 'xm1014' | 'mag7' | 'sawedoff' | 'm249' | 'negev';
export type PrimaryWeaponId = SmgId | RifleId | HeavyId;
export type SecondaryWeaponId = PistolId;
export type GrenadeWeaponId = 'he' | 'flash' | 'smoke' | 'molotov' | 'incendiary' | 'decoy';
export type WeaponId = PrimaryWeaponId | SecondaryWeaponId | 'knife' | GrenadeWeaponId;

export type WeaponCategory =
  | 'pistol'
  | 'smg'
  | 'rifle'
  | 'sniper'
  | 'shotgun'
  | 'lmg'
  | 'knife'
  | 'grenade';

export type WeaponSlot = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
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
  /** Category used by buy menu / viewmodel / stats. */
  category?: WeaponCategory;
  /** Grenade parameters (only set when kind === 'grenade'). */
  grenadeType?: GrenadeWeaponId;
  fuseTimeSec?: number;
  blastRadius?: number;
  maxBlindDurationSec?: number;
  throwSpeed?: number;
}

export const DEFAULT_FOV = 75;

export const PISTOL_WEAPONS: readonly SecondaryWeaponId[] = [
  'glock18',
  'p2000',
  'usp',
  'dual_berettas',
  'p250',
  'five_seven',
  'tec9',
  'cz75',
  'deagle',
  'r8_revolver',
];
export const SMG_WEAPONS: readonly SmgId[] = [
  'mp9',
  'mac10',
  'mp7',
  'mp5sd',
  'ump45',
  'p90',
  'bizon',
];
export const RIFLE_WEAPONS: readonly RifleId[] = [
  'ak47',
  'm4a1',
  'm4a4',
  'galil',
  'famas',
  'sg553',
  'aug',
  'ssg08',
  'awp',
  'g3sg1',
  'scar20',
];
export const SHOTGUN_WEAPONS: readonly HeavyId[] = ['nova', 'xm1014', 'mag7', 'sawedoff'];
export const LMG_WEAPONS: readonly HeavyId[] = ['m249', 'negev'];
export const PRIMARY_WEAPONS: readonly PrimaryWeaponId[] = [
  ...RIFLE_WEAPONS,
  ...SMG_WEAPONS,
  ...SHOTGUN_WEAPONS,
  ...LMG_WEAPONS,
];
export const SECONDARY_WEAPONS: readonly SecondaryWeaponId[] = PISTOL_WEAPONS;

const SNIPER_IDS = new Set<string>(['awp', 'ssg08', 'g3sg1', 'scar20']);
const SHOTGUN_IDS = new Set<string>(SHOTGUN_WEAPONS);
const LMG_IDS = new Set<string>(LMG_WEAPONS);
const SMG_IDS = new Set<string>(SMG_WEAPONS);
const PISTOL_IDS = new Set<string>(PISTOL_WEAPONS);

export function getWeaponCategory(id: WeaponId): WeaponCategory {
  if (id === 'knife') return 'knife';
  if (
    id === 'he' ||
    id === 'flash' ||
    id === 'smoke' ||
    id === 'molotov' ||
    id === 'incendiary' ||
    id === 'decoy'
  ) {
    return 'grenade';
  }
  if (SNIPER_IDS.has(id)) return 'sniper';
  if (SHOTGUN_IDS.has(id)) return 'shotgun';
  if (LMG_IDS.has(id)) return 'lmg';
  if (SMG_IDS.has(id)) return 'smg';
  if (PISTOL_IDS.has(id)) return 'pistol';
  return 'rifle';
}

interface NewGunCfg {
  id: PrimaryWeaponId | SecondaryWeaponId;
  name: string;
  shortName: string;
  category: WeaponCategory;
  damage: number;
  rpm: number;
  mag: number;
  reserve: number;
  reload: number;
  automatic: boolean;
  headshot?: number;
  baseSpread: number;
  moveSpread: number;
  airSpread: number;
  crouchSpreadMult?: number;
  scopeSpreadMult?: number;
  recoilPitch: number;
  recoilYaw: number;
  moveSpeedMult: number;
  scopeMoveSpeedMult?: number;
  range: number;
  canScope?: boolean;
  scopeFov?: number;
  deployTimeSec?: number;
}

function gun(cfg: NewGunCfg): WeaponDef {
  const headshot = cfg.headshot ?? 4.0;
  return {
    id: cfg.id,
    name: cfg.name,
    shortName: cfg.shortName,
    slot: PISTOL_IDS.has(cfg.id) ? 2 : 1,
    kind: 'hitscan',
    damage: cfg.damage,
    headshotMultiplier: headshot,
    headDamage: Math.round(cfg.damage * headshot),
    fireRateRpm: cfg.rpm,
    magSize: cfg.mag,
    reserveAmmo: cfg.reserve,
    reloadTimeSec: cfg.reload,
    automatic: cfg.automatic,
    baseSpread: cfg.baseSpread,
    moveSpread: cfg.moveSpread,
    airSpread: cfg.airSpread,
    crouchSpreadMult: cfg.crouchSpreadMult ?? 0.7,
    scopeSpreadMult: cfg.scopeSpreadMult,
    recoilPitch: cfg.recoilPitch,
    recoilYaw: cfg.recoilYaw,
    moveSpeedMult: cfg.moveSpeedMult,
    scopeMoveSpeedMult: cfg.scopeMoveSpeedMult,
    range: cfg.range,
    canScope: cfg.canScope ?? false,
    scopeFov: cfg.scopeFov ?? DEFAULT_FOV,
    deployTimeSec: cfg.deployTimeSec ?? 0.55,
    category: cfg.category,
  };
}

function grenade(
  id: GrenadeWeaponId,
  name: string,
  shortName: string,
  slot: WeaponSlot,
  fuseTimeSec: number,
  blastRadius: number,
  throwSpeed: number,
  damage = 0,
): WeaponDef {
  return {
    id,
    name,
    shortName,
    slot,
    kind: 'grenade',
    damage,
    headshotMultiplier: 1.0,
    headDamage: damage,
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
    category: 'grenade',
    grenadeType: id,
    fuseTimeSec,
    blastRadius,
    throwSpeed,
  };
}

const NEW_GUNS: NewGunCfg[] = [
  // --- Pistols ---
  { id: 'glock18', name: 'Glock-18', shortName: 'Glock-18', category: 'pistol', damage: 30, rpm: 400, mag: 20, reserve: 120, reload: 2.2, automatic: false, baseSpread: 0.006, moveSpread: 0.024, airSpread: 0.06, recoilPitch: 0.014, recoilYaw: 0.006, moveSpeedMult: 1.0, range: 100, deployTimeSec: 0.45 },
  { id: 'p2000', name: 'P2000', shortName: 'P2000', category: 'pistol', damage: 35, rpm: 352, mag: 13, reserve: 52, reload: 2.2, automatic: false, baseSpread: 0.005, moveSpread: 0.024, airSpread: 0.06, recoilPitch: 0.017, recoilYaw: 0.006, moveSpeedMult: 1.0, range: 110, deployTimeSec: 0.45 },
  { id: 'dual_berettas', name: 'Dual Berettas', shortName: 'Dual Berettas', category: 'pistol', damage: 38, rpm: 500, mag: 30, reserve: 120, reload: 3.8, automatic: false, baseSpread: 0.008, moveSpread: 0.03, airSpread: 0.07, recoilPitch: 0.016, recoilYaw: 0.008, moveSpeedMult: 0.98, range: 110, deployTimeSec: 0.55 },
  { id: 'p250', name: 'P250', shortName: 'P250', category: 'pistol', damage: 38, rpm: 400, mag: 13, reserve: 26, reload: 2.2, automatic: false, baseSpread: 0.006, moveSpread: 0.026, airSpread: 0.06, recoilPitch: 0.018, recoilYaw: 0.007, moveSpeedMult: 1.0, range: 110, deployTimeSec: 0.45 },
  { id: 'five_seven', name: 'Five-SeveN', shortName: 'Five-SeveN', category: 'pistol', damage: 32, rpm: 400, mag: 20, reserve: 100, reload: 2.7, automatic: false, baseSpread: 0.005, moveSpread: 0.024, airSpread: 0.06, recoilPitch: 0.014, recoilYaw: 0.006, moveSpeedMult: 1.0, range: 120, deployTimeSec: 0.45 },
  { id: 'tec9', name: 'Tec-9', shortName: 'Tec-9', category: 'pistol', damage: 33, rpm: 500, mag: 24, reserve: 120, reload: 2.5, automatic: false, baseSpread: 0.007, moveSpread: 0.022, airSpread: 0.07, recoilPitch: 0.016, recoilYaw: 0.008, moveSpeedMult: 1.0, range: 110, deployTimeSec: 0.45 },
  { id: 'cz75', name: 'CZ75-Auto', shortName: 'CZ75-Auto', category: 'pistol', damage: 33, rpm: 1000, mag: 12, reserve: 12, reload: 2.7, automatic: true, baseSpread: 0.008, moveSpread: 0.03, airSpread: 0.08, recoilPitch: 0.014, recoilYaw: 0.007, moveSpeedMult: 0.98, range: 100, deployTimeSec: 0.5 },
  { id: 'r8_revolver', name: 'R8 Revolver', shortName: 'R8 Revolver', category: 'pistol', damage: 86, rpm: 150, mag: 8, reserve: 8, reload: 3.0, automatic: false, baseSpread: 0.012, moveSpread: 0.06, airSpread: 0.12, recoilPitch: 0.05, recoilYaw: 0.014, moveSpeedMult: 0.94, range: 130, canScope: true, scopeFov: 55, scopeSpreadMult: 0.5, deployTimeSec: 0.65 },
  // --- SMGs ---
  { id: 'mp9', name: 'MP9', shortName: 'MP9', category: 'smg', damage: 26, rpm: 857, mag: 30, reserve: 120, reload: 2.1, automatic: true, baseSpread: 0.008, moveSpread: 0.032, airSpread: 0.08, recoilPitch: 0.016, recoilYaw: 0.007, moveSpeedMult: 0.96, range: 110, deployTimeSec: 0.55 },
  { id: 'mac10', name: 'MAC-10', shortName: 'MAC-10', category: 'smg', damage: 29, rpm: 800, mag: 30, reserve: 100, reload: 2.1, automatic: true, baseSpread: 0.009, moveSpread: 0.034, airSpread: 0.085, recoilPitch: 0.017, recoilYaw: 0.008, moveSpeedMult: 0.96, range: 110, deployTimeSec: 0.55 },
  { id: 'mp7', name: 'MP7', shortName: 'MP7', category: 'smg', damage: 29, rpm: 750, mag: 30, reserve: 120, reload: 3.1, automatic: true, baseSpread: 0.007, moveSpread: 0.03, airSpread: 0.075, recoilPitch: 0.016, recoilYaw: 0.007, moveSpeedMult: 0.96, range: 120, deployTimeSec: 0.55 },
  { id: 'mp5sd', name: 'MP5-SD', shortName: 'MP5-SD', category: 'smg', damage: 27, rpm: 750, mag: 30, reserve: 120, reload: 2.7, automatic: true, baseSpread: 0.006, moveSpread: 0.028, airSpread: 0.07, recoilPitch: 0.015, recoilYaw: 0.006, moveSpeedMult: 0.96, range: 120, deployTimeSec: 0.55 },
  { id: 'ump45', name: 'UMP-45', shortName: 'UMP-45', category: 'smg', damage: 35, rpm: 666, mag: 25, reserve: 100, reload: 3.5, automatic: true, baseSpread: 0.007, moveSpread: 0.03, airSpread: 0.075, recoilPitch: 0.018, recoilYaw: 0.008, moveSpeedMult: 0.96, range: 120, deployTimeSec: 0.6 },
  { id: 'p90', name: 'P90', shortName: 'P90', category: 'smg', damage: 26, rpm: 857, mag: 50, reserve: 100, reload: 3.4, automatic: true, baseSpread: 0.009, moveSpread: 0.032, airSpread: 0.08, recoilPitch: 0.015, recoilYaw: 0.007, moveSpeedMult: 0.96, range: 120, deployTimeSec: 0.6 },
  { id: 'bizon', name: 'PP-Bizon', shortName: 'PP-Bizon', category: 'smg', damage: 27, rpm: 750, mag: 64, reserve: 120, reload: 2.5, automatic: true, baseSpread: 0.009, moveSpread: 0.032, airSpread: 0.08, recoilPitch: 0.015, recoilYaw: 0.007, moveSpeedMult: 0.96, range: 100, deployTimeSec: 0.6 },
  // --- Rifles ---
  { id: 'galil', name: 'Galil AR', shortName: 'Galil', category: 'rifle', damage: 30, rpm: 666, mag: 35, reserve: 90, reload: 3.0, automatic: true, baseSpread: 0.006, moveSpread: 0.05, airSpread: 0.11, recoilPitch: 0.02, recoilYaw: 0.009, moveSpeedMult: 0.9, range: 150, deployTimeSec: 0.65 },
  { id: 'famas', name: 'FAMAS', shortName: 'FAMAS', category: 'rifle', damage: 30, rpm: 666, mag: 25, reserve: 90, reload: 3.3, automatic: true, baseSpread: 0.006, moveSpread: 0.05, airSpread: 0.11, recoilPitch: 0.02, recoilYaw: 0.008, moveSpeedMult: 0.9, range: 150, deployTimeSec: 0.65 },
  { id: 'm4a4', name: 'M4A4', shortName: 'M4A4', category: 'rifle', damage: 33, rpm: 666, mag: 30, reserve: 90, reload: 3.1, automatic: true, baseSpread: 0.005, moveSpread: 0.05, airSpread: 0.11, recoilPitch: 0.021, recoilYaw: 0.008, moveSpeedMult: 0.92, range: 160, deployTimeSec: 0.6 },
  { id: 'sg553', name: 'SG 553', shortName: 'SG 553', category: 'rifle', damage: 30, rpm: 545, mag: 30, reserve: 90, reload: 3.0, automatic: true, baseSpread: 0.006, moveSpread: 0.05, airSpread: 0.11, recoilPitch: 0.024, recoilYaw: 0.01, moveSpeedMult: 0.9, range: 160, canScope: true, scopeFov: 55, scopeSpreadMult: 0.35, scopeMoveSpeedMult: 0.4, deployTimeSec: 0.7 },
  { id: 'aug', name: 'AUG', shortName: 'AUG', category: 'rifle', damage: 28, rpm: 600, mag: 30, reserve: 90, reload: 3.8, automatic: true, baseSpread: 0.005, moveSpread: 0.045, airSpread: 0.1, recoilPitch: 0.02, recoilYaw: 0.008, moveSpeedMult: 0.9, range: 160, canScope: true, scopeFov: 55, scopeSpreadMult: 0.35, scopeMoveSpeedMult: 0.4, deployTimeSec: 0.7 },
  // --- Snipers ---
  { id: 'ssg08', name: 'SSG 08', shortName: 'SSG 08', category: 'sniper', damage: 88, rpm: 48, mag: 10, reserve: 90, reload: 3.7, automatic: false, baseSpread: 0.05, moveSpread: 0.07, airSpread: 0.15, crouchSpreadMult: 0.75, scopeSpreadMult: 0.001, recoilPitch: 0.05, recoilYaw: 0.008, moveSpeedMult: 0.9, scopeMoveSpeedMult: 0.3, range: 220, canScope: true, scopeFov: 40, deployTimeSec: 0.8 },
  { id: 'g3sg1', name: 'G3SG1', shortName: 'G3SG1', category: 'sniper', damage: 80, rpm: 240, mag: 20, reserve: 90, reload: 4.7, automatic: true, baseSpread: 0.05, moveSpread: 0.07, airSpread: 0.15, crouchSpreadMult: 0.75, scopeSpreadMult: 0.001, recoilPitch: 0.04, recoilYaw: 0.01, moveSpeedMult: 0.82, scopeMoveSpeedMult: 0.3, range: 220, canScope: true, scopeFov: 40, deployTimeSec: 0.85 },
  { id: 'scar20', name: 'SCAR-20', shortName: 'SCAR-20', category: 'sniper', damage: 80, rpm: 240, mag: 20, reserve: 90, reload: 4.7, automatic: true, baseSpread: 0.05, moveSpread: 0.07, airSpread: 0.15, crouchSpreadMult: 0.75, scopeSpreadMult: 0.001, recoilPitch: 0.04, recoilYaw: 0.01, moveSpeedMult: 0.82, scopeMoveSpeedMult: 0.3, range: 220, canScope: true, scopeFov: 40, deployTimeSec: 0.85 },
  // --- Shotguns ---
  { id: 'nova', name: 'Nova', shortName: 'Nova', category: 'shotgun', damage: 80, rpm: 68, mag: 8, reserve: 32, reload: 4.0, automatic: false, baseSpread: 0.03, moveSpread: 0.05, airSpread: 0.1, recoilPitch: 0.05, recoilYaw: 0.02, moveSpeedMult: 0.88, range: 30, deployTimeSec: 0.75 },
  { id: 'xm1014', name: 'XM1014', shortName: 'XM1014', category: 'shotgun', damage: 55, rpm: 200, mag: 7, reserve: 32, reload: 3.5, automatic: false, baseSpread: 0.035, moveSpread: 0.055, airSpread: 0.11, recoilPitch: 0.045, recoilYaw: 0.02, moveSpeedMult: 0.88, range: 32, deployTimeSec: 0.75 },
  { id: 'mag7', name: 'MAG-7', shortName: 'MAG-7', category: 'shotgun', damage: 90, rpm: 60, mag: 5, reserve: 32, reload: 3.3, automatic: false, baseSpread: 0.03, moveSpread: 0.05, airSpread: 0.1, recoilPitch: 0.055, recoilYaw: 0.02, moveSpeedMult: 0.92, range: 22, deployTimeSec: 0.7 },
  { id: 'sawedoff', name: 'Sawed-Off', shortName: 'Sawed-Off', category: 'shotgun', damage: 85, rpm: 68, mag: 7, reserve: 32, reload: 3.3, automatic: false, baseSpread: 0.035, moveSpread: 0.055, airSpread: 0.11, recoilPitch: 0.055, recoilYaw: 0.022, moveSpeedMult: 0.88, range: 18, deployTimeSec: 0.7 },
  // --- LMGs ---
  { id: 'm249', name: 'M249', shortName: 'M249', category: 'lmg', damage: 32, rpm: 750, mag: 100, reserve: 200, reload: 5.7, automatic: true, baseSpread: 0.012, moveSpread: 0.06, airSpread: 0.14, recoilPitch: 0.022, recoilYaw: 0.01, moveSpeedMult: 0.82, range: 160, deployTimeSec: 0.9 },
  { id: 'negev', name: 'Negev', shortName: 'Negev', category: 'lmg', damage: 35, rpm: 800, mag: 150, reserve: 200, reload: 5.7, automatic: true, baseSpread: 0.014, moveSpread: 0.065, airSpread: 0.15, recoilPitch: 0.024, recoilYaw: 0.011, moveSpeedMult: 0.82, range: 160, deployTimeSec: 0.9 },
];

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
  // --- Additional CS:GO weapons (filled in below from NEW_GUNS) ---
  glock18: gun(NEW_GUNS[0]),
  p2000: gun(NEW_GUNS[1]),
  dual_berettas: gun(NEW_GUNS[2]),
  p250: gun(NEW_GUNS[3]),
  five_seven: gun(NEW_GUNS[4]),
  tec9: gun(NEW_GUNS[5]),
  cz75: gun(NEW_GUNS[6]),
  r8_revolver: gun(NEW_GUNS[7]),
  mp9: gun(NEW_GUNS[8]),
  mac10: gun(NEW_GUNS[9]),
  mp7: gun(NEW_GUNS[10]),
  mp5sd: gun(NEW_GUNS[11]),
  ump45: gun(NEW_GUNS[12]),
  p90: gun(NEW_GUNS[13]),
  bizon: gun(NEW_GUNS[14]),
  galil: gun(NEW_GUNS[15]),
  famas: gun(NEW_GUNS[16]),
  m4a4: gun(NEW_GUNS[17]),
  sg553: gun(NEW_GUNS[18]),
  aug: gun(NEW_GUNS[19]),
  ssg08: gun(NEW_GUNS[20]),
  g3sg1: gun(NEW_GUNS[21]),
  scar20: gun(NEW_GUNS[22]),
  nova: gun(NEW_GUNS[23]),
  xm1014: gun(NEW_GUNS[24]),
  mag7: gun(NEW_GUNS[25]),
  sawedoff: gun(NEW_GUNS[26]),
  m249: gun(NEW_GUNS[27]),
  negev: gun(NEW_GUNS[28]),
  smoke: grenade('smoke', 'Smoke Grenade', 'Smoke', 6, 1.6, 4.0, 18),
  molotov: grenade('molotov', 'Molotov', 'Molotov', 7, 2.0, 3.4, 15, 40),
  incendiary: grenade('incendiary', 'Incendiary Grenade', 'Incendiary', 7, 2.0, 3.4, 15, 40),
  decoy: grenade('decoy', 'Decoy Grenade', 'Decoy', 8, 2.5, 1.0, 18),

};

export const WEAPON_LIST: readonly WeaponDef[] = Object.values(WEAPONS);

// ============================================================================
// Knife skins (cosmetic, CS:GO knife model + finish catalog)
// ============================================================================
export type KnifeModel =
  | 'bayonet'
  | 'flip'
  | 'gut'
  | 'huntsman'
  | 'kukri'
  | 'm9'
  | 'karambit'
  | 'butterfly'
  | 'falchion'
  | 'shadow'
  | 'bowie'
  | 'ursus'
  | 'navaja'
  | 'stiletto'
  | 'survival'
  | 'nomad'
  | 'skeleton'
  | 'paracord'
  | 'classic';

export interface KnifeSkinDef {
  id: string;
  name: string;
  model: KnifeModel;
  finish: string;
  price: number;
  blade: string;
  handle: string;
  accent: string;
}

export const KNIFE_SKINS: readonly KnifeSkinDef[] = [
  { id: 'karambit_fade', name: '爪子刀 | 渐变之色', model: 'karambit', finish: 'Fade', price: 1500, blade: '#e86bb0', handle: '#2b2f3a', accent: '#f5c04a' },
  { id: 'karambit_doppler', name: '爪子刀 | 多普勒', model: 'karambit', finish: 'Doppler', price: 1300, blade: '#8e3fd6', handle: '#22252e', accent: '#ff5fb0' },
  { id: 'karambit_ruby', name: '爪子刀 | 红宝石', model: 'karambit', finish: 'Ruby', price: 1800, blade: '#d81e3c', handle: '#1d1f26', accent: '#ff7b8c' },
  { id: 'butterfly_doppler', name: '蝴蝶刀 | 多普勒', model: 'butterfly', finish: 'Doppler', price: 1600, blade: '#a44be0', handle: '#252a35', accent: '#ff6ec7' },
  { id: 'butterfly_case', name: '蝴蝶刀 | 表面淬火', model: 'butterfly', finish: 'Case Hardened', price: 1200, blade: '#4f79c8', handle: '#3a2e22', accent: '#e0b45a' },
  { id: 'm9_slaughter', name: 'M9 刺刀 | 屠夫', model: 'm9', finish: 'Slaughter', price: 1400, blade: '#c92b3a', handle: '#2c2c30', accent: '#f2e7e0' },
  { id: 'm9_doppler', name: 'M9 刺刀 | 多普勒', model: 'm9', finish: 'Doppler', price: 1500, blade: '#7a3bd0', handle: '#20232c', accent: '#ff66c4' },
  { id: 'bayonet_case', name: '刺刀 | 表面淬火', model: 'bayonet', finish: 'Case Hardened', price: 900, blade: '#3f6ec0', handle: '#3b2f24', accent: '#e4ba5e' },
  { id: 'bayonet_slaughter', name: '刺刀 | 屠夫', model: 'bayonet', finish: 'Slaughter', price: 950, blade: '#bf2a37', handle: '#2a2a2e', accent: '#f5e9e2' },
  { id: 'flip_crimson', name: '折叠刀 | 深红之网', model: 'flip', finish: 'Crimson Web', price: 850, blade: '#8d1520', handle: '#1f2024', accent: '#d94a54' },
  { id: 'flip_fade', name: '折叠刀 | 渐变之色', model: 'flip', finish: 'Fade', price: 1000, blade: '#e468a8', handle: '#2c2f38', accent: '#f3c150' },
  { id: 'gut_lore', name: '穿肠刀 | 传说', model: 'gut', finish: 'Lore', price: 600, blade: '#7d8a3e', handle: '#2c2620', accent: '#d9b55c' },
  { id: 'gut_ultraviolet', name: '穿肠刀 | 致命紫罗兰', model: 'gut', finish: 'Ultraviolet', price: 650, blade: '#5b3a86', handle: '#1e1f23', accent: '#9a6ad8' },
  { id: 'huntsman_tiger', name: '猎杀者匕首 | 虎牙', model: 'huntsman', finish: 'Tiger Tooth', price: 1000, blade: '#e8b53a', handle: '#26231f', accent: '#2f2a22' },
  { id: 'huntsman_slaughter', name: '猎杀者匕首 | 屠夫', model: 'huntsman', finish: 'Slaughter', price: 900, blade: '#c42b38', handle: '#2a2a2e', accent: '#f0e4dd' },
  { id: 'kukri_autotronic', name: '廓尔喀刀 | 自动化', model: 'kukri', finish: 'Autotronic', price: 900, blade: '#a92a2a', handle: '#2f3238', accent: '#cfd4dc' },
  { id: 'falchion_gamma', name: '弯刀 | 伽玛多普勒', model: 'falchion', finish: 'Gamma Doppler', price: 900, blade: '#2f9a6b', handle: '#23272b', accent: '#7fe0a8' },
  { id: 'shadow_ultraviolet', name: '暗影双匕 | 致命紫罗兰', model: 'shadow', finish: 'Ultraviolet', price: 800, blade: '#5e3d8c', handle: '#1f2024', accent: '#a47ae0' },
  { id: 'bowie_bluesteel', name: '鲍伊猎刀 | 蓝钢', model: 'bowie', finish: 'Blue Steel', price: 850, blade: '#4a6c9e', handle: '#2b2620', accent: '#9fbbe0' },
  { id: 'bowie_lore', name: '鲍伊猎刀 | 传说', model: 'bowie', finish: 'Lore', price: 950, blade: '#77843a', handle: '#2a241e', accent: '#d6b25a' },
  { id: 'ursus_lore', name: '熊刀 | 传说', model: 'ursus', finish: 'Lore', price: 800, blade: '#7e8c40', handle: '#28221c', accent: '#d9b65e' },
  { id: 'navaja_ruby', name: '折刀 | 红宝石', model: 'navaja', finish: 'Ruby', price: 750, blade: '#cf1f38', handle: '#2a2024', accent: '#ff7b8c' },
  { id: 'stiletto_marble', name: '短剑 | 大理石渐变', model: 'stiletto', finish: 'Marble Fade', price: 1100, blade: '#d8434f', handle: '#23252c', accent: '#4e8fe0' },
  { id: 'survival_forest', name: '求生匕首 | 森林 DDPAT', model: 'survival', finish: 'Forest DDPAT', price: 500, blade: '#4c5f3c', handle: '#25261f', accent: '#8b9a6b' },
  { id: 'nomad_aqua', name: '流浪者匕首 | 澄澈之水', model: 'nomad', finish: 'Aquamarine', price: 650, blade: '#2b8f9e', handle: '#1f2628', accent: '#7fe0e8' },
  { id: 'skeleton_ultraviolet', name: '骷髅匕首 | 致命紫罗兰', model: 'skeleton', finish: 'Ultraviolet', price: 1000, blade: '#63408f', handle: '#1c1d22', accent: '#a47de0' },
  { id: 'paracord_forest', name: '系绳匕首 | 北方森林', model: 'paracord', finish: 'Boreal Forest', price: 450, blade: '#3f5238', handle: '#4c3a28', accent: '#7c9169' },
  { id: 'classic_vanilla', name: '经典匕首 | 原版', model: 'classic', finish: 'Vanilla', price: 400, blade: '#c6ccd4', handle: '#2c3038', accent: '#eef1f5' },
];

export const DEFAULT_KNIFE_SKIN_ID = 'default';

export function getKnifeSkinById(id: string | undefined): KnifeSkinDef | null {
  if (!id || id === DEFAULT_KNIFE_SKIN_ID) return null;
  return KNIFE_SKINS.find((s) => s.id === id) ?? null;
}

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

/** Bomb-mode free starting sidearm: T gets Glock-18, CT gets USP-S (CS:GO defaults). */
export function getBombDefaultLoadoutForTeam(team: 'ct' | 't' | 'ffa'): LoadoutSelection {
  if (team === 'ct') {
    return { primary: 'm4a1', secondary: 'usp' };
  }
  return { primary: 'ak47', secondary: 'glock18' };
}

export function getWeaponBySlot(
  loadout: LoadoutSelection,
  slot: WeaponSlot,
  team: 'ct' | 't' | 'ffa' = 't',
): WeaponId {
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
      return team === 'ct' ? 'incendiary' : 'molotov';
    case 8:
      return 'decoy';
  }
}

export function getFireIntervalSec(weaponId: WeaponId): number {
  return 60 / WEAPONS[weaponId].fireRateRpm;
}

const PRIMARY_SET = new Set<string>(PRIMARY_WEAPONS);
const SECONDARY_SET = new Set<string>(SECONDARY_WEAPONS);

export function isPrimaryWeapon(id: string): id is PrimaryWeaponId {
  return PRIMARY_SET.has(id);
}

export function isSecondaryWeapon(id: string): id is SecondaryWeaponId {
  return SECONDARY_SET.has(id);
}

export function isGrenadeWeapon(id: WeaponId): id is GrenadeWeaponId {
  return getWeaponCategory(id) === 'grenade';
}
