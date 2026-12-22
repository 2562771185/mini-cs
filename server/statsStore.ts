import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export interface StoredPlayerStats {
  name: string;
  kills: number;
  deaths: number;
  headshots: number;
  wins: number;
  matches: number;
  lastPlayedAt: number;
}

export interface LeaderboardEntry extends StoredPlayerStats {
  /** Kills-to-deaths ratio (equals `kills` when `deaths === 0`, rounded to 2 decimals). */
  kd: number;
  /** Headshot ratio in `[0, 1]` (`headshots / kills`, 0 when `kills === 0`, rounded to 4 decimals). */
  hsRate: number;
}

export interface MatchParticipantResult {
  name: string;
  won: boolean;
}

export interface StatsStoreOptions {
  /** Debounce delay in milliseconds for automatic async disk writes (default: 400). */
  debounceMs?: number;
}

interface PersistedStatsFile {
  version: 1;
  updatedAt: number;
  players: StoredPlayerStats[];
}

const DEFAULT_DEBOUNCE_MS = 400;
const MEMORY_PATH = ':memory:';

function normalizeKey(rawName: string): string {
  return rawName.replace(/\s+/g, ' ').trim().toLowerCase();
}

function cleanDisplayName(rawName: string): string {
  return rawName.replace(/\s+/g, ' ').trim();
}

function toNonNegInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.floor(value);
}

function toTimestamp(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.floor(value);
}

export function computeKd(kills: number, deaths: number): number {
  if (kills <= 0) return 0;
  if (deaths <= 0) return Number(kills.toFixed(2));
  return Number((kills / deaths).toFixed(2));
}

export function computeHsRate(headshots: number, kills: number): number {
  if (kills <= 0 || headshots <= 0) return 0;
  return Number(Math.min(1, headshots / kills).toFixed(4));
}

export class StatsStore {
  public readonly filePath: string;
  private readonly isMemory: boolean;
  private readonly debounceMs: number;
  private readonly records = new Map<string, StoredPlayerStats>();

  private updatedAt = 0;
  private dirty = false;
  private saveTimer: NodeJS.Timeout | null = null;
  private activeWrite: Promise<void> | null = null;
  private writeSeq = 0;

  constructor(
    filePath: string = path.resolve(process.cwd(), 'data/stats.json'),
    options?: StatsStoreOptions,
  ) {
    this.isMemory = filePath === MEMORY_PATH;
    this.filePath = this.isMemory ? MEMORY_PATH : path.resolve(filePath);
    this.debounceMs = Math.max(0, options?.debounceMs ?? DEFAULT_DEBOUNCE_MS);
    if (!this.isMemory) {
      this.loadSync();
    }
  }

  public recordKill(killerName: string, victimName: string, headshot: boolean): void {
    const killerClean = cleanDisplayName(killerName);
    const victimClean = cleanDisplayName(victimName);
    const killerKey = normalizeKey(killerClean);
    const victimKey = normalizeKey(victimClean);
    const now = Date.now();

    let changed = false;

    if (killerKey && victimKey && killerKey === victimKey) {
      // Self-kill / suicide counts as a death only
      const selfRec = this.getOrCreate(victimKey, victimClean, now);
      selfRec.deaths += 1;
      selfRec.lastPlayedAt = now;
      changed = true;
    } else {
      if (killerKey) {
        const killer = this.getOrCreate(killerKey, killerClean, now);
        killer.kills += 1;
        if (headshot) {
          killer.headshots += 1;
        }
        killer.lastPlayedAt = now;
        changed = true;
      }

      if (victimKey) {
        const victim = this.getOrCreate(victimKey, victimClean, now);
        victim.deaths += 1;
        victim.lastPlayedAt = now;
        changed = true;
      }
    }

    if (changed) {
      this.updatedAt = now;
      this.markDirty();
    }
  }

  public recordMatchResult(participants: readonly MatchParticipantResult[]): void {
    if (participants.length === 0) return;

    const deduped = new Map<string, { name: string; won: boolean }>();
    for (const p of participants) {
      const clean = cleanDisplayName(p.name);
      const key = normalizeKey(clean);
      if (!key) continue;
      const existing = deduped.get(key);
      if (existing) {
        existing.name = clean;
        existing.won = existing.won || Boolean(p.won);
      } else {
        deduped.set(key, { name: clean, won: Boolean(p.won) });
      }
    }

    if (deduped.size === 0) return;

    const now = Date.now();
    for (const [key, entry] of deduped.entries()) {
      const rec = this.getOrCreate(key, entry.name, now);
      rec.matches += 1;
      if (entry.won) {
        rec.wins += 1;
      }
      rec.lastPlayedAt = now;
    }

    this.updatedAt = now;
    this.markDirty();
  }

  public getPlayerStats(name: string): LeaderboardEntry | null {
    const key = normalizeKey(name);
    if (!key) return null;
    const rec = this.records.get(key);
    return rec ? this.toLeaderboardEntry(rec) : null;
  }

  public getLeaderboard(limit?: number): LeaderboardEntry[] {
    const entries: LeaderboardEntry[] = [];
    for (const rec of this.records.values()) {
      entries.push(this.toLeaderboardEntry(rec));
    }

    entries.sort((a, b) => {
      if (b.kills !== a.kills) return b.kills - a.kills;
      if (b.wins !== a.wins) return b.wins - a.wins;
      if (b.kd !== a.kd) return b.kd - a.kd;
      if (b.headshots !== a.headshots) return b.headshots - a.headshots;
      return a.name.localeCompare(b.name);
    });

    if (limit !== undefined) {
      const clamped = Math.max(0, Math.floor(limit));
      return entries.slice(0, clamped);
    }
    return entries;
  }

  public getTotalPlayers(): number {
    return this.records.size;
  }

  public getUpdatedAt(): number {
    return this.updatedAt;
  }

  public clear(): void {
    this.records.clear();
    this.updatedAt = Date.now();
    this.markDirty();
  }

  /** Synchronously writes the current snapshot atomically (temp file + rename). */
  public flushSync(): void {
    this.cancelTimer();
    if (this.isMemory) {
      this.dirty = false;
      return;
    }

    const payload = this.serialize();
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });

    const tmpPath = this.createTempPath();
    try {
      fs.writeFileSync(tmpPath, payload, 'utf8');
      fs.renameSync(tmpPath, this.filePath);
      this.dirty = false;
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) {
          fs.unlinkSync(tmpPath);
        }
      } catch {
        // Ignore cleanup failure
      }
      throw err;
    }
  }

  /** Flushes any pending changes asynchronously using atomic temp file + rename. */
  public async flush(): Promise<void> {
    this.cancelTimer();
    if (this.isMemory) {
      this.dirty = false;
      return;
    }

    if (this.activeWrite) {
      await this.activeWrite;
      if (!this.dirty) return;
    }

    if (!this.dirty) return;

    const run = this.performAsyncWrite();
    this.activeWrite = run;
    try {
      await run;
    } finally {
      if (this.activeWrite === run) {
        this.activeWrite = null;
      }
    }

    // If new mutations happened while writing, run one trailing flush
    if (this.dirty) {
      await this.flush();
    }
  }

  /** Cancels timers and flushes any unsaved stats cleanly before shutdown. */
  public async close(): Promise<void> {
    await this.flush();
  }

  private getOrCreate(key: string, displayName: string, now: number): StoredPlayerStats {
    let rec = this.records.get(key);
    if (!rec) {
      rec = {
        name: displayName,
        kills: 0,
        deaths: 0,
        headshots: 0,
        wins: 0,
        matches: 0,
        lastPlayedAt: now,
      };
      this.records.set(key, rec);
    } else {
      rec.name = displayName;
    }
    return rec;
  }

  private toLeaderboardEntry(rec: StoredPlayerStats): LeaderboardEntry {
    return {
      name: rec.name,
      kills: rec.kills,
      deaths: rec.deaths,
      headshots: rec.headshots,
      wins: rec.wins,
      matches: rec.matches,
      lastPlayedAt: rec.lastPlayedAt,
      kd: computeKd(rec.kills, rec.deaths),
      hsRate: computeHsRate(rec.headshots, rec.kills),
    };
  }

  private markDirty(): void {
    this.dirty = true;
    if (this.isMemory) return;

    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.flush().catch((err) => {
        console.error('[statsStore] Failed to persist stats:', err);
      });
    }, this.debounceMs);
    this.saveTimer.unref?.();
  }

  private cancelTimer(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
  }

  private createTempPath(): string {
    this.writeSeq += 1;
    return `${this.filePath}.${process.pid}.${Date.now()}.${this.writeSeq}.tmp`;
  }

  private serialize(): string {
    const fileData: PersistedStatsFile = {
      version: 1,
      updatedAt: this.updatedAt || Date.now(),
      players: Array.from(this.records.values()),
    };
    return JSON.stringify(fileData, null, 2);
  }

  private async performAsyncWrite(): Promise<void> {
    const payload = this.serialize();
    this.dirty = false;

    const dir = path.dirname(this.filePath);
    await fsp.mkdir(dir, { recursive: true });

    const tmpPath = this.createTempPath();
    try {
      await fsp.writeFile(tmpPath, payload, 'utf8');
      await fsp.rename(tmpPath, this.filePath);
    } catch (err) {
      this.dirty = true;
      try {
        await fsp.unlink(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
      throw err;
    }
  }

  private loadSync(): void {
    let raw: string;
    try {
      raw = fs.readFileSync(this.filePath, 'utf8');
    } catch {
      // Missing or unreadable file -> gracefully start empty
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Corrupted JSON -> gracefully fall back to empty table
      return;
    }

    let rawPlayers: unknown[] = [];
    if (Array.isArray(parsed)) {
      rawPlayers = parsed;
    } else if (typeof parsed === 'object' && parsed !== null) {
      const obj = parsed as Record<string, unknown>;
      if (typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)) {
        this.updatedAt = Math.floor(obj.updatedAt);
      }
      if (Array.isArray(obj.players)) {
        rawPlayers = obj.players;
      }
    }

    for (const item of rawPlayers) {
      if (typeof item !== 'object' || item === null) continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.name !== 'string') continue;
      const cleanName = cleanDisplayName(rec.name);
      const key = normalizeKey(cleanName);
      if (!key) continue;

      const kills = toNonNegInt(rec.kills);
      const headshots = Math.min(kills, toNonNegInt(rec.headshots));
      const matches = toNonNegInt(rec.matches);
      const wins = Math.min(matches, toNonNegInt(rec.wins));

      this.records.set(key, {
        name: cleanName,
        kills,
        deaths: toNonNegInt(rec.deaths),
        headshots,
        wins,
        matches,
        lastPlayedAt: toTimestamp(rec.lastPlayedAt),
      });
    }
  }
}
