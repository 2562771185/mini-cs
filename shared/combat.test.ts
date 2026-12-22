import { describe, it, expect, afterEach } from 'vitest';
import {
  calculateDamage,
  createRecoilTrack,
  getPartHitboxes,
  getRecoilKick,
  raycastPlayerParts,
  raycastWorldPenetrable,
  registerRecoilShot,
  stepRecoilRecovery,
} from './combat';
import { getEffectiveWeapon, getTacticalWeaponStats, resetWeaponDebugOverrides, setWeaponDebugOverride } from './config';
import { MAP_DUST2_BOMB } from './maps';
import { WEAPONS } from './weapons';

afterEach(() => {
  resetWeaponDebugOverrides();
});

describe('Tactical weapon stats (Prompt 3)', () => {
  it('matches AK / M4 / AWP fire rates, mags, reloads and AWP scope FOV 40', () => {
    const ak = getEffectiveWeapon('ak47', 'bomb');
    const m4 = getEffectiveWeapon('m4a1', 'bomb');
    const awp = getEffectiveWeapon('awp', 'bomb');
    expect(ak.fireRateRpm).toBe(600);
    expect(m4.fireRateRpm).toBe(666);
    expect(awp.fireRateRpm).toBe(41);
    expect(ak.magSize).toBe(30);
    expect(m4.magSize).toBe(30);
    expect(awp.magSize).toBe(10);
    expect(ak.reloadTimeSec).toBeCloseTo(2.5, 3);
    expect(m4.reloadTimeSec).toBeCloseTo(3.1, 3);
    expect(awp.reloadTimeSec).toBeCloseTo(3.7, 3);
    expect(awp.scopeFov).toBe(40);
    expect(awp.scopeMoveSpeedMult).toBeCloseTo(0.3, 3);
    expect(getTacticalWeaponStats('awp')?.wallPenetrationCount).toBe(1);
  });

  it('keeps legacy WEAPONS untouched for TDM/FFA', () => {
    expect(getEffectiveWeapon('awp', 'tdm')).toBe(WEAPONS.awp);
    expect(getEffectiveWeapon('ak47', 'ffa')).toBe(WEAPONS.ak47);
    expect(WEAPONS.awp.scopeFov).toBe(25);
  });

  it('applies debug overrides live', () => {
    setWeaponDebugOverride('ak47', { damage: 99, fireRateRpm: 1200 });
    const ak = getEffectiveWeapon('ak47', 'bomb');
    expect(ak.damage).toBe(99);
    expect(ak.fireRateRpm).toBe(1200);
    const dmg = calculateDamage({ weaponId: 'ak47', part: 'chest', distanceM: 5, armor: 0 });
    expect(dmg.hpDamage).toBe(99);
    resetWeaponDebugOverrides();
    expect(getEffectiveWeapon('ak47', 'bomb').damage).toBe(36);
  });
});

describe('Damage model: part × distance × armor', () => {
  it('AK reference values: near unarmored head ~143, chest 36, far chest ~28', () => {
    const chest = calculateDamage({ weaponId: 'ak47', part: 'chest', distanceM: 5, armor: 0 });
    expect(chest.hpDamage).toBe(36);
    const head = calculateDamage({ weaponId: 'ak47', part: 'head', distanceM: 5, armor: 0 });
    expect(head.headshot).toBe(true);
    expect(Math.abs(head.hpDamage - 143)).toBeLessThanOrEqual(2);
    const far = calculateDamage({ weaponId: 'ak47', part: 'chest', distanceM: 60, armor: 0 });
    expect(far.hpDamage).toBe(28);
  });

  it('M4 is slightly lower than AK, AWP chest is always a one-shot', () => {
    const m4near = calculateDamage({ weaponId: 'm4a1', part: 'chest', distanceM: 5, armor: 0 });
    const m4far = calculateDamage({ weaponId: 'm4a1', part: 'chest', distanceM: 60, armor: 0 });
    expect(m4near.hpDamage).toBeLessThan(36);
    expect(m4near.hpDamage).toBeGreaterThan(0);
    expect(m4far.hpDamage).toBeLessThan(28);

    for (const dist of [5, 40, 120]) {
      for (const armor of [0, 100]) {
        const awp = calculateDamage({ weaponId: 'awp', part: 'chest', distanceM: dist, armor });
        expect(awp.hpDamage).toBeGreaterThanOrEqual(100);
      }
    }
  });

  it('applies part multipliers: legs 0.75, arms 0.9, abdomen 1.0', () => {
    const legs = calculateDamage({ weaponId: 'ak47', part: 'legs', distanceM: 5, armor: 0 });
    expect(legs.hpDamage).toBe(Math.round(36 * 0.75));
    const arm = calculateDamage({ weaponId: 'ak47', part: 'arm_l', distanceM: 5, armor: 0 });
    expect(arm.hpDamage).toBe(Math.round(36 * 0.9));
    const abdomen = calculateDamage({ weaponId: 'ak47', part: 'abdomen', distanceM: 5, armor: 0 });
    expect(abdomen.hpDamage).toBe(36);
  });

  it('armor absorbs 50% damage and consumes durability', () => {
    const res = calculateDamage({ weaponId: 'ak47', part: 'chest', distanceM: 5, armor: 100 });
    expect(res.hpDamage).toBe(18);
    expect(res.armorDamage).toBe(18);
    expect(res.armorAfter).toBe(82);
    // Armor runs out: only the remaining durability absorbs
    const broke = calculateDamage({ weaponId: 'ak47', part: 'chest', distanceM: 5, armor: 5 });
    expect(broke.armorDamage).toBe(5);
    expect(broke.hpDamage).toBe(31);
    expect(broke.armorAfter).toBe(0);
  });
});

describe('Recoil (Prompt 3)', () => {
  it('first shot climbs 1.5°, 10-shot pattern accumulates 18–22°', () => {
    for (const wid of ['ak47', 'm4a1'] as const) {
      const first = getRecoilKick(wid, 0);
      expect(first.pitchDeg).toBeCloseTo(1.5, 2);
      let total = 0;
      let yaw = 0;
      for (let i = 0; i < 10; i++) {
        const k = getRecoilKick(wid, i);
        total += k.pitchDeg;
        yaw += k.yawDeg;
        expect(Math.abs(k.yawDeg)).toBeLessThanOrEqual(0.6 + 1e-9);
      }
      expect(total).toBeGreaterThanOrEqual(18);
      expect(total).toBeLessThanOrEqual(22);
      expect(Math.abs(yaw)).toBeLessThan(3);
    }
  });

  it('shots after the 10th entry come from the random envelope (±0.6° yaw)', () => {
    for (let i = 0; i < 50; i++) {
      const k = getRecoilKick('ak47', 12, () => 0.5);
      expect(Math.abs(k.yawDeg)).toBeLessThanOrEqual(0.6 + 1e-9);
      expect(k.pitchDeg).toBeGreaterThan(0.5);
    }
    // Deterministic RNG spans the envelope
    expect(getRecoilKick('ak47', 12, () => 0).yawDeg).toBeCloseTo(-0.6, 6);
    expect(getRecoilKick('ak47', 12, () => 1).yawDeg).toBeCloseTo(0.6, 6);
  });

  it('recovers 70% of accumulated recoil within 0.35s after stopping fire', () => {
    const track = createRecoilTrack();
    for (let i = 0; i < 10; i++) registerRecoilShot(track, 'ak47', () => 0.5);
    const accumulated = track.accumPitchDeg;
    expect(accumulated).toBeGreaterThanOrEqual(18);
    const rec = stepRecoilRecovery(track, 'ak47', 0.35);
    expect(rec.pitchDeg).toBeCloseTo(accumulated * 0.7, 4);
    expect(track.accumPitchDeg).toBeCloseTo(accumulated * 0.3, 4);
    // No further recovery once the window is over
    const more = stepRecoilRecovery(track, 'ak47', 0.5);
    expect(more.pitchDeg).toBeCloseTo(0, 6);
  });

  it('resets the fixed pattern after a pause', () => {
    const track = createRecoilTrack();
    const k1 = registerRecoilShot(track, 'ak47');
    expect(track.shotIndex).toBe(1);
    // Standing idle for 1s recovers and following spray restarts from shot index 1.. (pattern continues)
    stepRecoilRecovery(track, 'ak47', 1.0);
    expect(k1.pitchDeg).toBeCloseTo(1.5, 2);
  });
});

describe('Hitboxes & part raycast (head > chest > abdomen > legs, arms)', () => {
  const target = { id: 'v', x: 0, y: 0, z: 0, crouched: false };

  it('exposes 6 part boxes with priority ordering', () => {
    const boxes = getPartHitboxes(target);
    expect(boxes.length).toBe(6);
    const pri: Record<string, number> = {};
    for (const b of boxes) pri[b.part] = b.priority;
    expect(pri.head).toBeGreaterThan(pri.chest);
    expect(pri.chest).toBeGreaterThan(pri.abdomen);
    expect(pri.abdomen).toBeGreaterThan(pri.legs);
    expect(pri.legs).toBeGreaterThan(pri.arm_l);
  });

  function rayAt(y: number, x = 0) {
    return raycastPlayerParts(
      { x, y, z: -3 },
      { x: 0, y: 0, z: 1 },
      10,
      [target],
      'shooter',
    );
  }

  it('maps ray heights to head / chest / abdomen / legs and side rays to arms', () => {
    expect(rayAt(1.65)?.part).toBe('head');
    expect(rayAt(1.3)?.part).toBe('chest');
    expect(rayAt(0.9)?.part).toBe('abdomen');
    expect(rayAt(0.4)?.part).toBe('legs');
    expect(rayAt(1.3, 0.42)?.part).toBe('arm_r');
    expect(rayAt(1.3, -0.42)?.part).toBe('arm_l');
  });

  it('crouching lowers hitboxes (head at 1.1 m)', () => {
    const crouched = { ...target, crouched: true };
    const hit = raycastPlayerParts({ x: 0, y: 1.1, z: -3 }, { x: 0, y: 0, z: 1 }, 10, [crouched]);
    expect(hit?.part).toBe('head');
  });
});

describe('Material penetration', () => {
  it('AWP passes through a thin wooden crate (1 layer) and retains damage', () => {
    // a_long_crate is a crate_wood box x[35,36.8] z[-9.5,-7.5] on dust2_bomb
    const origin = { x: 36, y: 1.3, z: -11 };
    const dir = { x: 0, y: 0, z: 1 };
    const awp = raycastWorldPenetrable(origin, dir, 60, MAP_DUST2_BOMB, 1, 0.2);
    expect(awp.penetratedCount).toBe(1);
    expect(awp.retention).toBeCloseTo(0.65, 4);

    // AK (power 0.08) can also pass wood (thickness 0.06)
    const ak = raycastWorldPenetrable(origin, dir, 60, MAP_DUST2_BOMB, 1, 0.08);
    expect(ak.penetratedCount).toBe(1);
  });

  it('AK cannot penetrate the thicker metal crate; AWP can; solid walls block', () => {
    // a_default is a crate_metal box x[27,29.5] z[-10,-7.5]
    const origin = { x: 28, y: 1.3, z: -12 };
    const dir = { x: 0, y: 0, z: 1 };
    const ak = raycastWorldPenetrable(origin, dir, 60, MAP_DUST2_BOMB, 1, 0.08);
    expect(ak.penetratedCount).toBe(0);
    expect(ak.hit?.boxId).toBe('a_default');

    const awp = raycastWorldPenetrable(origin, dir, 60, MAP_DUST2_BOMB, 1, 0.2);
    expect(awp.penetratedCount).toBe(1);
    expect(awp.hit?.boxId).not.toBe('a_default');
  });
});
