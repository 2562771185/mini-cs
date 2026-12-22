import { describe, it, expect } from 'vitest';
import {
  WEAPONS,
  PRIMARY_WEAPONS,
  SECONDARY_WEAPONS,
  PISTOL_WEAPONS,
  SMG_WEAPONS,
  RIFLE_WEAPONS,
  SHOTGUN_WEAPONS,
  LMG_WEAPONS,
  KNIFE_SKINS,
  getKnifeSkinById,
  getDefaultLoadoutForTeam,
  getBombDefaultLoadoutForTeam,
  getWeaponBySlot,
  getWeaponCategory,
  isPrimaryWeapon,
  isSecondaryWeapon,
} from './weapons';
import { BUY_ITEMS, BUY_CATEGORY_ORDER, TACTICAL_WEAPONS } from './config';

describe('Full CS:GO arsenal', () => {
  it('contains every CS:GO firearm across all classes', () => {
    expect(PISTOL_WEAPONS.length).toBe(10);
    expect(SMG_WEAPONS.length).toBe(7);
    expect(SHOTGUN_WEAPONS.length).toBe(4);
    expect(LMG_WEAPONS.length).toBe(2);
    // 11 rifles/snipers: galil famas ak47 m4a4 m4a1 ssg08 sg553 aug awp g3sg1 scar20
    expect(RIFLE_WEAPONS.length).toBe(11);
    expect(PRIMARY_WEAPONS.length).toBe(7 + 11 + 4 + 2);
    expect(SECONDARY_WEAPONS.length).toBe(10);

    for (const id of [...PRIMARY_WEAPONS, ...SECONDARY_WEAPONS]) {
      const def = WEAPONS[id];
      expect(def, `missing ${id}`).toBeDefined();
      expect(def.kind).toBe('hitscan');
      expect(def.damage).toBeGreaterThan(0);
      expect(def.fireRateRpm).toBeGreaterThan(0);
      expect(def.magSize).toBeGreaterThan(0);
      expect(def.reloadTimeSec).toBeGreaterThan(0);
      expect(TACTICAL_WEAPONS[id], `no tactical stats for ${id}`).toBeDefined();
      expect(TACTICAL_WEAPONS[id]!.recoilPattern.length).toBe(10);
      expect(getWeaponCategory(id)).not.toBe('knife');
    }
    expect(isPrimaryWeapon('ak47')).toBe(true);
    expect(isPrimaryWeapon('negev')).toBe(true);
    expect(isPrimaryWeapon('usp')).toBe(false);
    expect(isSecondaryWeapon('glock18')).toBe(true);
    expect(isSecondaryWeapon('ak47')).toBe(false);
  });

  it('has a buy-menu entry for every gun, with CS team restrictions and prices', () => {
    for (const id of [...PRIMARY_WEAPONS, ...SECONDARY_WEAPONS]) {
      const item = BUY_ITEMS[id];
      expect(item, `no buy entry for ${id}`).toBeDefined();
      expect(item.price).toBeGreaterThan(0);
      expect(item.weaponId).toBe(id);
      expect(BUY_CATEGORY_ORDER).toContain(item.category);
      expect(item.kind).toBe(getWeaponCategory(id) === 'pistol' ? 'secondary' : 'primary');
    }
    expect(BUY_ITEMS.ak47.teamOnly).toBe('t');
    expect(BUY_ITEMS.m4a4.teamOnly).toBe('ct');
    expect(BUY_ITEMS.glock18.teamOnly).toBe('t');
    expect(BUY_ITEMS.usp.teamOnly).toBe('ct');
    expect(BUY_ITEMS.famas.teamOnly).toBe('ct');
    expect(BUY_ITEMS.galil.teamOnly).toBe('t');
    expect(BUY_ITEMS.mag7.teamOnly).toBe('ct');
    expect(BUY_ITEMS.sawedoff.teamOnly).toBe('t');
    expect(BUY_ITEMS.g3sg1.teamOnly).toBe('t');
    expect(BUY_ITEMS.scar20.teamOnly).toBe('ct');
    expect(BUY_ITEMS.smoke.teamOnly).toBeUndefined();
    expect(BUY_ITEMS.molotov.teamOnly).toBe('t');
    expect(BUY_ITEMS.incendiary.teamOnly).toBe('ct');
  });

  it('offers utility in the buy menu and maps grenade slots 4-8 by team', () => {
    for (const g of ['he', 'flash', 'smoke', 'molotov', 'incendiary', 'decoy'] as const) {
      expect(WEAPONS[g].kind).toBe('grenade');
      expect(BUY_ITEMS[g]?.kind).toBe('grenade');
      expect(BUY_ITEMS[g]?.grenadeType).toBe(g);
    }
    const loadout = getBombDefaultLoadoutForTeam('t');
    expect(getWeaponBySlot(loadout, 4, 't')).toBe('he');
    expect(getWeaponBySlot(loadout, 5, 't')).toBe('flash');
    expect(getWeaponBySlot(loadout, 6, 't')).toBe('smoke');
    expect(getWeaponBySlot(loadout, 7, 't')).toBe('molotov');
    expect(getWeaponBySlot(loadout, 7, 'ct')).toBe('incendiary');
    expect(getWeaponBySlot(loadout, 8, 't')).toBe('decoy');
  });

  it('offers a knife skin catalog with buy entries', () => {
    expect(KNIFE_SKINS.length).toBeGreaterThanOrEqual(24);
    const ids = new Set(KNIFE_SKINS.map((s) => s.id));
    expect(ids.size).toBe(KNIFE_SKINS.length);
    for (const skin of KNIFE_SKINS) {
      const item = BUY_ITEMS[skin.id];
      expect(item, `missing buy item ${skin.id}`).toBeDefined();
      expect(item.kind).toBe('knifeSkin');
      expect(item.knifeSkin).toBe(skin.id);
      expect(item.price).toBe(skin.price);
      expect(item.category).toBe('刀皮');
      expect(getKnifeSkinById(skin.id)?.name).toBe(skin.name);
    }
    expect(getKnifeSkinById('default')).toBeNull();
    expect(getKnifeSkinById('nope')).toBeNull();
  });

  it('keeps legacy defaults while bomb mode uses CS sidearm defaults', () => {
    expect(getDefaultLoadoutForTeam('t')).toEqual({ primary: 'ak47', secondary: 'deagle' });
    expect(getDefaultLoadoutForTeam('ct')).toEqual({ primary: 'm4a1', secondary: 'usp' });
    expect(getBombDefaultLoadoutForTeam('t')).toEqual({ primary: 'ak47', secondary: 'glock18' });
    expect(getBombDefaultLoadoutForTeam('ct')).toEqual({ primary: 'm4a1', secondary: 'usp' });
  });
});
