import { describe, it, expect } from 'vitest';
import { MOVEMENT_CONFIG } from './config';
import type { MapBox, MapDef } from './maps';
import { stepSourcePhysics } from './movement';
import type { SourcePlayerState } from './movement';

function box(
  id: string,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
  material: MapBox['material'] = 'concrete',
): MapBox {
  return { id, min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ }, material };
}

function makeMap(extra: MapBox[] = []): MapDef {
  return {
    id: 'mini_warehouse',
    name: 'movement test',
    description: 'test',
    bounds: { minX: -20, maxX: 20, minY: 0, maxY: 12, minZ: -30, maxZ: 20 },
    skyColor: '#fff',
    fogColor: '#fff',
    fogNear: 10,
    fogFar: 50,
    ambientColor: '#fff',
    sunColor: '#fff',
    sunDir: { x: 0, y: 1, z: 0 },
    boxes: [box('ground', -20, -1, -30, 20, 0, 20, 'sand_ground'), ...extra],
    spawns: { ct: [], t: [], ffa: [] },
  };
}

function makePlayer(overrides: Partial<SourcePlayerState> = {}): SourcePlayerState {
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
    crouchBlend: 0,
    landSlowSec: 0,
    landSlowTotalSec: 0,
    ...overrides,
  };
}

function input(overrides: Partial<Parameters<typeof stepSourcePhysics>[1]> = {}) {
  return {
    forward: 0,
    right: 0,
    jump: false,
    crouch: false,
    walk: false,
    yaw: 0,
    pitch: 0,
    speedMult: 1,
    ...overrides,
  };
}

const DT = 1 / 60;

describe('Source-style movement (Prompt 4)', () => {
  it('accelerates to 250 u/s (2.5 m/s), then friction stops quickly', () => {
    const map = makeMap();
    let p = makePlayer();
    for (let i = 0; i < 120; i++) {
      p = stepSourcePhysics(p, input({ forward: 1 }), DT, map);
    }
    const speed = Math.hypot(p.vx, p.vz);
    expect(speed).toBeGreaterThan(2.45);
    expect(speed).toBeLessThan(2.51);

    let stopTime = 0;
    while (Math.hypot(p.vx, p.vz) > 0.05 && stopTime < 2) {
      p = stepSourcePhysics(p, input(), DT, map);
      stopTime += DT;
    }
    expect(stopTime).toBeLessThan(0.8);
  });

  it('walk (1.3 m/s) and crouch (0.85 m/s) have distinct speeds', () => {
    const map = makeMap();
    let walk = makePlayer();
    let crouch = makePlayer();
    for (let i = 0; i < 120; i++) {
      walk = stepSourcePhysics(walk, input({ forward: 1, walk: true }), DT, map);
      crouch = stepSourcePhysics(crouch, input({ forward: 1, crouch: true }), DT, map);
    }
    expect(Math.hypot(walk.vx, walk.vz)).toBeCloseTo(MOVEMENT_CONFIG.walkSpeed, 1);
    expect(Math.hypot(crouch.vx, crouch.vz)).toBeCloseTo(MOVEMENT_CONFIG.crouchSpeed, 1);
    expect(crouch.crouched).toBe(true);
  });

  it('jump reaches ~57 units (0.57 m)', () => {
    const map = makeMap();
    let p = makePlayer();
    let maxY = 0;
    for (let i = 0; i < 90; i++) {
      p = stepSourcePhysics(p, input({ jump: i === 0 }), DT, map);
      maxY = Math.max(maxY, p.y);
    }
    expect(maxY).toBeGreaterThan(0.5);
    expect(maxY).toBeLessThan(0.62);
    expect(p.onGround).toBe(true);
  });

  it('air strafing cannot build infinite speed', () => {
    const map = makeMap();
    let p = makePlayer();
    for (let i = 0; i < 60; i++) {
      p = stepSourcePhysics(p, input({ forward: 1 }), DT, map);
    }
    p = { ...p, vy: MOVEMENT_CONFIG.jumpSpeed, onGround: false };
    let maxSpeed = 0;
    for (let i = 0; i < 60; i++) {
      p = stepSourcePhysics(
        p,
        input({ forward: 1, right: Math.sin(i * 0.2) }),
        DT,
        map,
      );
      maxSpeed = Math.max(maxSpeed, Math.hypot(p.vx, p.vz));
    }
    expect(maxSpeed).toBeLessThan(MOVEMENT_CONFIG.maxSpeed * 1.15);
  });

  it('auto-steps up three stairs (<= 45 cm) smoothly and stays grounded', () => {
    const map = makeMap([
      box('s1', -1, 0, -2, 1, 0.15, -1),
      box('s2', -1, 0, -3, 1, 0.3, -2),
      box('s3', -1, 0, -4, 1, 0.45, -3),
      box('landing', -2, 0, -8, 2, 0.45, -4),
    ]);
    let p = makePlayer({ z: 0 });
    let maxFrameJump = 0;
    let prevY = 0;
    for (let i = 0; i < 180; i++) {
      p = stepSourcePhysics(p, input({ forward: 1 }), DT, map);
      maxFrameJump = Math.max(maxFrameJump, Math.abs(p.y - prevY));
      prevY = p.y;
    }
    expect(p.y).toBeCloseTo(0.45, 3);
    expect(p.z).toBeLessThan(-4.5);
    expect(p.onGround).toBe(true);
    expect(maxFrameJump).toBeLessThanOrEqual(0.46);
  });

  it('slides along walls instead of sticking', () => {
    const map = makeMap([box('wall', -2, 0, -4, 10, 4, -3)]);
    let p = makePlayer();
    for (let i = 0; i < 120; i++) {
      p = stepSourcePhysics(p, input({ forward: 1, right: 1 }), DT, map);
    }
    // Wall blocks z at -2.6 (wall min z -3 + radius 0.4) but x keeps sliding positive
    expect(p.z).toBeCloseTo(-3 + MOVEMENT_CONFIG.playerRadius, 2);
    expect(p.x).toBeGreaterThan(0.8);
  });

  it('applies a 0.2–0.4s landing slowdown after a high fall', () => {
    const map = makeMap();
    let p = makePlayer({ y: 6, onGround: false });
    let landed = false;
    for (let i = 0; i < 120 && !landed; i++) {
      p = stepSourcePhysics(p, input(), DT, map);
      if (p.onGround) landed = true;
    }
    expect(landed).toBe(true);
    expect(p.landSlowSec ?? 0).toBeGreaterThanOrEqual(0.2 - DT);
    expect(p.landSlowSec ?? 0).toBeLessThanOrEqual(0.4 + 1e-6);
  });

  it('smoothly crouches and refuses to stand under a low ceiling', () => {
    const map = makeMap([box('ceiling', -2, 1.3, 5, 2, 2, 9)]);
    // Crouch transition over ~0.12s
    let p = makePlayer();
    p = stepSourcePhysics(p, input({ crouch: true }), DT, map);
    expect(p.crouchBlend ?? 0).toBeGreaterThan(0);
    expect(p.crouchBlend ?? 0).toBeLessThan(1);
    for (let i = 0; i < 15; i++) {
      p = stepSourcePhysics(p, input({ crouch: true }), DT, map);
    }
    expect(p.crouchBlend).toBe(1);
    expect(p.crouched).toBe(true);

    // Under the 1.3m ceiling, standing is blocked while crouched
    let under = makePlayer({ z: 7, crouched: true, crouchBlend: 1 });
    for (let i = 0; i < 30; i++) {
      under = stepSourcePhysics(under, input({ crouch: false }), DT, map);
    }
    expect(under.crouched).toBe(true);
    expect(under.crouchBlend ?? 0).toBeGreaterThan(0.5);

    // Outside the ceiling, standing works again
    let open = makePlayer({ z: 0, crouched: true, crouchBlend: 1 });
    for (let i = 0; i < 30; i++) {
      open = stepSourcePhysics(open, input({ crouch: false }), DT, map);
    }
    expect(open.crouched).toBe(false);
    expect(open.crouchBlend).toBe(0);
  });
});
