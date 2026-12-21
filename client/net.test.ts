import { describe, expect, it } from 'vitest';
import {
  stepPlayerPhysics,
  type GrenadeSnapshot,
  type InputPacket,
  type MapDef,
  type PlayerPhysicsState,
  type PlayerSnapshot,
} from '../shared/index';
import { ControlsManager } from './controls';
import {
  LocalPredictor,
  MAX_EXTRAPOLATION_MS,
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
    alive: true,
    respawnTimerSec: 0,
    activeSlot: 1,
    weaponId: 'ak47',
    ammoInMag: 30,
    ammoReserve: 90,
    reloading: false,
    reloadRemainingSec: 0,
    scoped: false,
    hasHe: true,
    hasFlash: true,
    flashBlindSec: 0,
    kills: 0,
    deaths: 0,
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
