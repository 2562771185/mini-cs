import { describe, it, expect, afterEach } from 'vitest';
import { GameRoom } from './gameRoom';
import type { ClientConnection } from './gameRoom';
import type { ServerMessage } from '../shared/protocol';
import { getEffectiveWeapon, resetWeaponDebugOverrides } from '../shared/config';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(predicate: () => boolean, timeoutMs = 4000, label = 'condition'): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await sleep(15);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

interface TestClient {
  client: ClientConnection;
  sent: ServerMessage[];
  seq: number;
}

function makeClient(room: GameRoom, id: string, team: 'ct' | 't'): TestClient {
  const sent: ServerMessage[] = [];
  const client: ClientConnection = {
    id,
    name: id,
    pingMs: 0,
    roomId: null,
    send: (msg) => sent.push(msg),
  };
  const ok = room.addPlayer(client, team);
  expect(ok).toBe(true);
  return { client, sent, seq: 0 };
}

function sendInput(
  tc: TestClient,
  room: GameRoom,
  opts: Partial<{ interact: boolean; fire: boolean; yaw: number; pitch: number; switchSlot: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 }> = {},
): void {
  tc.seq += 1;
  room.handleInput(tc.client.id, {
    seq: tc.seq,
    dt: 1 / 60,
    forward: 0,
    right: 0,
    yaw: opts.yaw ?? 0,
    pitch: opts.pitch ?? 0,
    jump: false,
    crouch: false,
    walk: false,
    fire: opts.fire ?? false,
    scope: false,
    reload: false,
    switchSlot: opts.switchSlot ?? 0,
    interact: opts.interact ?? false,
  });
}

async function driveInput(tc: TestClient, room: GameRoom, opts: Partial<{ interact: boolean; fire: boolean; yaw: number; pitch: number }>, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    sendInput(tc, room, opts);
    await sleep(16);
  }
}

const SHORT_ROUNDS = {
  warmupSec: 10,
  buyTimeSec: 120,
  roundTimeSec: 30,
  bombTimerSec: 0.8,
  roundEndSec: 0.15,
  roundsToWin: 2,
  roundStartProtectionSec: 0,
  plantTimeSec: 0.08,
  defuseTimeSec: 0.12,
  defuseKitTimeSec: 0.06,
  defuseRangeM: 2.4,
  bombPickupRangeM: 1.3,
  bombDamageRadiusM: 8,
  bombDamage: 500,
};

function makeBombRoom(roundOverrides: Partial<typeof SHORT_ROUNDS> = {}): GameRoom {
  return new GameRoom({
    id: 'bomb-test',
    name: 'Bomb Test',
    mapId: 'dust2_bomb',
    mode: 'bomb',
    maxPlayers: 10,
    scoreLimit: 8,
    timeLimitSec: 600,
    roundConfig: { ...SHORT_ROUNDS, ...roundOverrides },
  });
}

function lastSnapshot(sent: ServerMessage[]): Extract<ServerMessage, { type: 'snapshot' }> | null {
  for (let i = sent.length - 1; i >= 0; i--) {
    const m = sent[i];
    if (m.type === 'snapshot') return m;
  }
  return null;
}

const roomsToDestroy: GameRoom[] = [];
afterEach(() => {
  resetWeaponDebugOverrides();
  while (roomsToDestroy.length > 0) {
    roomsToDestroy.pop()?.destroy();
  }
});

describe('Bomb Defusal mode (server)', () => {
  it('round flow: warmup → buy → live, buy economy, plant, defuse, economy rewards, next round explosion', async () => {
    const room = makeBombRoom({ warmupSec: 0.03, buyTimeSec: 0.12, roundTimeSec: 30 });
    roomsToDestroy.push(room);

    const ct = makeClient(room, 'ct1', 'ct');
    const t1 = makeClient(room, 't1', 't');
    const t2 = makeClient(room, 't2', 't');

    // Start state
    const startState = room.getMatchState();
    expect(startState.mode).toBe('bomb');
    expect(startState.bomb?.roundNumber).toBe(1);
    expect(['warmup', 'buy']).toContain(startState.bomb?.roundPhase);

    const ctStart = room.getPlayerSnapshot('ct1')!;
    expect(ctStart.money).toBe(800);
    expect(ctStart.armor).toBe(0);
    expect(ctStart.hasPrimary).toBe(false);
    expect(ctStart.weaponId).toBe('usp');
    expect(room.getPlayerSnapshot('t1')!.weaponId).toBe('glock18');

    // Economy / buy rules during buy phase
    room.handleBuy('ct1', 'armor');
    expect(room.getPlayerSnapshot('ct1')!.armor).toBe(100);
    expect(room.getPlayerSnapshot('ct1')!.money).toBe(150);

    room.handleBuy('ct1', 'm4a1'); // not enough money
    expect(ct.sent.some((m) => m.type === 'error' && m.code === 'NOT_ENOUGH_MONEY')).toBe(true);
    expect(room.getPlayerSnapshot('ct1')!.hasPrimary).toBe(false);
    room.handleBuy('ct1', 'ak47'); // wrong team for CT
    expect(ct.sent.some((m) => m.type === 'error' && m.code === 'WRONG_TEAM')).toBe(true);

    room.handleBuy('t1', 'defuse'); // wrong team
    expect(t1.sent.some((m) => m.type === 'error' && m.code === 'WRONG_TEAM')).toBe(true);

    // T buys armor too (for the shooting/armor assertion later use t2)
    room.handleBuy('t2', 'armor');
    expect(room.getPlayerSnapshot('t2')!.money).toBe(150);

    // Wait for live round
    await waitFor(() => room.getMatchState().bomb?.roundPhase === 'live', 3000, 'live phase');
    const liveInfo = room.getMatchState().bomb!;
    expect(liveInfo.bombState).toBe('carried');
    const carrierId = ['t1', 't2'].find((id) => room.getPlayerSnapshot(id)!.hasBomb)!;
    expect(carrierId).toBeDefined();
    const carrier = carrierId === 't1' ? t1 : t2;

    // Buying is closed once live
    room.handleBuy('ct1', 'usp');
    expect(ct.sent.filter((m) => m.type === 'error' && m.code === 'BUY_CLOSED').length).toBeGreaterThan(0);

    // Plant on A site
    room.setPlayerPose(carrierId, 31, 0, -7, 0, 0);
    await driveInput(carrier, room, { interact: true }, 200);
    await waitFor(() => room.getMatchState().bomb?.bombState === 'planted', 2000, 'bomb planted');
    const planted = room.getMatchState().bomb!;
    expect(planted.bombSite).toBe('A');
    expect(planted.roundPhase).toBe('planted');
    expect(carrier.sent.some((m) => m.type === 'game_event' && m.event.kind === 'bomb_planted')).toBe(true);

    // Defuse within 2.4m
    room.setPlayerPose('ct1', 31, 0, -5.8, 0, 0);
    await driveInput(ct, room, { interact: true }, 240);
    await waitFor(() => room.getMatchState().scores.ct === 1, 2000, 'ct round win');
    await waitFor(() => room.getMatchState().bomb?.roundPhase === 'round_end', 1000, 'round_end phase');

    const roundEndEvent = ct.sent.find(
      (m) => m.type === 'game_event' && m.event.kind === 'round_end',
    );
    expect(roundEndEvent && roundEndEvent.type === 'game_event' && roundEndEvent.event.kind === 'round_end'
      ? roundEndEvent.event.reason
      : null).toBe('bomb_defused');
    expect(ct.sent.some((m) => m.type === 'game_event' && m.event.kind === 'bomb_defused')).toBe(true);

    // Economy rewards
    // CT won (+3250) + defused (+300): 150 + 3250 + 300
    expect(room.getPlayerSnapshot('ct1')!.money).toBe(3700);
    // T lost first round (+1400 loss) + planted bomb but lost (+800): 800 + 1400 + 800
    expect(room.getPlayerSnapshot('t1')!.money).toBe(3000);

    // Round 2 starts automatically after roundEndSec
    await waitFor(() => room.getMatchState().bomb?.roundNumber === 2, 2000, 'round 2');
    // Dead players lose weapons: none died, but bomb carrier reset
    await waitFor(() => room.getMatchState().bomb?.roundPhase === 'live', 3000, 'round 2 live');

    const carrier2Id = ['t1', 't2'].find((id) => room.getPlayerSnapshot(id)!.hasBomb)!;
    const carrier2 = carrier2Id === 't1' ? t1 : t2;
    room.setPlayerPose(carrier2Id, -31, 0, -7, 0, 0);
    await driveInput(carrier2, room, { interact: true }, 200);
    await waitFor(() => room.getMatchState().bomb?.bombState === 'planted', 2000, 'round 2 planted');
    await waitFor(() => room.getMatchState().scores.t === 1, 3000, 'bomb exploded T win');
    expect(ct.sent.some((m) => m.type === 'game_event' && m.event.kind === 'bomb_exploded')).toBe(true);
    expect(room.getMatchState().bomb?.roundEndReason).toBe('bomb_exploded');

    // T won (+3250) + plant bonus on win (+300): 3000 + 3250 + 300
    expect(room.getPlayerSnapshot('t1')!.money).toBe(6550);
    // CT lost (+1400 first loss): 3700 + 1400
    expect(room.getPlayerSnapshot('ct1')!.money).toBe(5100);
  });

  it('applies part damage, armor absorption and recoil on server shots', async () => {
    const room = makeBombRoom({ warmupSec: 0.02, buyTimeSec: 0.1 });
    roomsToDestroy.push(room);

    const ct = makeClient(room, 'ct1', 'ct');
    const t = makeClient(room, 't1', 't');
    room.handleBuy('t1', 'armor');
    await waitFor(() => room.getMatchState().bomb?.roundPhase === 'live', 3000, 'live');

    // Clear positions & place shooter/victim on A site with a clear 5m lane
    room.setPlayerPose('ct1', 31, 0, -16, Math.PI, 0, { clearSpawnProtection: true });
    room.setPlayerPose('t1', 31, 0, -11, 0, 0, { clearSpawnProtection: true });
    // Aim slightly down at the chest (eye 1.58 -> chest 1.3 at 5m)
    const pitch = Math.atan2(1.3 - 1.58, 5);
    sendInput(ct, room, { fire: true, yaw: Math.PI, pitch });
    await sleep(80);
    // Server applied recoil kick to the shooter's aim (before next input overwrites aim)
    const afterShot = room.getPlayerSnapshot('ct1')!;
    expect(afterShot.pitch).toBeGreaterThan(pitch + 0.005);
    sendInput(ct, room, { fire: false, yaw: Math.PI, pitch });
    await sleep(60);

    const hits = ct.sent.filter((m) => m.type === 'game_event' && m.event.kind === 'hit');
    expect(hits.length).toBeGreaterThanOrEqual(1);
    const hitEvent = hits[0];
    if (hitEvent.type === 'game_event' && hitEvent.event.kind === 'hit') {
      expect(hitEvent.event.weaponId).toBe('usp');
      // usp chest 28, armor absorbs 50% => 14 hp damage, armor 100 -> 86
      expect(hitEvent.event.headshot).toBe(false);
      expect(hitEvent.event.damage).toBe(14);
      expect(hitEvent.event.remainingHp).toBe(86);
    }
    expect(room.getPlayerSnapshot('t1')!.armor).toBe(86);
    expect(room.getPlayerSnapshot('t1')!.hp).toBe(86);
    const shotEvent = ct.sent.find((m) => m.type === 'game_event' && m.event.kind === 'shot');
    expect(shotEvent && shotEvent.type === 'game_event' && shotEvent.event.kind === 'shot'
      ? shotEvent.event.recoilPitch
      : 0).toBeGreaterThan(0);
  });

  it('handles debug_set live weapon tuning and exposes it through getEffectiveWeapon', async () => {
    const room = makeBombRoom();
    roomsToDestroy.push(room);
    makeClient(room, 'ct1', 'ct');
    room.handleDebugSet('ct1', { weaponId: 'ak47', damage: 77, fireRateRpm: 333 });
    const ak = getEffectiveWeapon('ak47', 'bomb');
    expect(ak.damage).toBe(77);
    expect(ak.fireRateRpm).toBe(333);
    // Invalid values are clamped / ignored
    room.handleDebugSet('ct1', { weaponId: 'not_a_weapon', damage: 1 });
    expect(getEffectiveWeapon('ak47', 'bomb').damage).toBe(77);
  });

  it('supports the expanded armory: buying smoke + knife skin, throwing utility from slot 6', async () => {
    const room = makeBombRoom({ warmupSec: 0.02, buyTimeSec: 0.1 });
    roomsToDestroy.push(room);
    const ct = makeClient(room, 'ct1', 'ct');
    const t = makeClient(room, 't1', 't');

    room.handleBuy('t1', 'smoke');
    room.handleBuy('t1', 'classic_vanilla');
    const snap = room.getPlayerSnapshot('t1')!;
    expect(snap.money).toBe(100);
    expect(snap.hasSmoke).toBe(true);
    expect(snap.knifeSkin).toBe('classic_vanilla');
    expect(snap.secondaryWeaponId).toBe('glock18');
    expect(room.getPlayerSnapshot('ct1')!.secondaryWeaponId).toBe('usp');

    // Team-restricted items are rejected
    room.handleBuy('ct1', 'molotov');
    expect(ct.sent.some((m) => m.type === 'error' && m.code === 'WRONG_TEAM')).toBe(true);
    // Grenades are not granted for free at round start in bomb mode
    expect(room.getPlayerSnapshot('ct1')!.hasHe).toBe(false);

    await waitFor(() => room.getMatchState().bomb?.roundPhase === 'live', 3000, 'live');

    sendInput(t, room, { switchSlot: 6 });
    await waitFor(() => room.getPlayerSnapshot('t1')!.weaponId === 'smoke', 1500, 'smoke equipped');
    expect(room.getPlayerSnapshot('t1')!.activeSlot).toBe(6);

    sendInput(t, room, { fire: true });
    await waitFor(
      () => t.sent.some((m) => m.type === 'game_event' && m.event.kind === 'grenade_throw' && m.event.grenadeKind === 'smoke'),
      1500,
      'smoke thrown',
    );
    await waitFor(() => room.getPlayerSnapshot('t1')!.hasSmoke === false, 1000, 'smoke consumed');
    expect(room.getPlayerSnapshot('t1')!.weaponId).toBe('glock18');
  });
});
