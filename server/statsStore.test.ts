import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { StatsStore, computeHsRate, computeKd } from './statsStore';

describe('StatsStore', () => {
  const tempDirs: string[] = [];
  const openStores: StatsStore[] = [];

  function makeTempStatsPath(filename = 'stats.json'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-cs-stats-'));
    tempDirs.push(dir);
    return path.join(dir, 'nested', filename);
  }

  afterEach(async () => {
    for (const s of openStores.splice(0)) {
      await s.close();
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('accumulates kills, deaths, headshots, and aggregates case-insensitively in :memory: mode', () => {
    const store = new StatsStore(':memory:');
    openStores.push(store);

    store.recordKill('Alice', 'Bob', true);
    store.recordKill('  alice  ', 'Bob', false);
    store.recordKill('Bob', 'Alice', true);
    // Self-kill increments death only, never kills or headshots
    store.recordKill('Bob', 'Bob', true);

    const alice = store.getPlayerStats('ALICE');
    expect(alice).not.toBeNull();
    expect(alice?.name).toBe('Alice');
    expect(alice?.kills).toBe(2);
    expect(alice?.deaths).toBe(1);
    expect(alice?.headshots).toBe(1);
    expect(alice?.kd).toBe(2);
    expect(alice?.hsRate).toBe(0.5);
    expect(alice?.lastPlayedAt).toBeGreaterThan(0);

    const bob = store.getPlayerStats('bob');
    expect(bob).not.toBeNull();
    expect(bob?.kills).toBe(1);
    expect(bob?.deaths).toBe(3);
    expect(bob?.headshots).toBe(1);
    expect(bob?.kd).toBe(0.33);
    expect(bob?.hsRate).toBe(1);
  });

  it('accumulates match counts & wins and deduplicates duplicate participants in one match', () => {
    const store = new StatsStore(':memory:');
    openStores.push(store);

    store.recordMatchResult([
      { name: 'Alpha', won: true },
      { name: 'alpha', won: false }, // duplicate in same match should count once & keep win=true
      { name: 'Bravo', won: false },
    ]);
    store.recordMatchResult([
      { name: 'Alpha', won: false },
      { name: 'Bravo', won: true },
    ]);

    const alpha = store.getPlayerStats('Alpha')!;
    expect(alpha.matches).toBe(2);
    expect(alpha.wins).toBe(1);

    const bravo = store.getPlayerStats('Bravo')!;
    expect(bravo.matches).toBe(2);
    expect(bravo.wins).toBe(1);
  });

  it('sorts leaderboard by kills desc, then wins desc, then kd desc, and respects limit', () => {
    const store = new StatsStore(':memory:');
    openStores.push(store);

    // TopKiller: 5 kills, 0 deaths (kd 5), 0 wins
    for (let i = 0; i < 5; i++) store.recordKill('TopKiller', 'Fodder', i < 2);

    // TiedKillsHighWins: 3 kills, 3 deaths (kd 1), 2 wins
    for (let i = 0; i < 3; i++) {
      store.recordKill('TiedKillsHighWins', 'Fodder', false);
      store.recordKill('Fodder', 'TiedKillsHighWins', false);
    }
    store.recordMatchResult([{ name: 'TiedKillsHighWins', won: true }]);
    store.recordMatchResult([{ name: 'TiedKillsHighWins', won: true }]);

    // TiedKillsHighKd: 3 kills, 1 death (kd 3), 1 win
    for (let i = 0; i < 3; i++) store.recordKill('TiedKillsHighKd', 'Fodder', true);
    store.recordKill('Fodder', 'TiedKillsHighKd', false);
    store.recordMatchResult([{ name: 'TiedKillsHighKd', won: true }]);

    // TiedKillsLowKd: 3 kills, 2 deaths (kd 1.5), 1 win
    for (let i = 0; i < 3; i++) store.recordKill('TiedKillsLowKd', 'Fodder', false);
    store.recordKill('Fodder', 'TiedKillsLowKd', false);
    store.recordKill('Fodder', 'TiedKillsLowKd', false);
    store.recordMatchResult([{ name: 'TiedKillsLowKd', won: true }]);

    // Note: Fodder got 6 kills from the loops above!
    const board = store.getLeaderboard();
    expect(board.map((e) => e.name)).toEqual([
      'Fodder', // 6 kills
      'TopKiller', // 5 kills
      'TiedKillsHighWins', // 3 kills, 2 wins
      'TiedKillsHighKd', // 3 kills, 1 win, kd 3.0
      'TiedKillsLowKd', // 3 kills, 1 win, kd 1.5
    ]);

    expect(board[1].kd).toBe(5);
    expect(board[1].hsRate).toBe(0.4);
    expect(board[3].hsRate).toBe(1);

    const top2 = store.getLeaderboard(2);
    expect(top2).toHaveLength(2);
    expect(top2.map((e) => e.name)).toEqual(['Fodder', 'TopKiller']);
  });

  it('persists atomically via flushSync and debounced async write, and reloads identically', async () => {
    const statsPath = makeTempStatsPath();
    const store1 = new StatsStore(statsPath, { debounceMs: 25 });
    openStores.push(store1);

    store1.recordKill('Sniper', 'Target', true);
    store1.recordKill('Sniper', 'Target', false);
    store1.recordMatchResult([
      { name: 'Sniper', won: true },
      { name: 'Target', won: false },
    ]);

    // 1. Verify synchronous atomic flush
    store1.flushSync();
    expect(fs.existsSync(statsPath)).toBe(true);

    // No stray .tmp files left in directory
    const dirFiles = fs.readdirSync(path.dirname(statsPath));
    expect(dirFiles).toEqual(['stats.json']);

    // Reload into a brand-new StatsStore instance
    const store2 = new StatsStore(statsPath, { debounceMs: 25 });
    openStores.push(store2);
    expect(store2.getTotalPlayers()).toBe(2);
    expect(store2.getPlayerStats('Sniper')).toMatchObject({
      name: 'Sniper',
      kills: 2,
      deaths: 0,
      headshots: 1,
      wins: 1,
      matches: 1,
      kd: 2,
      hsRate: 0.5,
    });
    expect(store2.getPlayerStats('Target')).toMatchObject({
      name: 'Target',
      kills: 0,
      deaths: 2,
      headshots: 0,
      wins: 0,
      matches: 1,
      kd: 0,
      hsRate: 0,
    });

    // 2. Verify debounced async write updates disk cleanly
    store2.recordKill('Target', 'Sniper', true);
    await new Promise((r) => setTimeout(r, 80));
    await store2.flush();

    const store3 = new StatsStore(statsPath);
    openStores.push(store3);
    expect(store3.getPlayerStats('Target')?.kills).toBe(1);
    expect(store3.getPlayerStats('Target')?.headshots).toBe(1);
    expect(store3.getPlayerStats('Sniper')?.deaths).toBe(1);
  });

  it('gracefully recovers from missing, corrupted, or partially malformed stats files', () => {
    // 1. Missing file -> empty table
    const missingPath = makeTempStatsPath('missing.json');
    const emptyStore = new StatsStore(missingPath);
    openStores.push(emptyStore);
    expect(emptyStore.getLeaderboard()).toEqual([]);

    // 2. Corrupted JSON -> empty table, no throw, subsequent saves overwrite cleanly
    const corruptPath = makeTempStatsPath('corrupt.json');
    fs.mkdirSync(path.dirname(corruptPath), { recursive: true });
    fs.writeFileSync(corruptPath, '{broken json!!! not valid', 'utf8');

    const recovered = new StatsStore(corruptPath);
    openStores.push(recovered);
    expect(recovered.getLeaderboard()).toEqual([]);

    recovered.recordKill('Phoenix', 'Ghost', true);
    recovered.flushSync();
    const reloaded = new StatsStore(corruptPath);
    openStores.push(reloaded);
    expect(reloaded.getPlayerStats('Phoenix')?.kills).toBe(1);

    // 3. Partially malformed records -> valid records sanitized & loaded, invalid skipped
    const partialPath = makeTempStatsPath('partial.json');
    fs.mkdirSync(path.dirname(partialPath), { recursive: true });
    fs.writeFileSync(
      partialPath,
      JSON.stringify({
        version: 1,
        updatedAt: 1700000000000,
        players: [
          null,
          { name: '' },
          { name: 123, kills: 5 },
          {
            name: 'ValidPlayer',
            kills: 4,
            deaths: -2,
            headshots: 99, // clamped to kills (4)
            wins: 5, // clamped to matches (2)
            matches: 2,
            lastPlayedAt: 1700000000000,
          },
        ],
      }),
      'utf8',
    );

    const partialStore = new StatsStore(partialPath);
    openStores.push(partialStore);
    expect(partialStore.getTotalPlayers()).toBe(1);
    expect(partialStore.getPlayerStats('ValidPlayer')).toMatchObject({
      name: 'ValidPlayer',
      kills: 4,
      deaths: 0,
      headshots: 4,
      wins: 2,
      matches: 2,
      kd: 4,
      hsRate: 1,
    });
  });

  it('computes helper edge cases cleanly', () => {
    expect(computeKd(0, 0)).toBe(0);
    expect(computeKd(0, 5)).toBe(0);
    expect(computeKd(7, 0)).toBe(7);
    expect(computeKd(5, 3)).toBe(1.67);
    expect(computeHsRate(0, 0)).toBe(0);
    expect(computeHsRate(3, 4)).toBe(0.75);
    expect(computeHsRate(10, 4)).toBe(1);
  });
});
