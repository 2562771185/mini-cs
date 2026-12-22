import { describe, expect, it } from 'vitest';
import {
  stepPlayerPhysics,
  type GrenadeSnapshot,
  type InputPacket,
  type MapDef,
  type PlayerPhysicsState,
  type PlayerSnapshot,
} from '../shared/index';
import {
  BASE_RAD_PER_PIXEL,
  ControlsManager,
  MAX_MOUSE_DELTA_PX,
  SCOPE_SENSITIVITY_MULT,
  TOUCH_RAD_PER_PIXEL,
} from './controls';
import { GyroAimController } from './gyro';
import {
  LocalPredictor,
  MAX_EXTRAPOLATION_MS,
  MonotonicServerClock,
  SnapshotInterpolator,
  lerpAngle,
} from './net';

function makeArenaMap(): MapDef {
  return {
    id: 'mini_warehouse',
    name: 'Test Arena',
    description: 'Arena for net prediction tests',
    bounds: { minX: -20, maxX: 20, minY: 0, maxY: 10, minZ: -20, maxZ: 20 },
    skyColor: '#000',
    fogColor: '#000',
    fogNear: 10,
    fogFar: 50,
    ambientColor: '#fff',
    sunColor: '#fff',
    sunDir: { x: 0, y: 1, z: 0 },
    boxes: [
      {
        id: 'ground',
        min: { x: -20, y: -1, z: -20 },
        max: { x: 20, y: 0, z: 20 },
        material: 'floor_tile',
      },
      {
        id: 'crate',
        min: { x: -2, y: 0, z: -6 },
        max: { x: 2, y: 2, z: -5 },
        material: 'crate_wood',
      },
    ],
    spawns: { ct: [], t: [], ffa: [] },
  };
}

function makeSnapshot(overrides: Partial<PlayerSnapshot> = {}): PlayerSnapshot {
  return {
    id: 'p1',
    name: 'Player1',
    team: 'ct',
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
    hp: 100,
    armor: 100,
    hasHelmet: true,
    money: 800,
    alive: true,
    respawnTimerSec: 0,
    activeSlot: 1,
    weaponId: 'ak47',
    ammoInMag: 30,
    ammoReserve: 90,
    reloading: false,
    reloadRemainingSec: 0,
    scoped: false,
    hasPrimary: true,
    hasHe: true,
    hasFlash: true,
    hasSmoke: true,
    hasC4: false,
    flashBlindSec: 0,
    kills: 0,
    deaths: 0,
    gunGameLevel: 0,
    killStreak: 0,
    spectatingTargetId: null,
    lastProcessedInputSeq: 0,
    ...overrides,
  };
}

function makeInput(seq: number, overrides: Partial<InputPacket> = {}): InputPacket {
  return {
    seq,
    dt: 1 / 60,
    forward: 1,
    right: 0,
    yaw: 0,
    pitch: 0,
    jump: false,
    crouch: false,
    walk: false,
    fire: false,
    scope: false,
    reload: false,
    switchSlot: 0,
    use: false,
    ...overrides,
  };
}

describe('lerpAngle shortest-path angle interpolation', () => {
  it('interpolates normally within (-PI, PI)', () => {
    expect(lerpAngle(0, Math.PI / 2, 0.5)).toBeCloseTo(Math.PI / 4, 6);
    expect(lerpAngle(-0.5, 0.5, 0.5)).toBeCloseTo(0, 6);
  });

  it('wraps smoothly across the +PI / -PI seam in both directions', () => {
    // From +PI - 0.1 to -PI + 0.1 should go through +PI (NOT through 0)
    const midForward = lerpAngle(Math.PI - 0.1, -Math.PI + 0.1, 0.5);
    expect(Math.abs(midForward)).toBeCloseTo(Math.PI, 5);

    const quarterForward = lerpAngle(Math.PI - 0.2, -Math.PI + 0.2, 0.25);
    expect(quarterForward).toBeCloseTo(Math.PI - 0.1, 5);

    // Reverse direction: from -PI + 0.1 to +PI - 0.1 should also cross the PI seam
    const midReverse = lerpAngle(-Math.PI + 0.1, Math.PI - 0.1, 0.5);
    expect(Math.abs(midReverse)).toBeCloseTo(Math.PI, 5);

    const quarterReverse = lerpAngle(-Math.PI + 0.2, Math.PI - 0.2, 0.25);
    expect(quarterReverse).toBeCloseTo(-Math.PI + 0.1, 5);
  });
});

describe('LocalPredictor client prediction and reconciliation', () => {
  it('reconciles with zero error when server matches predicted ticks and prunes acked inputs', () => {
    const map = makeArenaMap();
    const predictor = new LocalPredictor();
    predictor.reset(makeSnapshot({ x: 0, y: 0, z: 0 }));

    // Simulate server running the exact same physics for first 6 inputs while client sends 10
    let serverState: PlayerPhysicsState = {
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
    };

    const inputs: InputPacket[] = [];
    for (let seq = 1; seq <= 10; seq++) {
      const pkt = makeInput(seq, { forward: 1, right: 0.5, yaw: 0.25, pitch: 0.1 });
      inputs.push(pkt);
      predictor.predictStep(pkt, map, 0.9);

      if (seq <= 6) {
        serverState = stepPlayerPhysics(
          serverState,
          {
            forward: pkt.forward,
            right: pkt.right,
            jump: pkt.jump,
            crouch: pkt.crouch,
            walk: pkt.walk,
            yaw: pkt.yaw,
            pitch: pkt.pitch,
            speedMult: 0.9,
          },
          pkt.dt,
          map,
        );
      }
    }

    expect(predictor.getPendingCount()).toBe(10);
    const predictedBefore = predictor.getState();

    // Server sends snapshot acknowledging up to seq=6
    const result = predictor.reconcile(
      makeSnapshot({
        ...serverState,
        lastProcessedInputSeq: 6,
      }),
      map,
    );

    expect(result.replayedCount).toBe(4); // seq 7, 8, 9, 10 remain unacked
    expect(predictor.getPendingCount()).toBe(4);
    expect(result.correctionDist).toBeLessThan(1e-5);
    expect(result.state.x).toBeCloseTo(predictedBefore.x, 5);
    expect(result.state.z).toBeCloseTo(predictedBefore.z, 5);
    expect(predictor.getRenderErrorMagnitude()).toBe(0);
  });

  it('rewinds, replays unacked inputs, and smoothly corrects when server diverges (e.g. packet drop)', () => {
    const map = makeArenaMap();
    const predictor = new LocalPredictor();
    predictor.reset(makeSnapshot({ x: 0, y: 0, z: 0 }));

    // Client predicts 8 forward ticks; suppose server dropped ticks 3 & 4 before acking seq 5
    let serverState: PlayerPhysicsState = {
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
    };

    const allInputs: InputPacket[] = [];
    for (let seq = 1; seq <= 8; seq++) {
      const pkt = makeInput(seq, { forward: 1, yaw: 0.3, pitch: -0.05 });
      allInputs.push(pkt);
      predictor.predictStep(pkt, map, 1.0);

      // Server only processed seq 1, 2, 5 (dropped 3, 4)
      if (seq === 1 || seq === 2 || seq === 5) {
        serverState = stepPlayerPhysics(
          serverState,
          {
            forward: pkt.forward,
            right: pkt.right,
            jump: pkt.jump,
            crouch: pkt.crouch,
            walk: pkt.walk,
            yaw: pkt.yaw,
            pitch: pkt.pitch,
            speedMult: 1.0,
          },
          pkt.dt,
          map,
        );
      }
    }

    // Compute exact expected state: serverState at seq=5 replayed with unacked inputs 6, 7, 8
    let expected = { ...serverState };
    for (let seq = 6; seq <= 8; seq++) {
      const pkt = allInputs[seq - 1];
      expected = stepPlayerPhysics(
        expected,
        {
          forward: pkt.forward,
          right: pkt.right,
          jump: pkt.jump,
          crouch: pkt.crouch,
          walk: pkt.walk,
          yaw: pkt.yaw,
          pitch: pkt.pitch,
          speedMult: 1.0,
        },
        pkt.dt,
        map,
      );
    }

    const visualBefore = predictor.getRenderPosition();
    const result = predictor.reconcile(
      makeSnapshot({
        ...serverState,
        yaw: 0, // older server yaw must NOT pull local look backward
        pitch: 0,
        lastProcessedInputSeq: 5,
      }),
      map,
    );

    expect(result.replayedCount).toBe(3); // seq 6, 7, 8 replayed
    expect(result.correctionDist).toBeGreaterThan(0.05);
    expect(result.state.x).toBeCloseTo(expected.x, 5);
    expect(result.state.z).toBeCloseTo(expected.z, 5);
    // Preserves local look angles
    expect(result.state.yaw).toBeCloseTo(0.3, 5);
    expect(result.state.pitch).toBeCloseTo(-0.05, 5);

    // Visual position immediately after reconcile stays continuous (smoothed via renderError)
    const visualAfter = predictor.getRenderPosition();
    expect(visualAfter.x).toBeCloseTo(visualBefore.x, 5);
    expect(visualAfter.z).toBeCloseTo(visualBefore.z, 5);
    const errInitial = predictor.getRenderErrorMagnitude();
    expect(errInitial).toBeCloseTo(result.correctionDist, 5);

    // Over render frames, error decays smoothly toward 0
    for (let i = 0; i < 15; i++) {
      predictor.decayRenderError(1 / 60);
    }
    expect(predictor.getRenderErrorMagnitude()).toBeLessThan(errInitial * 0.05);
  });

  it('snaps immediately without smoothing lag on large teleports / respawns', () => {
    const map = makeArenaMap();
    const predictor = new LocalPredictor();
    predictor.reset(makeSnapshot({ x: 0, y: 0, z: 0 }));
    predictor.predictStep(makeInput(1), map, 1.0);

    const res = predictor.reconcile(
      makeSnapshot({ x: 12, y: 0, z: -12, lastProcessedInputSeq: 1 }),
      map,
    );

    expect(res.correctionDist).toBeGreaterThan(10);
    expect(predictor.getRenderErrorMagnitude()).toBe(0);
    expect(predictor.getRenderPosition()).toEqual({ x: 12, y: 0, z: -12 });

    // Dead -> alive transition resets cleanly even if spawn is near death site
    predictor.reconcile(makeSnapshot({ x: 12, y: 0, z: -12, alive: false, hp: 0 }), map);
    predictor.reconcile(
      makeSnapshot({ x: 13, y: 0, z: -12, yaw: Math.PI, alive: true, hp: 100 }),
      map,
    );
    expect(predictor.getRenderErrorMagnitude()).toBe(0);
    expect(predictor.getRenderPosition()).toEqual({ x: 13, y: 0, z: -12 });
    expect(predictor.getState().yaw).toBeCloseTo(Math.PI, 5);
  });

  it('interpolates smoothly between prevState and state, preserves continuity on reconcile, and reuses out Vec3', () => {
    const map = makeArenaMap();
    const predictor = new LocalPredictor();
    predictor.reset(makeSnapshot({ x: 0, y: 0, z: 0 }));

    // Step twice forward (-Z)
    const s1 = predictor.predictStep(makeInput(1, { forward: 1 }), map, 1.0);
    const s2 = predictor.predictStep(makeInput(2, { forward: 1 }), map, 1.0);
    expect(s2.z).toBeLessThan(s1.z);

    // Midpoint alpha=0.5 sits halfway between s1 and s2, and reuses caller-supplied `out`
    const out = { x: 99, y: 99, z: 99 };
    const mid = predictor.getInterpolatedPosition(0.5, out);
    expect(mid).toBe(out);
    expect(mid.z).toBeCloseTo((s1.z + s2.z) * 0.5, 6);
    expect(predictor.getInterpolatedPosition(0).z).toBeCloseTo(s1.z, 6);
    expect(predictor.getInterpolatedPosition(1).z).toBeCloseTo(s2.z, 6);

    // Server diverges slightly (dropped input 1) -> reconcile shifts prevState & sets renderError so alpha=0.5 stays continuous
    const midBeforeReconcile = predictor.getInterpolatedPosition(0.5);
    const res = predictor.reconcile(
      makeSnapshot({ x: 0, y: 0, z: s1.z + 0.08, lastProcessedInputSeq: 1 }),
      map,
    );
    expect(res.correctionDist).toBeGreaterThan(0.01);
    const midAfterReconcile = predictor.getInterpolatedPosition(0.5);
    expect(midAfterReconcile.z).toBeCloseTo(midBeforeReconcile.z, 5);

    // Large teleport snaps both prevState and state so alpha=0 and alpha=1 agree immediately
    predictor.reconcile(makeSnapshot({ x: 10, y: 0, z: 10, lastProcessedInputSeq: 2 }), map);
    expect(predictor.getInterpolatedPosition(0)).toEqual({ x: 10, y: 0, z: 10 });
    expect(predictor.getInterpolatedPosition(0.5)).toEqual({ x: 10, y: 0, z: 10 });
  });
});

describe('MonotonicServerClock pong-only min-RTT sync', () => {
  it('selects the minimum-RTT sample from the sliding window and advances strictly monotonically', () => {
    const clock = new MonotonicServerClock();
    // Seed at local=1000 -> server=50000 (initial offset 49000)
    clock.seed(50000, 1000);
    expect(clock.sample(1000)).toBe(50000);

    // Feed 8 pong samples with jittery RTTs; true clean offset is 49010 (min RTT=4ms)
    clock.onPong(50030, 1000, 1060); // rtt=60, offset=49000
    clock.onPong(50068, 1050, 1054); // rtt=4,  offset=49016 (best)
    clock.onPong(50140, 1080, 1180); // rtt=100, noisy spike offset=49010
    expect(clock.getTargetOffsetMs()).toBeCloseTo(49016, 5);

    // Slew forward smoothly toward higher target offset at <= 1.05x rate
    let prev = clock.sample(1000)!;
    for (let t = 1020; t <= 1200; t += 20) {
      const cur = clock.sample(t)!;
      expect(cur).toBeGreaterThanOrEqual(prev);
      expect(cur - prev).toBeLessThanOrEqual(20 * 1.05 + 1e-6);
      prev = cur;
    }

    // Sudden negative offset jump (8 new low-RTT samples shifted ~-117ms):
    // serverTime = 48900 + sendT at midpoint (sendT + 1) => exact offset = 48899
    // clock MUST NOT step backward — it slows down to 0.95x while remaining strictly monotonic!
    for (let i = 0; i < 8; i++) {
      const sendT = 1200 + i * 10;
      clock.onPong(50000 + sendT - 1100, sendT, sendT + 2);
    }
    expect(clock.getTargetOffsetMs()).toBeCloseTo(48899, 5);

    for (let t = 1220; t <= 1500; t += 20) {
      const cur = clock.sample(t)!;
      expect(cur).toBeGreaterThanOrEqual(prev);
      expect(cur - prev).toBeGreaterThanOrEqual(20 * 0.95 - 1e-6);
      prev = cur;
    }

    // Multiple samples at identical localNowMs return identical timestamp without drift
    expect(clock.sample(1500)).toBe(prev);
  });
});

describe('SnapshotInterpolator for remote players and grenades', () => {
  it('interpolates remote player position, pitch, and shortest-path yaw across PI/-PI', () => {
    const interp = new SnapshotInterpolator(100);

    const localSnap = makeSnapshot({ id: 'local', x: 0, z: 0 });
    const remoteT0 = makeSnapshot({
      id: 'remote',
      x: 2,
      y: 0,
      z: 4,
      vx: 4,
      vz: -2,
      yaw: Math.PI - 0.2,
      pitch: -0.2,
      crouched: false,
    });
    const remoteT1 = makeSnapshot({
      id: 'remote',
      x: 6,
      y: 1,
      z: 2,
      vx: 4,
      vz: -2,
      yaw: -Math.PI + 0.2,
      pitch: 0.4,
      crouched: true,
    });

    interp.pushSnapshot(1000, [localSnap, remoteT0], []);
    interp.pushSnapshot(1100, [localSnap, remoteT1], []);

    // Sample at renderTime = 1050ms (alpha = 0.5, equivalent to nowServerTime=1150 with 100ms delay)
    const sampled = interp.samplePlayers(1150, 'local');
    expect(sampled).toHaveLength(1);

    const p = sampled[0];
    expect(p.id).toBe('remote');
    expect(p.x).toBeCloseTo(4, 5);
    expect(p.y).toBeCloseTo(0.5, 5);
    expect(p.z).toBeCloseTo(3, 5);
    // Shortest arc between +PI-0.2 and -PI+0.2 passes through PI (NOT 0!)
    expect(Math.abs(p.yaw)).toBeCloseTo(Math.PI, 5);
    expect(p.pitch).toBeCloseTo(0.1, 5);
    expect(p.crouched).toBe(true);
    expect(p.speed).toBeGreaterThan(4);

    // Sample at alpha = 0.25 (renderTime = 1025ms)
    const q1 = interp.samplePlayersAt(1025, 'local')[0];
    expect(q1.x).toBeCloseTo(3, 5);
    expect(q1.yaw).toBeCloseTo(Math.PI - 0.1, 5);
    expect(q1.crouched).toBe(false);
  });

  it('snaps instead of sliding across map when remote player teleports or respawns', () => {
    const interp = new SnapshotInterpolator(100);

    const deadSnap = makeSnapshot({ id: 'enemy', x: -10, z: -10, alive: false, hp: 0 });
    const respawnSnap = makeSnapshot({ id: 'enemy', x: 14, z: 14, alive: true, hp: 100 });

    interp.pushSnapshot(2000, [deadSnap], []);
    interp.pushSnapshot(2050, [respawnSnap], []);

    const sampled = interp.samplePlayersAt(2025);
    expect(sampled).toHaveLength(1);
    expect(sampled[0].x).toBe(14);
    expect(sampled[0].z).toBe(14);
    expect(sampled[0].alive).toBe(true);
  });

  it('caps extrapolation safely when render time passes latest snapshot', () => {
    const interp = new SnapshotInterpolator(80);
    interp.pushSnapshot(
      1000,
      [makeSnapshot({ id: 'runner', x: 0, z: 0, vx: 5, vz: 0, alive: true })],
      [],
    );

    // 500ms past latest snapshot should extrapolate by at most MAX_EXTRAPOLATION_MS (100ms -> 0.5m)
    const sampled = interp.samplePlayersAt(1500);
    expect(sampled[0].x).toBeCloseTo(5 * (MAX_EXTRAPOLATION_MS / 1000), 4);
  });

  it('smoothly interpolates flying grenade positions and fuse timers', () => {
    const interp = new SnapshotInterpolator(90);

    const g0: GrenadeSnapshot = {
      id: 'g1',
      ownerId: 'p1',
      team: 'ct',
      kind: 'he',
      x: 0,
      y: 2,
      z: 0,
      vx: 0,
      vy: 4,
      vz: -10,
      fuseRemainingSec: 1.8,
    };
    const g1: GrenadeSnapshot = {
      ...g0,
      x: 0,
      y: 2.3,
      z: -1,
      fuseRemainingSec: 1.7,
    };

    interp.pushSnapshot(3000, [], [g0]);
    interp.pushSnapshot(3100, [], [g1]);

    const mid = interp.sampleGrenadesAt(3050);
    expect(mid).toHaveLength(1);
    expect(mid[0].x).toBeCloseTo(0, 5);
    expect(mid[0].y).toBeCloseTo(2.15, 5);
    expect(mid[0].z).toBeCloseTo(-0.5, 5);
    expect(mid[0].fuseRemainingSec).toBeCloseTo(1.75, 5);
  });
});

describe('ControlsManager AWP scope snapshot race protection', () => {
  it('keeps local scope active across stale pre-ack snapshots and unscopes once server acks unscope', () => {
    const noopTarget = {
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as HTMLElement;

    const prevDocument = (globalThis as { document?: unknown }).document;
    const prevWindow = (globalThis as { window?: unknown }).window;

    (globalThis as { document?: unknown }).document = {
      addEventListener: () => {},
      removeEventListener: () => {},
      pointerLockElement: null,
      activeElement: null,
    };
    (globalThis as { window?: unknown }).window = {
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    try {
      const controls = new ControlsManager(noopTarget);
      controls.setGameplayActive(true);

      // Server confirms AWP in slot 1 (canScope = true) at seq 10
      for (let i = 0; i < 10; i++) {
        controls.sampleInput(1 / 60);
      }
      controls.syncWeaponState(1, true, false, false, 10);
      expect(controls.isScoped()).toBe(false);

      // Player right-clicks to scope -> queued for seq 11
      controls.setScoped(true);
      expect(controls.isScoped()).toBe(true);

      // In-flight stale snapshot (lastProcessedInputSeq = 10, scoped = false) arrives BEFORE seq 11 is processed
      controls.syncWeaponState(1, true, false, false, 10);
      expect(controls.isScoped()).toBe(true);

      // Next tick samples seq 11 carrying scope: true
      const pkt11 = controls.sampleInput(1 / 60);
      expect(pkt11.seq).toBe(11);
      expect(pkt11.scope).toBe(true);

      // Another stale snapshot with seq 10 still must not cancel local scope
      controls.syncWeaponState(1, true, false, false, 10);
      expect(controls.isScoped()).toBe(true);

      // Server acknowledges seq 11 with scoped: true
      controls.syncWeaponState(1, true, false, true, 11);
      expect(controls.isScoped()).toBe(true);

      // Server later unscopes player (e.g. after bolt-action shot at seq 12)
      controls.syncWeaponState(1, true, false, false, 12);
      expect(controls.isScoped()).toBe(false);

      // Reloading immediately unscopes regardless of seq
      controls.setScoped(true);
      expect(controls.isScoped()).toBe(true);
      controls.syncWeaponState(1, true, true, true, 11);
      expect(controls.isScoped()).toBe(false);

      controls.dispose();
    } finally {
      (globalThis as { document?: unknown }).document = prevDocument;
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });
});

describe('ControlsManager mobile touch mode', () => {
  function withMockDom(run: (target: HTMLElement) => void): void {
    const noopTarget = {
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as HTMLElement;

    const prevDocument = (globalThis as { document?: unknown }).document;
    const prevWindow = (globalThis as { window?: unknown }).window;

    (globalThis as { document?: unknown }).document = {
      addEventListener: () => {},
      removeEventListener: () => {},
      pointerLockElement: null,
      activeElement: null,
    };
    (globalThis as { window?: unknown }).window = {
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    try {
      run(noopTarget);
    } finally {
      (globalThis as { document?: unknown }).document = prevDocument;
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }

  it('samples continuous analog joystick, jump, fire, reload, crouch, and slot switch without Pointer Lock', () => {
    withMockDom((target) => {
      const controls = new ControlsManager(target);
      controls.setGameplayActive(true);
      controls.setTouchMode(true);
      expect(controls.isTouchMode()).toBe(true);
      expect(controls.isPointerLocked()).toBe(false);

      // Inner-ring slow walk analog vector
      controls.setTouchMove(0.32, -0.18, true);
      const p1 = controls.sampleInput(1 / 60);
      expect(p1.forward).toBeCloseTo(0.32, 5);
      expect(p1.right).toBeCloseTo(-0.18, 5);
      expect(p1.walk).toBe(true);
      expect(p1.crouch).toBe(false);

      // Full-speed diagonal run + quick tap fire & jump + crouch toggle
      controls.setTouchMove(0.85, 0.52, false);
      controls.setTouchFire(true);
      controls.setTouchFire(false); // sub-frame tap must still register on next sample
      controls.setTouchJump(true);
      controls.setTouchJump(false);
      expect(controls.toggleTouchCrouch()).toBe(true);
      expect(controls.isTouchCrouched()).toBe(true);

      const p2 = controls.sampleInput(1 / 60);
      expect(p2.forward).toBeCloseTo(0.85, 5);
      expect(p2.right).toBeCloseTo(0.52, 5);
      expect(p2.walk).toBe(false);
      expect(p2.fire).toBe(true);
      expect(p2.jump).toBe(true);
      expect(p2.crouch).toBe(true);

      // Subsequent tick has consumed one-shot fire/jump taps while crouch remains toggled
      const p3 = controls.sampleInput(1 / 60);
      expect(p3.fire).toBe(false);
      expect(p3.jump).toBe(false);
      expect(p3.crouch).toBe(true);

      // Reload & slot switch triggers
      controls.triggerTouchReload();
      controls.triggerTouchSlot(2);
      const p4 = controls.sampleInput(1 / 60);
      expect(p4.reload).toBe(true);
      expect(p4.switchSlot).toBe(2);

      // Reset clears joystick, fire, jump, and crouch
      controls.setTouchFire(true);
      controls.resetTouchInputs();
      expect(controls.isTouchCrouched()).toBe(false);
      const p5 = controls.sampleInput(1 / 60);
      expect(p5.forward).toBe(0);
      expect(p5.right).toBe(0);
      expect(p5.fire).toBe(false);
      expect(p5.crouch).toBe(false);

      controls.dispose();
    });
  });

  it('applies addTouchLook yaw/pitch convention, sensitivity, and AWP scope scaling, and respects overlay guard', () => {
    withMockDom((target) => {
      const controls = new ControlsManager(target);
      controls.setGameplayActive(true);
      controls.setTouchMode(true);
      controls.setSensitivity(1.5);
      controls.setLookAngles(0, 0);

      // Drag right (+100px) -> yaw decreases (turn right); drag up (-50px) -> pitch increases (look up)
      controls.addTouchLook(100, -50);
      expect(controls.getYaw()).toBeCloseTo(-100 * 1.5 * TOUCH_RAD_PER_PIXEL, 5);
      expect(controls.getPitch()).toBeCloseTo(50 * 1.5 * TOUCH_RAD_PER_PIXEL, 5);

      // Enable AWP scope and verify scope sensitivity scaling
      controls.syncWeaponState(1, true, false, false, 0);
      expect(controls.toggleTouchScope()).toBe(true);
      controls.setLookAngles(0, 0);
      controls.addTouchLook(100, 0);
      expect(controls.getYaw()).toBeCloseTo(
        -100 * 1.5 * TOUCH_RAD_PER_PIXEL * SCOPE_SENSITIVITY_MULT,
        5,
      );

      // Opening an overlay blocks touch look and resets continuous touch inputs
      controls.setTouchMove(1, 0, false);
      controls.setTouchCrouch(true);
      controls.setUiOverlayOpen(true);
      expect(controls.isTouchCrouched()).toBe(false);
      const yawBefore = controls.getYaw();
      controls.addTouchLook(120, 40);
      expect(controls.getYaw()).toBeCloseTo(yawBefore, 6);
      const blockedPkt = controls.sampleInput(1 / 60);
      expect(blockedPkt.forward).toBe(0);
      expect(blockedPkt.crouch).toBe(false);

      controls.dispose();
    });
  });

  it('supports v2 use, inspect pulse, slots 6/7, applyRecoilKick, radio shortcuts, and spectate stepping', () => {
    const windowListeners: Record<string, Array<(e: unknown) => void>> = {};
    const noopTarget = {
      addEventListener: () => {},
      removeEventListener: () => {},
      contains: () => true,
    } as unknown as HTMLElement;

    const prevDocument = (globalThis as { document?: unknown }).document;
    const prevWindow = (globalThis as { window?: unknown }).window;

    (globalThis as { document?: unknown }).document = {
      addEventListener: () => {},
      removeEventListener: () => {},
      pointerLockElement: noopTarget,
      activeElement: null,
    };
    (globalThis as { window?: unknown }).window = {
      addEventListener: (ev: string, fn: (e: unknown) => void) => {
        (windowListeners[ev] ??= []).push(fn);
      },
      removeEventListener: () => {},
    };

    try {
      let radioToggled = 0;
      const radioShortcuts: number[] = [];
      const spectateSteps: Array<'next' | 'prev'> = [];
      let inspectCount = 0;

      const controls = new ControlsManager(noopTarget, {
        onRadioToggle: () => {
          radioToggled++;
        },
        onRadioShortcut: (idx) => {
          radioShortcuts.push(idx);
        },
        onSpectateStep: (dir) => {
          spectateSteps.push(dir);
        },
        onInspectTriggered: () => {
          inspectCount++;
        },
      });
      controls.setGameplayActive(true);
      controls.setTouchMode(true);

      // Touch use + inspect pulse + slots 6 and 7
      controls.setTouchUse(true);
      controls.triggerTouchInspect();
      controls.triggerTouchSlot(6);
      expect(inspectCount).toBe(1);

      const p1 = controls.sampleInput(1 / 60);
      expect(p1.use).toBe(true);
      expect(p1.inspect).toBe(true);
      expect(p1.switchSlot).toBe(6);

      // Next tick clears single-frame inspect pulse and switches to slot 7 (C4)
      controls.triggerTouchSlot(7);
      const p2 = controls.sampleInput(1 / 60);
      expect(p2.inspect).toBe(false);
      expect(p2.switchSlot).toBe(7);

      // Deterministic spray recoil kick
      controls.setLookAngles(0, 0);
      controls.applyRecoilKick(0.02, -0.01);
      expect(controls.getPitch()).toBeCloseTo(0.02, 6);
      expect(controls.getYaw()).toBeCloseTo(-0.01, 6);

      // Radio toggle (Z) and Digit1..Digit7 interception when radio menu is open
      const dispatchKeyDown = (code: string) => {
        for (const fn of windowListeners.keydown ?? []) {
          fn({ code, repeat: false, preventDefault: () => {} });
        }
      };
      dispatchKeyDown('KeyZ');
      expect(radioToggled).toBe(1);

      controls.setRadioMenuOpen(true);
      dispatchKeyDown('Digit3');
      expect(radioShortcuts).toEqual([2]);
      const pAfterRadio = controls.sampleInput(1 / 60);
      expect(pAfterRadio.switchSlot).toBe(0); // Must NOT switch weapon while radio menu is open

      controls.setRadioMenuOpen(false);
      controls.setSpectating(true);
      dispatchKeyDown('Space');
      expect(spectateSteps).toEqual(['next']);

      controls.setTouchUse(false);
      controls.resetTouchInputs();
      const pEnd = controls.sampleInput(1 / 60);
      expect(pEnd.use).toBe(false);

      controls.dispose();
    } finally {
      (globalThis as { document?: unknown }).document = prevDocument;
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it('keeps pointer lock and inputs when KeyB callback returns false, cycles wheel across setAvailableSlots (including C4 slot 7), and disables KeyZ while spectating', () => {
    const docListeners: Record<string, Array<(e: unknown) => void>> = {};
    const windowListeners: Record<string, Array<(e: unknown) => void>> = {};
    const targetListeners: Record<string, Array<(e: unknown) => void>> = {};
    let exitPointerLockCalls = 0;

    const targetEl = {
      addEventListener: (ev: string, fn: (e: unknown) => void) => {
        (targetListeners[ev] ??= []).push(fn);
      },
      removeEventListener: () => {},
      contains: () => true,
    } as unknown as HTMLElement;

    const prevDocument = (globalThis as { document?: unknown }).document;
    const prevWindow = (globalThis as { window?: unknown }).window;

    const mockDoc = {
      addEventListener: (ev: string, fn: (e: unknown) => void) => {
        (docListeners[ev] ??= []).push(fn);
      },
      removeEventListener: () => {},
      pointerLockElement: targetEl as unknown,
      activeElement: null,
      exitPointerLock: () => {
        exitPointerLockCalls += 1;
      },
    };

    (globalThis as { document?: unknown }).document = mockDoc;
    (globalThis as { window?: unknown }).window = {
      addEventListener: (ev: string, fn: (e: unknown) => void) => {
        (windowListeners[ev] ??= []).push(fn);
      },
      removeEventListener: () => {},
    };

    try {
      let allowOpenLoadout = false;
      let radioToggleCount = 0;
      const selectedSlots: number[] = [];

      const controls = new ControlsManager(targetEl, {
        onToggleLoadout: () => allowOpenLoadout,
        onRadioToggle: () => {
          radioToggleCount += 1;
        },
        onSlotSelected: (slot) => {
          selectedSlots.push(slot);
        },
      });
      controls.setGameplayActive(true);

      // Simulate active pointer lock
      for (const fn of docListeners.pointerlockchange ?? []) {
        fn({});
      }
      expect(controls.isPointerLocked()).toBe(true);

      const dispatchKeyDown = (code: string) => {
        for (const fn of windowListeners.keydown ?? []) {
          fn({ code, repeat: false, preventDefault: () => {} });
        }
      };
      const dispatchWheel = (deltaY: number) => {
        for (const fn of targetListeners.wheel ?? []) {
          fn({ deltaY });
        }
      };

      // Hold W and press B when onToggleLoadout returns false (e.g. defuse buy phase ended):
      // MUST NOT release held movement keys or call exitPointerLock()
      dispatchKeyDown('KeyW');
      dispatchKeyDown('KeyB');
      expect(exitPointerLockCalls).toBe(0);
      const whileMoving = controls.sampleInput(1 / 60);
      expect(whileMoving.forward).toBe(1);

      // When onToggleLoadout returns true (menu genuinely opened), inputs release and pointer unlocks
      allowOpenLoadout = true;
      dispatchKeyDown('KeyB');
      expect(exitPointerLockCalls).toBe(1);
      const afterMenuOpen = controls.sampleInput(1 / 60);
      expect(afterMenuOpen.forward).toBe(0);

      // Wheel cycling respects setAvailableSlots: includes slot 7 (C4) and skips empty slots (1, 4, 5)
      controls.setAvailableSlots([2, 3, 6, 7]);
      controls.syncWeaponState(2, false, false, false, 100);
      dispatchWheel(100); // 2 -> 3
      expect(controls.sampleInput(1 / 60).switchSlot).toBe(3);
      dispatchWheel(100); // 3 -> 6 (skips empty 4 & 5)
      expect(controls.sampleInput(1 / 60).switchSlot).toBe(6);
      dispatchWheel(100); // 6 -> 7 (reaches C4!)
      expect(controls.sampleInput(1 / 60).switchSlot).toBe(7);
      dispatchWheel(100); // 7 -> 2 (wraps cleanly, skips empty 1)
      expect(controls.sampleInput(1 / 60).switchSlot).toBe(2);
      dispatchWheel(-100); // 2 -> 7 (reverse wrap back to C4)
      expect(controls.sampleInput(1 / 60).switchSlot).toBe(7);
      expect(selectedSlots).toEqual([3, 6, 7, 2, 7]);

      // Knife-only single-slot preset does not emit redundant slot switches on wheel
      controls.setAvailableSlots([3]);
      controls.syncWeaponState(3, false, false, false, 200);
      dispatchWheel(100);
      expect(controls.sampleInput(1 / 60).switchSlot).toBe(0);

      // KeyZ radio toggle works while alive, but is blocked while spectating
      controls.setSpectating(false);
      dispatchKeyDown('KeyZ');
      expect(radioToggleCount).toBe(1);

      controls.setSpectating(true);
      dispatchKeyDown('KeyZ');
      expect(radioToggleCount).toBe(1);

      // High-DPI mouse flick: 600px passes unclipped, while extreme 2500px spike clamps to MAX_MOUSE_DELTA_PX (1200)
      controls.setSpectating(false);
      controls.setSensitivity(1.0);
      controls.setLookAngles(0, 0);
      for (const fn of docListeners.mousemove ?? []) {
        fn({ movementX: 600, movementY: 0 });
      }
      expect(controls.getYaw()).toBeCloseTo(-600 * BASE_RAD_PER_PIXEL, 5);

      controls.setLookAngles(0, 0);
      for (const fn of docListeners.mousemove ?? []) {
        fn({ movementX: 2500, movementY: 0 });
      }
      expect(MAX_MOUSE_DELTA_PX).toBe(1200);
      expect(controls.getYaw()).toBeCloseTo(-1200 * BASE_RAD_PER_PIXEL, 5);

      controls.dispose();
    } finally {
      (globalThis as { document?: unknown }).document = prevDocument;
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });
});

describe('GyroAimController orientation mapping and filtering', () => {
  it('maps landscape 90 and -90/270 rotations consistently without seam jumps', () => {
    const gyro = new GyroAimController(() => {}, { sensitivity: 1.0, deadzoneDeg: 0.1 });

    // Landscape-primary (angle = 90): anchor at alpha=0, beta=0, gamma=-70
    expect(gyro.processOrientation(0, 0, -70, 90)).toBeNull();
    // Tilt phone camera UP by 10 deg (gamma -70 -> -80): dy must be < 0 (pitch up)
    const up90 = gyro.processOrientation(0, 0, -80, 90);
    expect(up90).not.toBeNull();
    expect(Math.abs(up90!.dx)).toBeLessThan(1e-3);
    expect(up90!.dy).toBeLessThan(-10);

    // Turn phone RIGHT across 0/360 seam (alpha 3 -> 355 = -8 deg): dx must be > 0 (turn right), no 352 deg jump
    gyro.resetAnchor();
    expect(gyro.processOrientation(3, 0, -80, 90)).toBeNull();
    const rightWrap = gyro.processOrientation(355, 0, -80, 90);
    expect(rightWrap).not.toBeNull();
    expect(rightWrap!.dx).toBeGreaterThan(10);
    expect(rightWrap!.dx).toBeLessThan(120);

    // Landscape-secondary (angle = -90 / 270): tilt camera UP (gamma +70 -> +80) ALSO yields dy < 0!
    gyro.resetAnchor();
    expect(gyro.processOrientation(0, 0, 70, -90)).toBeNull();
    const up270 = gyro.processOrientation(0, 0, 80, 270);
    expect(up270).not.toBeNull();
    expect(up270!.dy).toBeCloseTo(up90!.dy, 3);

    // W3C Euler gimbal flip across gamma = +/-90 deg: (0, 0, -85) -> (180, 180, +85) is a smooth +10 deg up tilt!
    gyro.resetAnchor();
    expect(gyro.processOrientation(0, 0, -85, 90)).toBeNull();
    const acrossPole = gyro.processOrientation(180, 180, 85, 90);
    expect(acrossPole).not.toBeNull();
    expect(Math.abs(acrossPole!.dx)).toBeLessThan(1e-3);
    expect(acrossPole!.dy).toBeCloseTo(up90!.dy, 3);
  });

  it('filters micro-jitter deadzone, scales with sensitivity, and re-anchors on orientation change', () => {
    const gyro = new GyroAimController(() => {}, { sensitivity: 1.0, deadzoneDeg: 0.5 });

    gyro.processOrientation(10, 0, -80, 90);
    // Tiny 0.1 deg jitter is below deadzone -> null
    expect(gyro.processOrientation(10.1, 0, -80.05, 90)).toBeNull();

    // Screen orientation change (90 -> 270) re-anchors without a phantom jump
    expect(gyro.processOrientation(10, 0, 80, 270)).toBeNull();

    // Higher sensitivity scales delta linearly
    gyro.resetAnchor();
    gyro.setSensitivity(2.0);
    gyro.processOrientation(20, 0, -80, 90);
    const d2 = gyro.processOrientation(15, 0, -80, 90);
    expect(d2).not.toBeNull();

    gyro.resetAnchor();
    gyro.setSensitivity(1.0);
    gyro.processOrientation(20, 0, -80, 90);
    const d1 = gyro.processOrientation(15, 0, -80, 90);
    expect(d1).not.toBeNull();
    expect(d2!.dx).toBeCloseTo(d1!.dx * 2, 4);
  });
});
