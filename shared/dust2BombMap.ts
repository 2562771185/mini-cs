/**
 * Dust II (炙热沙城 II) bomb-defusal map, laid out after the CS:GO Dust II callouts
 * on a 1 m grid. Coordinates are meters (1 m = 100 engine units).
 * North = -Z (CT spawn), South = +Z (T spawn), East = +X (A site), West = -X (B site).
 * Walkable cells are carved from rectangles; every other cell becomes a solid
 * 4.0 m sandstone wall (merged greedily into AABB boxes for cheap raycasts).
 */
import { VISUAL_CONFIG } from './config';
import type { MapBox, MapDef, SpawnPoint } from './maps';

export interface WalkableRect {
  id: string;
  label: string;
  x1: number;
  x2: number;
  z1: number;
  z2: number;
}

export const DUST2_BOMB_WALKABLE_RECTS: readonly WalkableRect[] = [
  // --- T side ---
  { id: 't_spawn', label: 'T 出生点', x1: -5, x2: 5, z1: 26, z2: 34 },
  { id: 'outside_long', label: 'A 大外场 (Outside Long)', x1: 5, x2: 30, z1: 26, z2: 30 },
  { id: 'outside_tunnels', label: 'T→B 通道入口 (Outside Tunnels)', x1: -16, x2: -5, z1: 25, z2: 29 },
  { id: 'top_mid', label: 'T 中路 (Top Mid)', x1: -3, x2: 3, z1: 14, z2: 26 },
  // --- Mid ---
  { id: 'mid', label: '中路 (Mid) / Xbox', x1: -4, x2: 4, z1: -6, z2: 14 },
  { id: 'ct_mid', label: 'CT 中路 (CT Mid)', x1: -3, x2: 3, z1: -22, z2: -6 },
  // --- A side ---
  { id: 'long_a', label: 'A 大 (Long A)', x1: 30, x2: 36, z1: -4, z2: 30 },
  { id: 'catwalk_stairs', label: 'A 小楼梯口 (Short Stairs)', x1: 4, x2: 10, z1: 3, z2: 8 },
  { id: 'catwalk', label: 'A 小走廊 (Catwalk)', x1: 10, x2: 14, z1: -14, z2: 8 },
  { id: 'a_short', label: 'A 小 (A Short)', x1: 14, x2: 24, z1: -14, z2: -10 },
  { id: 'a_site', label: 'A 点 (A Site)', x1: 24, x2: 38, z1: -18, z2: -4 },
  // --- B side ---
  { id: 'upper_tunnels', label: 'B 通道 (Upper Tunnels)', x1: -16, x2: -12, z1: -16, z2: 25 },
  { id: 'b_doors', label: 'B 门 (B Doors)', x1: -30, x2: -16, z1: -16, z2: -12 },
  { id: 'lower_tunnels', label: '下水道 (Lower Tunnels)', x1: -26, x2: -3, z1: -14, z2: -10 },
  { id: 'b_site', label: 'B 点 (B Site)', x1: -38, x2: -24, z1: -18, z2: -4 },
  // --- CT side ---
  { id: 'ct_spawn', label: 'CT 出生点', x1: -8, x2: 8, z1: -28, z2: -20 },
  { id: 'ct_to_a_h', label: 'CT→A 连接通道', x1: 8, x2: 24, z1: -28, z2: -24 },
  { id: 'ct_to_a_v', label: 'CT→A 竖通道', x1: 20, x2: 24, z1: -24, z2: -14 },
  { id: 'ct_to_b_h', label: 'CT→B 连接通道', x1: -24, x2: -8, z1: -28, z2: -24 },
  { id: 'ct_to_b_v', label: 'CT→B 竖通道 (B Window)', x1: -24, x2: -20, z1: -24, z2: -14 },
];

const MIN_X = -40;
const MAX_X = 40;
const MIN_Z = -30;
const MAX_Z = 36;
const WALL_HEIGHT = 4.0;
const WALL_THICKNESS = 1.0;

function makeBox(
  id: string,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
  material: MapBox['material'],
): MapBox {
  return {
    id,
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
    material,
  };
}

function buildGridWalls(): MapBox[] {
  const cols = Math.round(MAX_X - MIN_X);
  const rows = Math.round(MAX_Z - MIN_Z);
  const walk = new Uint8Array(cols * rows);
  for (const rect of DUST2_BOMB_WALKABLE_RECTS) {
    const c1 = Math.round(rect.x1 - MIN_X);
    const c2 = Math.round(rect.x2 - MIN_X);
    const r1 = Math.round(rect.z1 - MIN_Z);
    const r2 = Math.round(rect.z2 - MIN_Z);
    for (let r = r1; r < r2; r++) {
      for (let c = c1; c < c2; c++) {
        walk[r * cols + c] = 1;
      }
    }
  }

  const boxes: MapBox[] = [];
  let wallCounter = 0;
  interface Run {
    c1: number;
    c2: number;
    startRow: number;
  }
  let active = new Map<string, Run>();

  const emit = (run: Run, endRowExclusive: number): void => {
    const id = `wall_${++wallCounter}`;
    boxes.push(
      makeBox(
        id,
        MIN_X + run.c1,
        0,
        MIN_Z + run.startRow,
        MIN_X + run.c2,
        WALL_HEIGHT,
        MIN_Z + endRowExclusive,
        'sandstone',
      ),
    );
  };

  for (let r = 0; r < rows; r++) {
    const runs: Array<[number, number]> = [];
    let c = 0;
    while (c < cols) {
      if (walk[r * cols + c] === 0) {
        let c2 = c;
        while (c2 < cols && walk[r * cols + c2] === 0) c2++;
        runs.push([c, c2]);
        c = c2;
      } else {
        c++;
      }
    }
    const currentKeys = new Set(runs.map(([a, b]) => `${a}:${b}`));
    for (const [key, run] of active.entries()) {
      if (!currentKeys.has(key)) {
        emit(run, r);
        active.delete(key);
      }
    }
    const nextActive = new Map<string, Run>();
    for (const [c1, c2] of runs) {
      const key = `${c1}:${c2}`;
      const existing = active.get(key);
      if (existing) {
        nextActive.set(key, existing);
      } else {
        nextActive.set(key, { c1, c2, startRow: r });
      }
    }
    active = nextActive;
  }
  for (const run of active.values()) {
    emit(run, rows);
  }
  return boxes;
}

function buildFixedBoxes(): MapBox[] {
  const b = makeBox;
  return [
    // --- Ground slab ---
    b('ground', MIN_X, -1, MIN_Z, MAX_X, 0, MAX_Z, 'sand_ground'),

    // --- Mid Doors (2 m gap at x[-1, 1]) ---
    b('mid_door_w', -4, 0, -6.5, -1, 4.0, -5.5, 'crate_wood'),
    b('mid_door_e', 1, 0, -6.5, 4, 4.0, -5.5, 'crate_wood'),
    b('mid_door_lintel', -1, 3.2, -6.5, 1, 4.0, -5.5, 'sandstone'),

    // --- Long Doors (3 m gap at x[31.5, 34.5]) ---
    b('long_door_w', 30, 0, 18, 31.5, 4.0, 19, 'crate_wood'),
    b('long_door_e', 34.5, 0, 18, 36, 4.0, 19, 'crate_wood'),
    b('long_door_lintel', 31.5, 3.2, 18, 34.5, 4.0, 19, 'sandstone'),

    // --- B Window / Door choke (2 m gap at z[-16, -14]) ---
    b('b_window_leaf', -24.6, 0, -18, -24, 4.0, -16, 'sandstone'),
    b('b_window_lintel', -24.6, 3.2, -16, -24, 4.0, -14, 'sandstone'),

    // --- Tunnel roofs (ceiling 4 m) ---
    b('roof_upper_tunnels', -16, 4.0, -16, -12, 4.3, 25, 'wall_dark'),
    b('roof_lower_tunnels', -26, 4.0, -14, -3, 4.3, -10, 'wall_dark'),
    b('roof_b_doors', -30, 4.0, -16, -16, 4.3, -12, 'wall_dark'),

    // --- A site: platform + 2 steps (0.4 / 0.8 m) + platform cover ---
    b('a_platform', 33, 0, -18, 38, 1.2, -15, 'concrete'),
    b('a_step_1', 33, 0, -15, 38, 0.8, -14, 'concrete'),
    b('a_step_2', 33, 0, -14, 38, 0.4, -13, 'concrete'),
    b('a_platform_cover', 34, 1.2, -17.5, 36, 2.4, -16.6, 'crate_wood'),

    // --- A site covers ---
    b('a_default', 27, 0, -10, 29.5, 1.8, -7.5, 'crate_metal'),
    b('a_goose', 24.4, 0, -6.2, 25.8, 1.2, -4.8, 'crate_wood'),
    b('a_long_crate', 35, 0, -9.5, 36.8, 1.8, -7.5, 'crate_wood'),

    // --- B site: platform + 2 steps + platform cover ---
    b('b_platform', -38, 0, -18, -33, 1.2, -15, 'concrete'),
    b('b_step_1', -38, 0, -15, -33, 0.8, -14, 'concrete'),
    b('b_step_2', -38, 0, -14, -33, 0.4, -13, 'concrete'),
    b('b_platform_cover', -36, 1.2, -17.5, -34, 2.4, -16.6, 'crate_wood'),

    // --- B site covers ---
    b('b_default', -33, 0, -10, -30.5, 1.8, -7.5, 'crate_metal'),
    b('b_car', -27.5, 0, -10.5, -25.2, 1.8, -8.5, 'crate_metal'),
    b('b_crouch', -36, 0, -10, -34.2, 1.2, -8.5, 'crate_wood'),

    // --- Long A covers (6 m corridor, always leaves >= 2.4 m) ---
    b('long_cover_crouch', 30.5, 0, 14, 32, 1.2, 15.5, 'crate_metal'),
    b('long_cover_crate', 34.5, 0, 2, 36, 1.8, 3.5, 'crate_wood'),
    b('long_pit_cover', 30.2, 0, 8, 31.6, 1.2, 9.5, 'crate_wood'),

    // --- Mid covers ---
    b('xbox', -2, 0, 6, 0, 1.2, 8, 'crate_wood'),
    b('top_mid_cover', 1.4, 0, 18, 3, 1.2, 19.5, 'crate_wood'),
    b('mid_cover', -4, 0, 10, -2.6, 1.2, 11.5, 'crate_metal'),

    // --- A short / catwalk cover ---
    b('short_cover', 18.5, 0, -14, 20, 1.2, -12.8, 'crate_wood'),

    // --- Tunnel & outside covers ---
    b('upper_tunnel_cover', -15.8, 0, 8, -14.4, 1.2, 9.5, 'crate_wood'),
    b('outside_long_cover', 20, 0, 28.4, 21.5, 1.2, 30, 'crate_wood'),

    // --- Spawn accent crates (visual + minor cover) ---
    b('t_spawn_crate', -1.5, 0, 33.4, 1.5, 1.8, 34, 'crate_wood'),
    b('ct_spawn_crate', -1.5, 0, -28, 1.5, 1.8, -27.4, 'crate_wood'),
  ];
}

function makeSpawns(): {
  ct: SpawnPoint[];
  t: SpawnPoint[];
  ffa: SpawnPoint[];
} {
  // 5 primary T spawns 2 m apart at z=30, facing north; 5 backups at z=32
  const t: SpawnPoint[] = [];
  for (let i = 0; i < 5; i++) {
    t.push({ x: -4 + i * 2, y: 0, z: 30, yaw: 0 });
  }
  for (let i = 0; i < 5; i++) {
    t.push({ x: -4 + i * 2, y: 0, z: 32, yaw: 0 });
  }
  // 10 CT spawns around z=-25 / z=-23, facing south
  const ct: SpawnPoint[] = [];
  for (let i = 0; i < 5; i++) {
    ct.push({ x: -4 + i * 2, y: 0, z: -25, yaw: Math.PI });
  }
  for (let i = 0; i < 5; i++) {
    ct.push({ x: -4 + i * 2, y: 0, z: -23, yaw: Math.PI });
  }
  const ffa: SpawnPoint[] = [
    { x: 0, y: 0, z: 29, yaw: 0 },
    { x: 3, y: 0, z: 31, yaw: 0 },
    { x: 0, y: 0, z: 20, yaw: 0 },
    { x: 2, y: 0, z: 4, yaw: 0 },
    { x: 35, y: 0, z: 28, yaw: 0 },
    { x: 33, y: 0, z: 12, yaw: 0 },
    { x: 32, y: 0, z: -12, yaw: 0 },
    { x: -34, y: 0, z: -11, yaw: 0 },
    { x: -13.8, y: 0, z: 16, yaw: 0 },
    { x: -9, y: 0, z: -12, yaw: 0 },
    { x: 0, y: 0, z: -12, yaw: 0 },
    { x: 0, y: 0, z: -24, yaw: Math.PI },
    { x: 12, y: 0, z: -5, yaw: 0 },
    { x: 22, y: 0, z: -12, yaw: 0 },
    { x: -22, y: 0, z: -15, yaw: 0 },
    { x: 12, y: 0, z: -26, yaw: 0 },
  ];
  return { ct, t, ffa };
}

export function buildDust2BombMap(): MapDef {
  const boxes = [...buildGridWalls(), ...buildFixedBoxes()];
  return {
    id: 'dust2_bomb',
    name: '炙热沙城 II · Dust II (Bomb)',
    description:
      'CS:GO 炙热沙城 II 致敬版 5v5 爆破地图：A 大 / A 小 / 中路 / 中门 / 下水道 / B 通道 / B 门 / 双包点。',
    bounds: { minX: MIN_X, maxX: MAX_X, minY: 0, maxY: 12, minZ: MIN_Z, maxZ: MAX_Z },
    skyColor: VISUAL_CONFIG.skyColor,
    fogColor: VISUAL_CONFIG.fogColor,
    fogNear: VISUAL_CONFIG.fogNear,
    fogFar: VISUAL_CONFIG.fogFar,
    ambientColor: VISUAL_CONFIG.hemisphereSky,
    sunColor: VISUAL_CONFIG.sunColor,
    sunDir: { ...VISUAL_CONFIG.sunDir },
    boxes,
    spawns: makeSpawns(),
    bombSites: [
      {
        name: 'A',
        center: { x: 31, y: 0, z: -11 },
        minX: 25,
        maxX: 35,
        minZ: -16,
        maxZ: -6,
        radiusM: 5,
      },
      {
        name: 'B',
        center: { x: -31, y: 0, z: -11 },
        minX: -35,
        maxX: -25,
        minZ: -16,
        maxZ: -6,
        radiusM: 5,
      },
    ],
    tacticalSpots: [
      { id: 'long_corner', label: 'A 大拐角 (Long Corner)', x: 35.2, y: 0, z: 0.5, yaw: 0 },
      { id: 'a_platform', label: 'A 平台 (A Platform)', x: 37, y: 1.2, z: -16.5, yaw: 0 },
      { id: 'a_short_exit', label: 'A 小出口 (A Short)', x: 22, y: 0, z: -12, yaw: -Math.PI / 2 },
      { id: 'mid_doors', label: '中门 (Mid Doors)', x: 0, y: 0, z: -4, yaw: Math.PI },
      { id: 'xbox', label: 'Xbox', x: 1.2, y: 0, z: 7, yaw: Math.PI },
      { id: 'b_tunnel_exit', label: 'B 洞口 (Tunnel Exit)', x: -14, y: 0, z: 0, yaw: 0 },
      { id: 'b_platform', label: 'B 平台 (B Platform)', x: -37, y: 1.2, z: -16.5, yaw: 0 },
    ],
    indoorLights: [
      { x: -14, y: 3.2, z: 12, color: VISUAL_CONFIG.indoorLightColor, intensity: VISUAL_CONFIG.indoorLightIntensity, distance: 14 },
      { x: -14, y: 3.2, z: 0, color: VISUAL_CONFIG.indoorLightColor, intensity: VISUAL_CONFIG.indoorLightIntensity, distance: 14 },
      { x: -14, y: 3.2, z: -12, color: VISUAL_CONFIG.indoorLightColor, intensity: VISUAL_CONFIG.indoorLightIntensity, distance: 14 },
      { x: -9, y: 3.2, z: -12, color: VISUAL_CONFIG.indoorLightColor, intensity: VISUAL_CONFIG.indoorLightIntensity, distance: 14 },
      { x: -23, y: 3.2, z: -14, color: VISUAL_CONFIG.indoorLightColor, intensity: VISUAL_CONFIG.indoorLightIntensity, distance: 14 },
    ],
    regions: DUST2_BOMB_WALKABLE_RECTS.map((r) => ({
      id: r.id,
      label: r.label,
      center: { x: (r.x1 + r.x2) / 2, y: 0, z: (r.z1 + r.z2) / 2 },
      size: { x: r.x2 - r.x1, y: 4, z: r.z2 - r.z1 },
    })),
  };
}

/** Visual/documented wall thickness constant for docs and tests. */
export const DUST2_BOMB_WALL_HEIGHT = WALL_HEIGHT;
export const DUST2_BOMB_WALL_THICKNESS = WALL_THICKNESS;
