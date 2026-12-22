import { describe, it, expect } from 'vitest';
import {
  DUST2_BOMB_WALKABLE_RECTS,
  buildDust2BombMap,
} from './dust2BombMap';
import { hasLineOfSight, isPointSupported, isPositionClear } from './physics';
import type { MapDef } from './maps';

const map: MapDef = buildDust2BombMap();

function distXZ(a: { x: number; z: number }, b: { x: number; z: number }): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

// --- Grid helpers (x in [-40, 40), z in [-30, 36)) ---
const COLS = 80;
function cellIndex(x: number, z: number): number {
  return (z + 30) * COLS + (x + 40);
}
function isWalkableCell(x: number, z: number): boolean {
  return DUST2_BOMB_WALKABLE_RECTS.some((r) => x >= r.x1 && x < r.x2 && z >= r.z1 && z < r.z2);
}
function allWalkableCells(): Array<[number, number]> {
  const cells: Array<[number, number]> = [];
  for (const r of DUST2_BOMB_WALKABLE_RECTS) {
    for (let z = Math.round(r.z1); z < Math.round(r.z2); z++) {
      for (let x = Math.round(r.x1); x < Math.round(r.x2); x++) {
        cells.push([x, z]);
      }
    }
  }
  return cells;
}
function bfs(startX: number, startZ: number): Map<number, number> {
  const dist = new Map<number, number>();
  const queue: Array<[number, number]> = [[startX, startZ]];
  dist.set(cellIndex(startX, startZ), 0);
  const dirs: Array<[number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  for (let head = 0; head < queue.length; head++) {
    const [x, z] = queue[head];
    const d = dist.get(cellIndex(x, z))!;
    for (const [dx, dz] of dirs) {
      const nx = x + dx;
      const nz = z + dz;
      if (!isWalkableCell(nx, nz)) continue;
      const idx = cellIndex(nx, nz);
      if (dist.has(idx)) continue;
      dist.set(idx, d + 1);
      queue.push([nx, nz]);
    }
  }
  return dist;
}
function distToRect(
  p: { x: number; z: number },
  r: { x1: number; x2: number; z1: number; z2: number },
): number {
  const dx = Math.max(r.x1 - p.x, 0, p.x - r.x2);
  const dz = Math.max(r.z1 - p.z, 0, p.z - r.z2);
  return Math.hypot(dx, dz);
}

describe('Dust II bomb map geometry', () => {
  it('contains every Dust II callout area', () => {
    const ids = new Set(DUST2_BOMB_WALKABLE_RECTS.map((r) => r.id));
    const labels = DUST2_BOMB_WALKABLE_RECTS.map((r) => r.label).join(' ');
    for (const required of [
      't_spawn',
      'ct_spawn',
      'outside_long',
      'long_a',
      'catwalk',
      'a_short',
      'a_site',
      'top_mid',
      'mid',
      'ct_mid',
      'outside_tunnels',
      'upper_tunnels',
      'lower_tunnels',
      'b_doors',
      'b_site',
      'ct_to_a_h',
      'ct_to_a_v',
      'ct_to_b_h',
      'ct_to_b_v',
    ]) {
      expect(ids.has(required), `missing region ${required}`).toBe(true);
    }
    for (const kw of ['A 大', 'A 小', '中路', 'CT 中路', '下水道', 'B 通道', 'A 点', 'B 点', 'B 门']) {
      expect(labels).toContain(kw);
    }
  });

  it('is fully connected with no dead ends (every walkable cell has >= 2 exits)', () => {
    const cells = allWalkableCells();
    const totalWalkable = new Set(cells.map(([x, z]) => cellIndex(x, z)));
    const tSpawn = DUST2_BOMB_WALKABLE_RECTS.find((r) => r.id === 't_spawn')!;
    const startX = Math.round((tSpawn.x1 + tSpawn.x2) / 2) - 1;
    const startZ = Math.round((tSpawn.z1 + tSpawn.z2) / 2) - 1;
    const dist = bfs(startX, startZ);
    expect(dist.size).toBe(totalWalkable.size);

    for (const [x, z] of cells) {
      let degree = 0;
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        if (isWalkableCell(x + dx, z + dz)) degree += 1;
      }
      expect(degree, `dead-end cell at (${x}, ${z})`).toBeGreaterThanOrEqual(2);
    }
  });

  it('places A / B bomb sites 60–70 m apart and 25–30 m from mid to each site edge', () => {
    expect(map.bombSites?.length).toBe(2);
    const a = map.bombSites!.find((s) => s.name === 'A')!;
    const b = map.bombSites!.find((s) => s.name === 'B')!;
    const ab = distXZ(a.center, b.center);
    expect(ab).toBeGreaterThanOrEqual(60);
    expect(ab).toBeLessThanOrEqual(70);

    const mid = DUST2_BOMB_WALKABLE_RECTS.find((r) => r.id === 'mid')!;
    const midCenter = { x: (mid.x1 + mid.x2) / 2, z: (mid.z1 + mid.z2) / 2 };
    const aSite = DUST2_BOMB_WALKABLE_RECTS.find((r) => r.id === 'a_site')!;
    const bSite = DUST2_BOMB_WALKABLE_RECTS.find((r) => r.id === 'b_site')!;
    const midToA = distToRect(midCenter, aSite);
    const midToB = distToRect(midCenter, bSite);
    expect(midToA).toBeGreaterThanOrEqual(25);
    expect(midToA).toBeLessThanOrEqual(30);
    expect(midToB).toBeGreaterThanOrEqual(25);
    expect(midToB).toBeLessThanOrEqual(30);
  });

  it('has 10×10 m bomb plant triggers fully inside each site', () => {
    for (const site of map.bombSites!) {
      expect(site.maxX - site.minX).toBeGreaterThanOrEqual(8);
      expect(site.maxZ - site.minZ).toBeGreaterThanOrEqual(8);
      const rect = DUST2_BOMB_WALKABLE_RECTS.find(
        (r) => r.id === (site.name === 'A' ? 'a_site' : 'b_site'),
      )!;
      expect(site.minX).toBeGreaterThanOrEqual(rect.x1);
      expect(site.maxX).toBeLessThanOrEqual(rect.x2);
      expect(site.minZ).toBeGreaterThanOrEqual(rect.z1);
      expect(site.maxZ).toBeLessThanOrEqual(rect.z2);
      expect(site.center.x).toBeGreaterThanOrEqual(site.minX);
      expect(site.center.x).toBeLessThanOrEqual(site.maxX);
      expect(site.center.z).toBeGreaterThanOrEqual(site.minZ);
      expect(site.center.z).toBeLessThanOrEqual(site.maxZ);
      expect(isPositionClear(site.center, false, map, 0.05), `site ${site.name} center blocked`).toBe(
        true,
      );
    }
  });

  it('provides 5 primary T spawns 1.5–2 m apart and equidistant CT spawn area', () => {
    expect(map.spawns.t.length).toBe(10);
    expect(map.spawns.ct.length).toBe(10);
    expect(map.spawns.ffa.length).toBeGreaterThanOrEqual(16);

    const primaryT = map.spawns.t.slice(0, 5);
    for (let i = 1; i < primaryT.length; i++) {
      const gap = Math.abs(primaryT[i].x - primaryT[i - 1].x);
      expect(gap).toBeGreaterThanOrEqual(1.5);
      expect(gap).toBeLessThanOrEqual(2.0);
    }
    for (const sp of [...map.spawns.t, ...map.spawns.ct, ...map.spawns.ffa]) {
      expect(
        isPositionClear({ x: sp.x, y: sp.y, z: sp.z }, false, map, 0.05),
        `spawn blocked at (${sp.x}, ${sp.z})`,
      ).toBe(true);
    }

    const ctCenter = { x: 0, z: -24 };
    const a = map.bombSites!.find((s) => s.name === 'A')!.center;
    const b = map.bombSites!.find((s) => s.name === 'B')!.center;
    expect(Math.abs(distXZ(ctCenter, a) - distXZ(ctCenter, b))).toBeLessThan(0.5);
  });

  it('has at least 6 tactical spots that are clear & supported', () => {
    expect(map.tacticalSpots?.length ?? 0).toBeGreaterThanOrEqual(6);
    for (const spot of map.tacticalSpots!) {
      const pos = { x: spot.x, y: spot.y, z: spot.z };
      expect(isPositionClear(pos, false, map, 0.05), `${spot.label} blocked`).toBe(true);
      expect(isPointSupported(pos, map), `${spot.label} not supported`).toBe(true);
    }
  });

  it('keeps spawns blocked from sites, mid doors visible, long/short separated, B tunnel blind corner', () => {
    const eye = 1.6;
    expect(hasLineOfSight({ x: 0, y: eye, z: 30 }, { x: 31, y: eye, z: -11 }, map)).toBe(false);
    expect(hasLineOfSight({ x: 0, y: eye, z: 30 }, { x: -31, y: eye, z: -11 }, map)).toBe(false);
    expect(hasLineOfSight({ x: 0, y: eye, z: 4 }, { x: 0, y: eye, z: -8 }, map)).toBe(true);
    expect(hasLineOfSight({ x: 0, y: eye, z: 4 }, { x: 31, y: eye, z: -11 }, map)).toBe(false);
    expect(hasLineOfSight({ x: 0, y: eye, z: 4 }, { x: -31, y: eye, z: -11 }, map)).toBe(false);
    expect(hasLineOfSight({ x: 35, y: eye, z: 10 }, { x: 20, y: eye, z: -12 }, map)).toBe(false);
    expect(hasLineOfSight({ x: -14, y: eye, z: 0 }, { x: -31, y: eye, z: -11 }, map)).toBe(false);
    expect(hasLineOfSight({ x: -20, y: eye, z: -14.5 }, { x: -31, y: eye, z: -11 }, map)).toBe(true);
  });

  it('gives every site 3 entrances and CT spawn retake connectors to both sites', () => {
    const siteNeighbors = (siteId: string): string[] => {
      const site = DUST2_BOMB_WALKABLE_RECTS.find((r) => r.id === siteId)!;
      const out = new Set<string>();
      for (const r of DUST2_BOMB_WALKABLE_RECTS) {
        if (r.id === siteId) continue;
        const overlapX = Math.min(site.x2, r.x2) - Math.max(site.x1, r.x1);
        const overlapZ = Math.min(site.z2, r.z2) - Math.max(site.z1, r.z1);
        const touchesEdge =
          (overlapX > 0 && (Math.abs(r.z2 - site.z1) < 1e-6 || Math.abs(r.z1 - site.z2) < 1e-6)) ||
          (overlapZ > 0 && (Math.abs(r.x2 - site.x1) < 1e-6 || Math.abs(r.x1 - site.x2) < 1e-6)) ||
          (overlapX > 0 && overlapZ > 0);
        if (touchesEdge) out.add(r.id);
      }
      return [...out];
    };
    const aNeighbors = siteNeighbors('a_site');
    const bNeighbors = siteNeighbors('b_site');
    expect(aNeighbors.length).toBeGreaterThanOrEqual(3);
    expect(bNeighbors.length).toBeGreaterThanOrEqual(3);
    expect(aNeighbors).toContain('a_short');
    expect(aNeighbors).toContain('long_a');
    expect(aNeighbors).toContain('ct_to_a_v');
    expect(bNeighbors).toContain('b_doors');
    expect(bNeighbors).toContain('ct_to_b_v');

    const ctNeighbors = siteNeighbors('ct_spawn');
    expect(ctNeighbors).toContain('ct_to_a_h');
    expect(ctNeighbors).toContain('ct_to_b_h');
    expect(ctNeighbors).toContain('ct_mid');
    const aV = DUST2_BOMB_WALKABLE_RECTS.find((r) => r.id === 'ct_to_a_v')!;
    const aH = DUST2_BOMB_WALKABLE_RECTS.find((r) => r.id === 'ct_to_a_h')!;
    expect(Math.min(aV.x2, aH.x2) - Math.max(aV.x1, aH.x1)).toBeGreaterThan(0);
    const bV = DUST2_BOMB_WALKABLE_RECTS.find((r) => r.id === 'ct_to_b_v')!;
    const bH = DUST2_BOMB_WALKABLE_RECTS.find((r) => r.id === 'ct_to_b_h')!;
    expect(Math.min(bV.x2, bH.x2) - Math.max(bV.x1, bH.x1)).toBeGreaterThan(0);
  });

  it('T spawn walking distances to A and B are symmetric', () => {
    const start = bfs(0, 30);
    const a = map.bombSites!.find((s) => s.name === 'A')!.center;
    const b = map.bombSites!.find((s) => s.name === 'B')!.center;
    const da = start.get(cellIndex(Math.floor(a.x), Math.floor(a.z)))!;
    const db = start.get(cellIndex(Math.floor(b.x), Math.floor(b.z)))!;
    expect(da).toBeGreaterThan(0);
    expect(db).toBeGreaterThan(0);
    expect(Math.abs(da - db)).toBeLessThanOrEqual(8);
  });
});
