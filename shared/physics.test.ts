import { describe, expect, it } from 'vitest';
import {
  BASE_SPEED,
  CROUCH_SPEED,
  EYE_CROUCH_HEIGHT,
  EYE_HEIGHT,
  GRAVITY,
  GUN_GAME_LADDER,
  JUMP_SPEED,
  KEVLAR_HELMET_PRICE,
  KEVLAR_PRICE,
  MAP_LIST,
  MAP_MINI_AWP_ARENA,
  MAP_MINI_DUST2,
  MAP_MINI_INFERNO,
  MAP_MINI_WAREHOUSE,
  MAX_MONEY,
  PLAYER_CROUCH_HEIGHT,
  PLAYER_HEIGHT,
  PLAYER_RADIUS,
  START_MONEY,
  STEP_HEIGHT,
  WEAPONS,
  WEAPON_LIST,
  WEAPON_PRESETS,
  calculateDamageWithArmor,
  getBombSiteAt,
  getCalloutAt,
  getEyePosition,
  getForwardHorizontal,
  getLookDirection,
  getPlayerHitboxes,
  getRightHorizontal,
  getSprayOffset,
  getSprayStepDelta,
  hasLineOfSight,
  isInBuyZone,
  isPointInSmoke,
  isPointSupported,
  isPositionClear,
  isSlotAllowedByPreset,
  raycastMap,
  raycastPlayers,
  segmentIntersectsSmoke,
  stepGrenade,
  stepPlayerPhysics,
  type GrenadePhysicsState,
  type MapDef,
  type PlayerMoveInput,
  type PlayerPhysicsState,
} from './index';

function makeFlatTestMap(extraBoxes: MapDef['boxes'] = []): MapDef {
  return {
    id: 'mini_warehouse',
    name: 'Test Arena',
    description: 'Unit test arena',
    bounds: { minX: -20, maxX: 20, minY: 0, maxY: 12, minZ: -20, maxZ: 20 },
    skyColor: '#000000',
    fogColor: '#000000',
    fogNear: 10,
    fogFar: 50,
    ambientColor: '#ffffff',
    sunColor: '#ffffff',
    sunDir: { x: 0, y: 1, z: 0 },
    boxes: [
      {
        id: 'ground',
        min: { x: -20, y: -1, z: -20 },
        max: { x: 20, y: 0, z: 20 },
        material: 'floor_tile',
      },
      ...extraBoxes,
    ],
    spawns: { ct: [], t: [], ffa: [] },
  };
}

function idleInput(overrides: Partial<PlayerMoveInput> = {}): PlayerMoveInput {
  return {
    forward: 0,
    right: 0,
    jump: false,
    crouch: false,
    walk: false,
    yaw: 0,
    pitch: 0,
    ...overrides,
  };
}

function makePlayer(overrides: Partial<PlayerPhysicsState> = {}): PlayerPhysicsState {
  return {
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
    ...overrides,
  };
}

describe('Weapon definitions, armor, spray patterns, and presets', () => {
  it('defines all CS slots (1..7), new v2 weapons, economy fields, and balanced stats', () => {
    expect(WEAPONS.ak47.headDamage).toBeGreaterThanOrEqual(100);
    expect(WEAPONS.awp.damage).toBeGreaterThanOrEqual(100);
    expect(WEAPONS.awp.canScope).toBe(true);
    expect(WEAPONS.awp.scopeFov).toBe(25);
    expect(WEAPONS.m4a1.fireRateRpm).toBeGreaterThan(WEAPONS.ak47.fireRateRpm);
    expect(WEAPONS.m4a1.baseSpread).toBeLessThan(WEAPONS.ak47.baseSpread);

    // New SMGs & Shotguns
    expect(WEAPONS.mp5.slot).toBe(1);
    expect(WEAPONS.mp5.price).toBe(1500);
    expect(WEAPONS.mp5.killReward).toBe(600);
    expect(WEAPONS.mp5.moveSpeedMult).toBeGreaterThan(WEAPONS.ak47.moveSpeedMult);
    expect(WEAPONS.p90.magSize).toBe(50);
    expect(WEAPONS.p90.price).toBe(2350);
    expect(WEAPONS.nova.pellets).toBe(8);
    expect(WEAPONS.nova.price).toBe(1050);
    expect(WEAPONS.nova.killReward).toBe(900);
    expect(WEAPONS.xm1014.pellets).toBe(6);
    expect(WEAPONS.xm1014.price).toBe(2000);
    expect(WEAPONS.xm1014.killReward).toBe(900);

    // Knife, HE, Flash, Smoke, C4
    expect(WEAPONS.knife.kind).toBe('melee');
    expect(WEAPONS.knife.range).toBeCloseTo(2.4, 2);
    expect(WEAPONS.he.fuseTimeSec).toBeCloseTo(1.8, 2);
    expect(WEAPONS.he.blastRadius).toBeCloseTo(6.5, 2);
    expect(WEAPONS.he.damage).toBe(95);
    expect(WEAPONS.flash.fuseTimeSec).toBeCloseTo(1.5, 2);
    expect(WEAPONS.flash.blastRadius).toBeCloseTo(14, 2);
    expect(WEAPONS.flash.maxBlindDurationSec).toBeCloseTo(3.2, 2);
    expect(WEAPONS.smoke.slot).toBe(6);
    expect(WEAPONS.smoke.fuseTimeSec).toBeCloseTo(1.5, 2);
    expect(WEAPONS.smoke.smokeRadius).toBeCloseTo(4.5, 2);
    expect(WEAPONS.smoke.smokeDurationSec).toBe(15);
    expect(WEAPONS.smoke.price).toBe(300);
    expect(WEAPONS.c4.slot).toBe(7);
    expect(WEAPONS.c4.kind).toBe('c4');
    expect(WEAPONS.c4.price).toBe(0);

    // All weapons have valid armorPen, pellets >= 1, and economy constants
    for (const w of WEAPON_LIST) {
      expect(w.armorPen).toBeGreaterThan(0);
      expect(w.armorPen).toBeLessThanOrEqual(1);
      expect(w.pellets).toBeGreaterThanOrEqual(1);
      expect(w.price).toBeGreaterThanOrEqual(0);
    }
    expect(KEVLAR_PRICE).toBe(650);
    expect(KEVLAR_HELMET_PRICE).toBe(1000);
    expect(START_MONEY).toBe(800);
    expect(MAX_MONEY).toBe(16000);
  });

  it('defines a complete Gun Game ladder and valid weapon presets', () => {
    expect(GUN_GAME_LADDER.length).toBeGreaterThanOrEqual(8);
    expect(GUN_GAME_LADDER[GUN_GAME_LADDER.length - 1]).toBe('knife');
    for (const id of GUN_GAME_LADDER) {
      expect(WEAPONS[id]).toBeDefined();
    }

    expect(isSlotAllowedByPreset('all', 6)).toBe(true);
    expect(isSlotAllowedByPreset('awp_only', 1)).toBe(true);
    expect(isSlotAllowedByPreset('awp_only', 2)).toBe(false);
    expect(isSlotAllowedByPreset('awp_only', 3)).toBe(true);
    expect(WEAPON_PRESETS.awp_only.forcedPrimary).toBe('awp');
    expect(isSlotAllowedByPreset('pistol_only', 1)).toBe(false);
    expect(isSlotAllowedByPreset('pistol_only', 2)).toBe(true);
    expect(isSlotAllowedByPreset('knife_only', 3)).toBe(true);
    expect(isSlotAllowedByPreset('knife_only', 1)).toBe(false);
  });

  it('calculates armor & helmet damage reduction accurately', () => {
    // Unarmored takes full damage with 0 armor loss
    expect(calculateDamageWithArmor(36, false, 0.775, 0, false)).toEqual({
      hpDamage: 36,
      armorLoss: 0,
    });

    // Kevlar without helmet mitigates body shot, does NOT mitigate headshot
    const bodyArmored = calculateDamageWithArmor(36, false, WEAPONS.ak47.armorPen, 100, false);
    expect(bodyArmored.hpDamage).toBeLessThan(36);
    expect(bodyArmored.armorLoss).toBeGreaterThan(0);

    const headNoHelmet = calculateDamageWithArmor(
      WEAPONS.m4a1.headDamage,
      true,
      WEAPONS.m4a1.armorPen,
      100,
      false,
    );
    expect(headNoHelmet).toEqual({ hpDamage: WEAPONS.m4a1.headDamage, armorLoss: 0 });

    // Helmeted headshots: AK-47, AWP, Deagle still 1-tap (>=100); M4A1 & USP reduced (<100)
    expect(
      calculateDamageWithArmor(WEAPONS.ak47.headDamage, true, WEAPONS.ak47.armorPen, 100, true)
        .hpDamage,
    ).toBeGreaterThanOrEqual(100);
    expect(
      calculateDamageWithArmor(WEAPONS.awp.headDamage, true, WEAPONS.awp.armorPen, 100, true)
        .hpDamage,
    ).toBeGreaterThanOrEqual(100);
    expect(
      calculateDamageWithArmor(WEAPONS.deagle.headDamage, true, WEAPONS.deagle.armorPen, 100, true)
        .hpDamage,
    ).toBeGreaterThanOrEqual(100);

    const m4HelmetHs = calculateDamageWithArmor(
      WEAPONS.m4a1.headDamage,
      true,
      WEAPONS.m4a1.armorPen,
      100,
      true,
    );
    expect(m4HelmetHs.hpDamage).toBeLessThan(100);
    expect(m4HelmetHs.hpDamage).toBeGreaterThan(75);
    expect(m4HelmetHs.armorLoss).toBeGreaterThan(0);

    // Partial armor spills unabsorbed damage back to HP
    const lowArmor = calculateDamageWithArmor(100, false, 0.5, 5, true);
    expect(lowArmor.armorLoss).toBe(5);
    expect(lowArmor.hpDamage).toBe(90);
  });

  it('produces deterministic controllable spray patterns', () => {
    // Shot 0 is pinpoint (0, 0) for all weapons
    for (const w of WEAPON_LIST) {
      expect(getSprayOffset(w.id, 0)).toEqual({ pitchOffsetRad: 0, yawOffsetRad: 0 });
    }

    // Determinism across repeated calls
    expect(getSprayOffset('ak47', 10)).toEqual(getSprayOffset('ak47', 10));

    // AK-47 climbs upward then sweeps left (+yaw) and right (-yaw)
    const ak4 = getSprayOffset('ak47', 4);
    const ak11 = getSprayOffset('ak47', 11);
    const ak18 = getSprayOffset('ak47', 18);
    expect(ak4.pitchOffsetRad).toBeGreaterThan(0.04);
    expect(ak11.yawOffsetRad).toBeGreaterThan(0.02);
    expect(ak18.yawOffsetRad).toBeLessThan(-0.02);

    // M4A1-S spray climb is tighter than AK-47
    expect(getSprayOffset('m4a1', 10).pitchOffsetRad).toBeLessThan(
      getSprayOffset('ak47', 10).pitchOffsetRad,
    );

    // Step delta telescopes back to cumulative offset
    let accPitch = 0;
    let accYaw = 0;
    for (let i = 0; i <= 12; i++) {
      const d = getSprayStepDelta('ak47', i);
      accPitch += d.pitchOffsetRad;
      accYaw += d.yawOffsetRad;
    }
    const ak12 = getSprayOffset('ak47', 12);
    expect(accPitch).toBeCloseTo(ak12.pitchOffsetRad, 6);
    expect(accYaw).toBeCloseTo(ak12.yawOffsetRad, 6);

    // Melee/grenades/C4 have zero spray
    expect(getSprayOffset('knife', 5)).toEqual({ pitchOffsetRad: 0, yawOffsetRad: 0 });
    expect(getSprayOffset('smoke', 3)).toEqual({ pitchOffsetRad: 0, yawOffsetRad: 0 });
    expect(getSprayOffset('c4', 2)).toEqual({ pitchOffsetRad: 0, yawOffsetRad: 0 });
  });
});

describe('Look direction convention', () => {
  it('matches Three.js YXZ convention (yaw=0 -> -Z, +PI/2 -> -X, -PI/2 -> +X, PI -> +Z)', () => {
    const north = getLookDirection(0, 0);
    expect(north.x).toBeCloseTo(0, 6);
    expect(north.y).toBeCloseTo(0, 6);
    expect(north.z).toBeCloseTo(-1, 6);

    const west = getLookDirection(Math.PI / 2, 0);
    expect(west.x).toBeCloseTo(-1, 6);
    expect(west.y).toBeCloseTo(0, 6);
    expect(west.z).toBeCloseTo(0, 6);

    const east = getLookDirection(-Math.PI / 2, 0);
    expect(east.x).toBeCloseTo(1, 6);
    expect(east.y).toBeCloseTo(0, 6);
    expect(east.z).toBeCloseTo(0, 6);

    const south = getLookDirection(Math.PI, 0);
    expect(south.x).toBeCloseTo(0, 6);
    expect(south.y).toBeCloseTo(0, 6);
    expect(south.z).toBeCloseTo(1, 6);

    // Positive pitch looks up (+Y), negative pitch looks down (-Y)
    const up45 = getLookDirection(0, Math.PI / 4);
    expect(up45.y).toBeCloseTo(Math.SQRT1_2, 6);
    expect(up45.z).toBeCloseTo(-Math.SQRT1_2, 6);
    expect(Math.hypot(up45.x, up45.y, up45.z)).toBeCloseTo(1, 6);

    const down30 = getLookDirection(0.7, -Math.PI / 6);
    expect(down30.y).toBeCloseTo(-0.5, 6);
    expect(Math.hypot(down30.x, down30.y, down30.z)).toBeCloseTo(1, 6);
  });

  it('produces orthonormal horizontal forward/right basis (right = forward x up)', () => {
    for (const yaw of [0, Math.PI / 4, Math.PI / 2, -Math.PI / 2, Math.PI, -2.1]) {
      const fwd = getForwardHorizontal(yaw);
      const right = getRightHorizontal(yaw);
      expect(Math.hypot(fwd.x, fwd.z)).toBeCloseTo(1, 6);
      expect(Math.hypot(right.x, right.z)).toBeCloseTo(1, 6);
      // dot(fwd, right) = 0
      expect(fwd.x * right.x + fwd.z * right.z).toBeCloseTo(0, 6);
      // cross(fwd, up) = right -> (-fwd.z, 0, fwd.x)
      expect(right.x).toBeCloseTo(-fwd.z, 6);
      expect(right.z).toBeCloseTo(fwd.x, 6);
    }
  });
});

describe('Map geometry and spawn validation', () => {
  for (const map of MAP_LIST) {
    describe(`Map: ${map.id}`, () => {
      it('has valid non-degenerate boxes with unique IDs within bounds', () => {
        const ids = new Set<string>();
        for (const b of map.boxes) {
          expect(ids.has(b.id), `duplicate box id: ${b.id}`).toBe(false);
          ids.add(b.id);
          expect(b.max.x, `${b.id} x`).toBeGreaterThan(b.min.x);
          expect(b.max.y, `${b.id} y`).toBeGreaterThan(b.min.y);
          expect(b.max.z, `${b.id} z`).toBeGreaterThan(b.min.z);
          expect(b.min.x).toBeGreaterThanOrEqual(map.bounds.minX);
          expect(b.max.x).toBeLessThanOrEqual(map.bounds.maxX);
          expect(b.min.z).toBeGreaterThanOrEqual(map.bounds.minZ);
          expect(b.max.z).toBeLessThanOrEqual(map.bounds.maxZ);
        }
      });

      it('has required minimum spawn counts (CT>=8, T>=8, FFA>=14)', () => {
        expect(map.spawns.ct.length).toBeGreaterThanOrEqual(8);
        expect(map.spawns.t.length).toBeGreaterThanOrEqual(8);
        expect(map.spawns.ffa.length).toBeGreaterThanOrEqual(14);
      });

      it('places every spawn point with full standing clearance and solid floor support', () => {
        const allSpawns = [
          ...map.spawns.ct.map((s, i) => ({ label: `ct[${i}]`, s })),
          ...map.spawns.t.map((s, i) => ({ label: `t[${i}]`, s })),
          ...map.spawns.ffa.map((s, i) => ({ label: `ffa[${i}]`, s })),
        ];

        for (const { label, s } of allSpawns) {
          expect(
            isPositionClear(s, false, map, 0.1),
            `${map.id} ${label} (${s.x}, ${s.y}, ${s.z}) overlaps obstacle`,
          ).toBe(true);
          expect(
            isPointSupported(s, map),
            `${map.id} ${label} (${s.x}, ${s.y}, ${s.z}) is not supported on a solid surface`,
          ).toBe(true);

          // Stepping 1 idle frame at spawn must keep the player stable on the ground
          const next = stepPlayerPhysics(
            makePlayer({ x: s.x, y: s.y, z: s.z, yaw: s.yaw }),
            idleInput({ yaw: s.yaw }),
            1 / 60,
            map,
          );
          expect(next.onGround, `${map.id} ${label} should stay grounded`).toBe(true);
          expect(next.y, `${map.id} ${label} y drift`).toBeCloseTo(s.y, 4);
        }
      });
      it('has valid A and B bomb sites, buy zones covering spawns, and callouts', () => {
        expect(map.bombSites).toBeDefined();
        expect(map.bombSites!.length).toBe(2);
        const siteIds = new Set(map.bombSites!.map((s) => s.id));
        expect(siteIds.has('A')).toBe(true);
        expect(siteIds.has('B')).toBe(true);

        for (const site of map.bombSites!) {
          expect(site.radius).toBeGreaterThan(0);
          expect(site.max.x).toBeGreaterThan(site.min.x);
          expect(site.max.y).toBeGreaterThan(site.min.y);
          expect(site.max.z).toBeGreaterThan(site.min.z);
          expect(site.min.x).toBeGreaterThanOrEqual(map.bounds.minX);
          expect(site.max.x).toBeLessThanOrEqual(map.bounds.maxX);
          expect(site.min.z).toBeGreaterThanOrEqual(map.bounds.minZ);
          expect(site.max.z).toBeLessThanOrEqual(map.bounds.maxZ);
          expect(getBombSiteAt(map, site.center)?.id).toBe(site.id);
        }

        expect(map.buyZones).toBeDefined();
        for (const s of map.spawns.ct) {
          expect(isInBuyZone(map, 'ct', s), `${map.id} CT spawn outside buy zone`).toBe(true);
        }
        for (const s of map.spawns.t) {
          expect(isInBuyZone(map, 't', s), `${map.id} T spawn outside buy zone`).toBe(true);
        }

        expect(map.callouts && map.callouts.length).toBeGreaterThan(0);
        expect(getCalloutAt(map, map.spawns.ct[0])).not.toBeNull();
      });
    });
  }

  it('includes all 4 maps and allows walking smoothly up stepped stairs on every map', () => {
    expect(MAP_LIST.map((m) => m.id)).toEqual([
      'mini_dust2',
      'mini_warehouse',
      'mini_inferno',
      'mini_awp_arena',
    ]);

    // Mini Dust2: climb A-Long ramp from z=-6.5 northward onto A-Site (y=1.6) at x=22
    let dustPlayer = makePlayer({ x: 22, y: 0, z: -6.5, yaw: 0 });
    for (let i = 0; i < 90; i++) {
      dustPlayer = stepPlayerPhysics(
        dustPlayer,
        idleInput({ forward: 1, yaw: 0 }),
        1 / 60,
        MAP_MINI_DUST2,
      );
    }
    expect(dustPlayer.y).toBeCloseTo(1.6, 2);
    expect(dustPlayer.z).toBeLessThan(-11.5);
    expect(dustPlayer.onGround).toBe(true);

    // Mini Dust2: climb Short/Catwalk stairs from z=-6.0 northward onto deck (y=1.6) at x=13.5
    let catPlayer = makePlayer({ x: 13.5, y: 0, z: -6.0, yaw: 0 });
    for (let i = 0; i < 80; i++) {
      catPlayer = stepPlayerPhysics(
        catPlayer,
        idleInput({ forward: 1, yaw: 0 }),
        1 / 60,
        MAP_MINI_DUST2,
      );
    }
    expect(catPlayer.y).toBeCloseTo(1.6, 2);
    expect(catPlayer.z).toBeLessThan(-10.5);
    expect(catPlayer.onGround).toBe(true);

    // Mini Dust2: climb CT-to-A stairs from z=-25.5 southward onto A-Site (y=1.6) at x=18.5
    let ctAPlayer = makePlayer({ x: 18.5, y: 0, z: -25.5, yaw: Math.PI });
    for (let i = 0; i < 80; i++) {
      ctAPlayer = stepPlayerPhysics(
        ctAPlayer,
        idleInput({ forward: 1, yaw: Math.PI }),
        1 / 60,
        MAP_MINI_DUST2,
      );
    }
    expect(ctAPlayer.y).toBeCloseTo(1.6, 2);
    expect(ctAPlayer.z).toBeGreaterThan(-21.5);
    expect(ctAPlayer.onGround).toBe(true);

    // Mini Warehouse: climb West catwalk north stairs from z=-12.0 southward onto deck (y=2.0) at x=-15
    let whPlayer = makePlayer({ x: -15, y: 0, z: -12.0, yaw: Math.PI });
    for (let i = 0; i < 110; i++) {
      whPlayer = stepPlayerPhysics(
        whPlayer,
        idleInput({ forward: 1, yaw: Math.PI }),
        1 / 60,
        MAP_MINI_WAREHOUSE,
      );
    }
    expect(whPlayer.y).toBeCloseTo(2.0, 2);
    expect(whPlayer.z).toBeGreaterThan(-6.5);
    expect(whPlayer.onGround).toBe(true);

    // Mini Inferno: climb Apartments south stairs from z=10.5 northward onto 2nd-floor balcony (y=1.6) at x=23.5
    let infPlayer = makePlayer({ x: 23.5, y: 0, z: 10.5, yaw: 0 });
    for (let i = 0; i < 95; i++) {
      infPlayer = stepPlayerPhysics(
        infPlayer,
        idleInput({ forward: 1, yaw: 0 }),
        1 / 60,
        MAP_MINI_INFERNO,
      );
    }
    expect(infPlayer.y).toBeCloseTo(1.6, 2);
    expect(infPlayer.z).toBeLessThan(6.0);
    expect(infPlayer.onGround).toBe(true);

    // Mini AWP Arena: climb West bridge stairs eastward (yaw = -PI/2 -> +X) onto bridge (y=2.4)
    let awpBridgePlayer = makePlayer({ x: -15.8, y: 0, z: 0, yaw: -Math.PI / 2 });
    for (let i = 0; i < 120; i++) {
      awpBridgePlayer = stepPlayerPhysics(
        awpBridgePlayer,
        idleInput({ forward: 1, yaw: -Math.PI / 2 }),
        1 / 60,
        MAP_MINI_AWP_ARENA,
      );
    }
    expect(awpBridgePlayer.y).toBeCloseTo(2.4, 2);
    expect(awpBridgePlayer.x).toBeGreaterThan(-9.5);
    expect(awpBridgePlayer.onGround).toBe(true);

    // Mini AWP Arena: walk cleanly through the center underpass (z = 4 -> -4 at x = 0, clearance 2.05m)
    let underpassPlayer = makePlayer({ x: 0, y: 0, z: 4.0, yaw: 0 });
    for (let i = 0; i < 100; i++) {
      underpassPlayer = stepPlayerPhysics(
        underpassPlayer,
        idleInput({ forward: 1, yaw: 0 }),
        1 / 60,
        MAP_MINI_AWP_ARENA,
      );
    }
    expect(underpassPlayer.y).toBeCloseTo(0, 3);
    expect(underpassPlayer.z).toBeLessThan(-3.5);
  });
});

describe('Player movement, collision, jump, stairs, and crouch physics', () => {
  it('moves forward along -Z when yaw=0 and strafes along +X', () => {
    const map = makeFlatTestMap();
    let p = makePlayer();
    for (let i = 0; i < 30; i++) {
      p = stepPlayerPhysics(p, idleInput({ forward: 1, yaw: 0 }), 1 / 60, map);
    }
    expect(p.z).toBeLessThan(-2.0);
    expect(p.x).toBeCloseTo(0, 4);
    expect(Math.abs(p.vz)).toBeCloseTo(BASE_SPEED, 1);

    let pRight = makePlayer();
    for (let i = 0; i < 30; i++) {
      pRight = stepPlayerPhysics(pRight, idleInput({ right: 1, yaw: 0 }), 1 / 60, map);
    }
    expect(pRight.x).toBeGreaterThan(2.0);
    expect(pRight.z).toBeCloseTo(0, 4);
  });

  it('stops cleanly against a solid wall without clipping', () => {
    const map = makeFlatTestMap([
      {
        id: 'front_wall',
        min: { x: -4, y: 0, z: -4 },
        max: { x: 4, y: 3, z: -3 },
        material: 'concrete',
      },
    ]);

    let p = makePlayer({ x: 0, y: 0, z: 0 });
    for (let i = 0; i < 120; i++) {
      p = stepPlayerPhysics(p, idleInput({ forward: 1, yaw: 0 }), 1 / 60, map);
    }
    // Wall South face is at z = -3; player center must stop at >= -3 + PLAYER_RADIUS
    expect(p.z).toBeGreaterThanOrEqual(-3 + PLAYER_RADIUS - 1e-4);
    expect(p.z).toBeCloseTo(-3 + PLAYER_RADIUS, 3);
    expect(p.vz).toBe(0);
  });

  it('jumps with JUMP_SPEED and lands back on ground under GRAVITY', () => {
    const map = makeFlatTestMap();
    let p = makePlayer();
    p = stepPlayerPhysics(p, idleInput({ jump: true }), 1 / 60, map);
    expect(p.onGround).toBe(false);
    expect(p.vy).toBeCloseTo(JUMP_SPEED - GRAVITY / 60, 4);

    let maxY = p.y;
    for (let i = 0; i < 90; i++) {
      p = stepPlayerPhysics(p, idleInput(), 1 / 60, map);
      if (p.y > maxY) maxY = p.y;
    }

    const expectedApex = (JUMP_SPEED * JUMP_SPEED) / (2 * GRAVITY);
    expect(maxY).toBeGreaterThan(expectedApex * 0.9);
    expect(maxY).toBeLessThanOrEqual(expectedApex + 0.05);
    expect(p.onGround).toBe(true);
    expect(p.y).toBeCloseTo(0, 4);
    expect(p.vy).toBe(0);
  });

  it('auto-steps onto ledges <= STEP_HEIGHT and is blocked by ledges > STEP_HEIGHT', () => {
    const stepMap = makeFlatTestMap([
      {
        id: 'walkable_step',
        min: { x: -3, y: 0, z: -8 },
        max: { x: 3, y: 0.45, z: -2 },
        material: 'concrete',
      },
    ]);
    let p = makePlayer({ x: 0, y: 0, z: -0.5 });
    for (let i = 0; i < 45; i++) {
      p = stepPlayerPhysics(p, idleInput({ forward: 1 }), 1 / 60, stepMap);
    }
    expect(p.y).toBeCloseTo(0.45, 3);
    expect(p.z).toBeLessThan(-2.2);
    expect(p.onGround).toBe(true);

    // Tall ledge > STEP_HEIGHT must block walking forward without jumping
    const tallMap = makeFlatTestMap([
      {
        id: 'tall_ledge',
        min: { x: -3, y: 0, z: -4 },
        max: { x: 3, y: STEP_HEIGHT + 0.25, z: -2 },
        material: 'concrete',
      },
    ]);
    let p2 = makePlayer({ x: 0, y: 0, z: -0.5 });
    for (let i = 0; i < 60; i++) {
      p2 = stepPlayerPhysics(p2, idleInput({ forward: 1 }), 1 / 60, tallMap);
    }
    expect(p2.y).toBeCloseTo(0, 3);
    expect(p2.z).toBeCloseTo(-2 + PLAYER_RADIUS, 3);
  });

  it('reduces speed & eye height while crouching and prevents uncrouching under low ceilings', () => {
    const lowTunnelMap = makeFlatTestMap([
      {
        id: 'low_ceiling',
        min: { x: -3, y: 1.35, z: -6 },
        max: { x: 3, y: 2.5, z: -2 },
        material: 'wall_dark',
      },
    ]);

    // Crouch slows speed to CROUCH_SPEED and passes under 1.35m ceiling (crouch height = 1.15m)
    let p = makePlayer({ x: 0, y: 0, z: 0 });
    for (let i = 0; i < 80; i++) {
      p = stepPlayerPhysics(p, idleInput({ forward: 1, crouch: true }), 1 / 60, lowTunnelMap);
    }
    expect(p.crouched).toBe(true);
    expect(Math.abs(p.vz)).toBeCloseTo(CROUCH_SPEED, 1);
    expect(p.z).toBeLessThan(-2.5);
    expect(getEyePosition(p, true).y).toBeCloseTo(EYE_CROUCH_HEIGHT, 4);
    expect(getEyePosition(p, false).y).toBeCloseTo(EYE_HEIGHT, 4);

    // Release crouch while directly underneath the 1.35m ceiling: must remain crouched
    p = stepPlayerPhysics(p, idleInput({ crouch: false }), 1 / 60, lowTunnelMap);
    expect(p.crouched).toBe(true);
  });
});

describe('Raycasting: world occlusion and head vs body hitboxes', () => {
  it('detects map box hit distance and outward normal', () => {
    const map = makeFlatTestMap([
      {
        id: 'wall',
        min: { x: -2, y: 0, z: -6 },
        max: { x: 2, y: 3, z: -5 },
        material: 'brick',
      },
    ]);

    const hit = raycastMap({ x: 0, y: 1.5, z: 0 }, { x: 0, y: 0, z: -1 }, 50, map);
    expect(hit).not.toBeNull();
    expect(hit!.boxId).toBe('wall');
    expect(hit!.distance).toBeCloseTo(5, 4);
    expect(hit!.point.z).toBeCloseTo(-5, 4);
    expect(hit!.normal).toEqual({ x: 0, y: 0, z: 1 });
  });

  it('distinguishes standing headshot vs bodyshot and respects crouch height', () => {
    const standingTarget = { id: 'p1', x: 0, y: 0, z: -10, crouched: false };
    const crouchedTarget = { id: 'p2', x: 0, y: 0, z: -10, crouched: true };

    const standingBoxes = getPlayerHitboxes(standingTarget);
    expect(standingBoxes.head.max.y).toBeCloseTo(PLAYER_HEIGHT, 4);

    const crouchedBoxes = getPlayerHitboxes(crouchedTarget);
    expect(crouchedBoxes.head.max.y).toBeCloseTo(PLAYER_CROUCH_HEIGHT, 4);

    // Aim at standing eye level (y = 1.58) -> hits standing head, misses crouched player
    const standHeadHit = raycastPlayers(
      { x: 0, y: 1.58, z: 0 },
      { x: 0, y: 0, z: -1 },
      50,
      [standingTarget],
    );
    expect(standHeadHit).not.toBeNull();
    expect(standHeadHit!.hitbox).toBe('head');
    expect(standHeadHit!.playerId).toBe('p1');

    const missCrouched = raycastPlayers(
      { x: 0, y: 1.58, z: 0 },
      { x: 0, y: 0, z: -1 },
      50,
      [crouchedTarget],
    );
    expect(missCrouched).toBeNull();

    // Aim at y = 1.0 -> hits standing body, hits crouched head!
    const standBodyHit = raycastPlayers(
      { x: 0, y: 1.0, z: 0 },
      { x: 0, y: 0, z: -1 },
      50,
      [standingTarget],
    );
    expect(standBodyHit).not.toBeNull();
    expect(standBodyHit!.hitbox).toBe('body');

    const crouchHeadHit = raycastPlayers(
      { x: 0, y: 1.0, z: 0 },
      { x: 0, y: 0, z: -1 },
      50,
      [crouchedTarget],
    );
    expect(crouchHeadHit).not.toBeNull();
    expect(crouchHeadHit!.hitbox).toBe('head');

    // Aim at y = 0.5 -> hits crouched body
    const crouchBodyHit = raycastPlayers(
      { x: 0, y: 0.5, z: 0 },
      { x: 0, y: 0, z: -1 },
      50,
      [crouchedTarget],
    );
    expect(crouchBodyHit).not.toBeNull();
    expect(crouchBodyHit!.hitbox).toBe('body');

    // Excludes shooter's own ID and dead targets
    const excluded = raycastPlayers(
      { x: 0, y: 1.58, z: 0 },
      { x: 0, y: 0, z: -1 },
      50,
      [standingTarget],
      'p1',
    );
    expect(excluded).toBeNull();
  });

  it('occludes player hit behind solid map wall when combining raycastMap + raycastPlayers', () => {
    const map = makeFlatTestMap([
      {
        id: 'cover_wall',
        min: { x: -3, y: 0, z: -6 },
        max: { x: 3, y: 3, z: -5 },
        material: 'concrete',
      },
    ]);
    const targetBehindWall = { id: 'enemy', x: 0, y: 0, z: -10, crouched: false };
    const origin = { x: 0, y: 1.58, z: 0 };
    const dir = { x: 0, y: 0, z: -1 };

    const worldHit = raycastMap(origin, dir, 100, map);
    expect(worldHit).not.toBeNull();
    expect(worldHit!.distance).toBeCloseTo(5, 4);

    const playerHit = raycastPlayers(
      origin,
      dir,
      worldHit ? worldHit.distance : 100,
      [targetBehindWall],
    );
    expect(playerHit).toBeNull();
  });
});

describe('Grenade bounce physics and line of sight', () => {
  it('bounces off walls and ground with damped velocity and stays inside arena', () => {
    const map = makeFlatTestMap([
      {
        id: 'bounce_wall',
        min: { x: -4, y: 0, z: -5 },
        max: { x: 4, y: 4, z: -4 },
        material: 'concrete',
      },
    ]);

    let g: GrenadePhysicsState = {
      x: 0,
      y: 1.5,
      z: 0,
      vx: 0,
      vy: 2.0,
      vz: -16.0,
    };

    let wallBounced = false;
    let floorBounced = false;
    let bounceEvents = 0;

    for (let i = 0; i < 120; i++) {
      g = stepGrenade(g, 1 / 60, map);
      if (g.bounced && g.bounceNormal) {
        bounceEvents++;
        if (g.bounceNormal.z > 0.5) wallBounced = true;
        if (g.bounceNormal.y > 0.5) floorBounced = true;
      }
      // Must never tunnel through wall or below ground
      expect(g.z).toBeGreaterThan(-4);
      expect(g.y).toBeGreaterThanOrEqual(0.11);
    }

    expect(wallBounced).toBe(true);
    expect(floorBounced).toBe(true);
    // Should only emit discrete bounce events, not spam every rolling tick
    expect(bounceEvents).toBeGreaterThanOrEqual(2);
    expect(bounceEvents).toBeLessThan(12);
    // Velocity must have reversed back southward (+Z) and damped below initial throw speed
    expect(g.vz).toBeGreaterThan(0);
    expect(Math.hypot(g.vx, g.vy, g.vz)).toBeLessThan(16);

    // Continuing to roll should smoothly bring the grenade to rest
    for (let i = 0; i < 240; i++) {
      g = stepGrenade(g, 1 / 60, map);
    }
    expect(Math.hypot(g.vx, g.vy, g.vz)).toBe(0);
  });

  it('checks line of sight accurately around solid walls', () => {
    const map = makeFlatTestMap([
      {
        id: 'divider',
        min: { x: -2, y: 0, z: -1 },
        max: { x: 2, y: 3, z: 1 },
        material: 'brick',
      },
    ]);

    expect(hasLineOfSight({ x: 0, y: 1.5, z: 5 }, { x: 0, y: 1.5, z: -5 }, map)).toBe(false);
    expect(hasLineOfSight({ x: 4, y: 1.5, z: 5 }, { x: 4, y: 1.5, z: -5 }, map)).toBe(true);
    expect(hasLineOfSight({ x: 0, y: 3.5, z: 5 }, { x: 0, y: 3.5, z: -5 }, map)).toBe(true);
  });

  it('detects point and sightline intersection with active smoke volumes', () => {
    const smokes = [{ x: 0, y: 0, z: 0, radius: 4.5 }];
    expect(isPointInSmoke({ x: 1, y: 1.5, z: 1 }, smokes)).toBe(true);
    expect(isPointInSmoke({ x: 10, y: 1.5, z: 0 }, smokes)).toBe(false);
    expect(
      segmentIntersectsSmoke({ x: 0, y: 1.5, z: 10 }, { x: 0, y: 1.5, z: -10 }, smokes),
    ).toBe(true);
    expect(
      segmentIntersectsSmoke({ x: 8, y: 1.5, z: 10 }, { x: 8, y: 1.5, z: -10 }, smokes),
    ).toBe(false);
  });
});
