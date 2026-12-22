import { buildDust2BombMap } from './dust2BombMap';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type BoxMaterial =
  | 'sand_ground'
  | 'sandstone'
  | 'crate_wood'
  | 'crate_metal'
  | 'concrete'
  | 'brick'
  | 'wall_dark'
  | 'floor_tile'
  | 'accent_ct'
  | 'accent_t'
  | 'site_mark_a'
  | 'site_mark_b';

export interface MapBox {
  id: string;
  min: Vec3;
  max: Vec3;
  material: BoxMaterial;
}

export interface SpawnPoint {
  x: number;
  y: number;
  z: number;
  /** Facing angle in radians (0 = -Z North, PI = +Z South, +PI/2 = -X West, -PI/2 = +X East). */
  yaw: number;
}

export interface MapBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export type MapId = 'mini_dust2' | 'mini_warehouse' | 'dust2_bomb';

export interface BombSiteDef {
  name: 'A' | 'B';
  center: Vec3;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  radiusM: number;
}

export interface TacticalSpotDef {
  id: string;
  label: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export interface MapRegionDef {
  id: string;
  label: string;
  center: Vec3;
  size: Vec3;
}

export interface IndoorLightDef {
  x: number;
  y: number;
  z: number;
  color: string;
  intensity: number;
  distance: number;
}

export interface MapDef {
  id: MapId;
  name: string;
  description: string;
  bounds: MapBounds;
  skyColor: string;
  fogColor: string;
  fogNear: number;
  fogFar: number;
  ambientColor: string;
  sunColor: string;
  sunDir: Vec3;
  boxes: MapBox[];
  spawns: {
    ct: SpawnPoint[];
    t: SpawnPoint[];
    ffa: SpawnPoint[];
  };
  /** Bomb mode data (only on bomb-enabled maps). */
  bombSites?: BombSiteDef[];
  tacticalSpots?: TacticalSpotDef[];
  regions?: MapRegionDef[];
  indoorLights?: IndoorLightDef[];
}

function box(
  id: string,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
  material: BoxMaterial,
): MapBox {
  return {
    id,
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
    material,
  };
}

function spawn(x: number, y: number, z: number, yaw: number): SpawnPoint {
  return { x, y, z, yaw };
}

export const MAP_MINI_DUST2: MapDef = {
  id: 'mini_dust2',
  name: '迷你沙漠 Mini Dust2',
  description: '经典三路沙漠地图：中门狙击走廊、A大高台与短道、B洞与B点广场。',
  bounds: {
    minX: -28,
    maxX: 28,
    minY: 0,
    maxY: 14,
    minZ: -28,
    maxZ: 28,
  },
  skyColor: '#8ec5e8',
  fogColor: '#d9c5a0',
  fogNear: 28,
  fogFar: 82,
  ambientColor: '#fff2dc',
  sunColor: '#ffe7b8',
  sunDir: { x: 0.45, y: 0.82, z: 0.35 },
  boxes: [
    // Ground slab
    box('ground', -28, -1, -28, 28, 0, 28, 'sand_ground'),

    // Outer perimeter walls (6m high)
    box('wall_north', -28, 0, -28, 28, 6, -27, 'sandstone'),
    box('wall_south', -28, 0, 27, 28, 6, 28, 'sandstone'),
    box('wall_west', -28, 0, -27, -27, 6, 27, 'sandstone'),
    box('wall_east', 27, 0, -27, 28, 6, 27, 'sandstone'),

    // Mid-West lane dividers (x in [-11, -9])
    box('mid_west_north', -11, 0, -18, -9, 5, -7, 'sandstone'),
    box('mid_west_center', -11, 0, -2, -9, 5, 6, 'sandstone'),
    box('mid_west_south', -11, 0, 10, -9, 5, 17, 'sandstone'),

    // Mid-East lane dividers (x in [9, 11])
    box('mid_east_north', 9, 0, -17, 11, 5, -9, 'sandstone'),
    box('mid_east_south', 9, 0, -3, 11, 5, 16, 'sandstone'),

    // Mid double doors & sniper gap (z in [-12, -11])
    box('mid_door_wall_w', -9, 0, -12, -4.5, 5, -11, 'sandstone'),
    box('mid_door_leaf_w', -4.5, 0, -12, -1.6, 4.2, -11, 'crate_wood'),
    box('mid_door_leaf_e', 1.6, 0, -12, 4.5, 4.2, -11, 'crate_wood'),
    box('mid_door_wall_e', 4.5, 0, -12, 9, 5, -11, 'sandstone'),
    box('mid_door_lintel', -4.5, 4.2, -12, 4.5, 5.2, -11, 'sandstone'),

    // Mid Xbox and tactical cover
    box('mid_xbox', -2.2, 0, 2.5, 1.2, 1.6, 5.5, 'crate_wood'),
    box('mid_xbox_step', 1.2, 0, 3.2, 2.4, 0.4, 4.8, 'crate_metal'),
    box('mid_cover_w', -7.5, 0, 10, -5.5, 1.3, 12, 'crate_metal'),
    box('mid_cover_e', 5.5, 0, 7, 7.5, 1.3, 9, 'crate_wood'),

    // A-Site elevated platform (y = 1.6m)
    box('a_site_platform', 16, 0, -22, 26, 1.6, -11, 'concrete'),

    // A-Long stepped ramp up to A-Site (0.4m risers)
    box('a_ramp_step_1', 19, 0, -9.0, 25, 0.4, -7.8, 'concrete'),
    box('a_ramp_step_2', 19, 0, -10.0, 25, 0.8, -9.0, 'concrete'),
    box('a_ramp_step_3', 19, 0, -11.0, 25, 1.2, -10.0, 'concrete'),

    // CT-to-A stepped stairs (0.4m risers)
    box('a_ct_step_1', 16, 0, -25.0, 21, 0.4, -24.0, 'concrete'),
    box('a_ct_step_2', 16, 0, -24.0, 21, 0.8, -23.0, 'concrete'),
    box('a_ct_step_3', 16, 0, -23.0, 21, 1.2, -22.0, 'concrete'),

    // Short / Catwalk connector from Mid to A-Site (y = 1.6m, 0.4m risers)
    box('a_catwalk_deck', 11.5, 0, -15.0, 16.0, 1.6, -10.0, 'floor_tile'),
    box('a_catwalk_step_1', 11.5, 0, -8.0, 15.5, 0.4, -7.0, 'floor_tile'),
    box('a_catwalk_step_2', 11.5, 0, -9.0, 15.5, 0.8, -8.0, 'floor_tile'),
    box('a_catwalk_step_3', 11.5, 0, -10.0, 15.5, 1.2, -9.0, 'floor_tile'),

    // A-Site cover on elevated platform
    box('a_site_crate_1', 19.5, 1.6, -18.0, 22.0, 3.2, -15.5, 'crate_wood'),
    box('a_site_crate_2', 22.0, 1.6, -17.5, 23.6, 2.7, -16.0, 'crate_metal'),
    box('a_site_parapet', 16.0, 1.6, -21.8, 16.4, 2.5, -19.0, 'accent_ct'),

    // A-Long chokepoint (Long Doors / House) & cover
    box('a_long_house_w', 11, 0, 6, 16.5, 4.5, 7.5, 'sandstone'),
    box('a_long_house_e', 20.5, 0, 6, 27, 4.5, 7.5, 'sandstone'),
    box('a_long_house_lintel', 16.5, 4.0, 6, 20.5, 4.5, 7.5, 'sandstone'),
    box('a_long_bin', 23.5, 0, -3.5, 26.2, 1.6, -0.5, 'crate_metal'),
    box('a_long_crate', 12.5, 0, -1.5, 15.0, 1.5, 1.0, 'crate_wood'),
    box('a_long_barrier', 22.0, 0, 12.0, 25.0, 1.2, 14.2, 'brick'),

    // B-Tunnels (covered dark corridor with interior pillar)
    box('b_tunnel_north_w', -27, 0, -3.5, -21, 5, -2.0, 'brick'),
    box('b_tunnel_north_e', -16, 0, -3.5, -11, 5, -2.0, 'brick'),
    box('b_tunnel_roof', -27, 4.2, -2.0, -11, 5.0, 11.0, 'wall_dark'),
    box('b_tunnel_pillar', -20.5, 0, 3.0, -18.0, 4.2, 5.5, 'concrete'),
    box('b_tunnel_south_w', -27, 0, 11.0, -22.5, 5, 12.5, 'brick'),
    box('b_tunnel_south_e', -16.5, 0, 11.0, -11, 5, 12.5, 'brick'),

    // B-Site courtyard crates & NW low sniper platform
    box('b_site_crate_1', -21.5, 0, -15.5, -18.5, 1.8, -12.5, 'crate_wood'),
    box('b_site_crate_2', -18.5, 0, -14.8, -16.8, 1.1, -13.0, 'crate_metal'),
    box('b_site_platform', -26.5, 0, -23.5, -22.5, 0.8, -17.5, 'concrete'),
    box('b_site_step_1', -26.5, 0, -17.5, -22.5, 0.4, -16.5, 'concrete'),
    box('b_site_plat_crate', -24.0, 0.8, -20.5, -22.6, 1.9, -18.8, 'crate_wood'),
    box('b_site_door_crate', -14.5, 0, -9.5, -12.8, 1.4, -7.8, 'crate_wood'),

    // CT & T Spawn accent banners and cover
    box('ct_accent_banner', -4.5, 0, -26.9, 4.5, 2.2, -26.4, 'accent_ct'),
    box('ct_spawn_crate_w', -6.5, 0, -21.0, -4.5, 1.4, -19.5, 'crate_metal'),
    box('ct_spawn_crate_e', 4.5, 0, -21.0, 6.5, 1.4, -19.5, 'crate_metal'),
    box('t_accent_banner', -4.5, 0, 26.4, 4.5, 2.2, 26.9, 'accent_t'),
    box('t_spawn_crate_w', -6.5, 0, 18.5, -4.2, 1.3, 20.0, 'crate_wood'),
    box('t_spawn_crate_e', 4.2, 0, 18.5, 6.5, 1.3, 20.0, 'crate_wood'),
  ],
  spawns: {
    ct: [
      spawn(-8, 0, -24.5, Math.PI),
      spawn(-4, 0, -24.5, Math.PI),
      spawn(0, 0, -24.5, Math.PI),
      spawn(4, 0, -24.5, Math.PI),
      spawn(8, 0, -24.5, Math.PI),
      spawn(-10, 0, -22.5, Math.PI),
      spawn(0, 0, -22.5, Math.PI),
      spawn(10, 0, -22.5, Math.PI),
      spawn(-14, 0, -24.0, Math.PI),
      spawn(13.5, 0, -24.0, Math.PI),
    ],
    t: [
      spawn(-8, 0, 24.5, 0),
      spawn(-4, 0, 24.5, 0),
      spawn(0, 0, 24.5, 0),
      spawn(4, 0, 24.5, 0),
      spawn(8, 0, 24.5, 0),
      spawn(-10, 0, 22.0, 0),
      spawn(-2, 0, 22.0, 0),
      spawn(2, 0, 22.0, 0),
      spawn(10, 0, 22.0, 0),
      spawn(-14, 0, 23.0, 0),
    ],
    ffa: [
      spawn(0, 0, -24.5, Math.PI),
      spawn(0, 0, 24.5, 0),
      spawn(23.5, 1.6, -20.0, 2.5),
      spawn(17.5, 1.6, -13.0, -0.4),
      spawn(24.0, 0, -5.5, 0),
      spawn(18.5, 0, 2.5, 0),
      spawn(18.5, 0, 13.0, 0),
      spawn(13.5, 1.6, -12.5, Math.PI / 2),
      spawn(-5.0, 0, -6.5, -1.0),
      spawn(5.0, 0, -4.0, 1.0),
      spawn(0.0, 0, 10.5, 0),
      spawn(-24.8, 0.8, -22.0, -2.4),
      spawn(-15.5, 0, -18.0, 2.4),
      spawn(-23.5, 0, -7.5, -1.2),
      spawn(-23.5, 0, 5.5, 0),
      spawn(-14.0, 0, 8.0, Math.PI / 2),
    ],
  },
};

export const MAP_MINI_WAREHOUSE: MapDef = {
  id: 'mini_warehouse',
  name: '迷你仓库 Mini Warehouse',
  description: '快节奏对称工业仓库：中央集装箱群、两侧高架走廊与掩体木箱。',
  bounds: {
    minX: -18,
    maxX: 18,
    minY: 0,
    maxY: 10,
    minZ: -18,
    maxZ: 18,
  },
  skyColor: '#4c5d70',
  fogColor: '#566475',
  fogNear: 20,
  fogFar: 58,
  ambientColor: '#cfd9e6',
  sunColor: '#fff4e0',
  sunDir: { x: -0.35, y: 0.88, z: 0.32 },
  boxes: [
    // Ground floor slab
    box('ground', -18, -1, -18, 18, 0, 18, 'floor_tile'),

    // Outer warehouse walls (7m high)
    box('wall_north', -18, 0, -18, 18, 7, -17, 'wall_dark'),
    box('wall_south', -18, 0, 17, 18, 7, 18, 'wall_dark'),
    box('wall_west', -18, 0, -17, -17, 7, 17, 'wall_dark'),
    box('wall_east', 17, 0, -17, 18, 7, 17, 'wall_dark'),

    // Central staggered shipping containers & mid crate
    box('container_west', -5.5, 0, -5.0, -2.5, 2.6, 1.0, 'accent_ct'),
    box('container_east', 2.5, 0, -1.0, 5.5, 2.6, 5.0, 'accent_t'),
    box('center_crate', -1.0, 0, -1.0, 1.0, 1.2, 1.0, 'crate_wood'),

    // West elevated catwalk (y = 2.0m) + north & south stepped stairs (0.4m risers)
    box('west_catwalk_deck', -17.0, 0, -7.0, -13.0, 2.0, 7.0, 'concrete'),
    box('west_cat_n_step_1', -17.0, 0, -11.0, -13.0, 0.4, -10.0, 'concrete'),
    box('west_cat_n_step_2', -17.0, 0, -10.0, -13.0, 0.8, -9.0, 'concrete'),
    box('west_cat_n_step_3', -17.0, 0, -9.0, -13.0, 1.2, -8.0, 'concrete'),
    box('west_cat_n_step_4', -17.0, 0, -8.0, -13.0, 1.6, -7.0, 'concrete'),
    box('west_cat_s_step_1', -17.0, 0, 10.0, -13.0, 0.4, 11.0, 'concrete'),
    box('west_cat_s_step_2', -17.0, 0, 9.0, -13.0, 0.8, 10.0, 'concrete'),
    box('west_cat_s_step_3', -17.0, 0, 8.0, -13.0, 1.2, 9.0, 'concrete'),
    box('west_cat_s_step_4', -17.0, 0, 7.0, -13.0, 1.6, 8.0, 'concrete'),
    box('west_cat_cover_n', -13.6, 2.0, -5.0, -13.0, 3.1, -2.0, 'crate_metal'),
    box('west_cat_cover_s', -13.6, 2.0, 2.0, -13.0, 3.1, 5.0, 'crate_metal'),

    // East elevated catwalk (y = 2.0m) + north & south stepped stairs (0.4m risers)
    box('east_catwalk_deck', 13.0, 0, -7.0, 17.0, 2.0, 7.0, 'concrete'),
    box('east_cat_n_step_1', 13.0, 0, -11.0, 17.0, 0.4, -10.0, 'concrete'),
    box('east_cat_n_step_2', 13.0, 0, -10.0, 17.0, 0.8, -9.0, 'concrete'),
    box('east_cat_n_step_3', 13.0, 0, -9.0, 17.0, 1.2, -8.0, 'concrete'),
    box('east_cat_n_step_4', 13.0, 0, -8.0, 17.0, 1.6, -7.0, 'concrete'),
    box('east_cat_s_step_1', 13.0, 0, 10.0, 17.0, 0.4, 11.0, 'concrete'),
    box('east_cat_s_step_2', 13.0, 0, 9.0, 17.0, 0.8, 10.0, 'concrete'),
    box('east_cat_s_step_3', 13.0, 0, 8.0, 17.0, 1.2, 9.0, 'concrete'),
    box('east_cat_s_step_4', 13.0, 0, 7.0, 17.0, 1.6, 8.0, 'concrete'),
    box('east_cat_cover_n', 13.0, 2.0, -5.0, 13.6, 3.1, -2.0, 'crate_metal'),
    box('east_cat_cover_s', 13.0, 2.0, 2.0, 13.6, 3.1, 5.0, 'crate_metal'),

    // 4 symmetrical structural concrete pillars
    box('pillar_nw', -10.0, 0, -9.0, -8.6, 7, -7.6, 'concrete'),
    box('pillar_ne', 8.6, 0, -9.0, 10.0, 7, -7.6, 'concrete'),
    box('pillar_sw', -10.0, 0, 7.6, -8.6, 7, 9.0, 'concrete'),
    box('pillar_se', 8.6, 0, 7.6, 10.0, 7, 9.0, 'concrete'),

    // Spawn shields & side cover crates
    box('wh_ct_shield', -3.5, 0, -11.5, 3.5, 2.2, -10.5, 'crate_metal'),
    box('wh_t_shield', -3.5, 0, 10.5, 3.5, 2.2, 11.5, 'crate_metal'),
    box('wh_side_crate_w', -9.5, 0, -1.5, -7.5, 1.4, 0.5, 'crate_wood'),
    box('wh_side_crate_e', 7.5, 0, -0.5, 9.5, 1.4, 1.5, 'crate_wood'),
    box('wh_corner_nw', -11.5, 0, -13.5, -9.8, 1.5, -12.0, 'crate_wood'),
    box('wh_corner_ne', 9.8, 0, -13.5, 11.5, 1.5, -12.0, 'crate_wood'),
    box('wh_corner_sw', -11.5, 0, 12.0, -9.8, 1.5, 13.5, 'crate_wood'),
    box('wh_corner_se', 9.8, 0, 12.0, 11.5, 1.5, 13.5, 'crate_wood'),

    // Spawn accent banners
    box('wh_ct_banner', -4.0, 0, -16.9, 4.0, 2.4, -16.6, 'accent_ct'),
    box('wh_t_banner', -4.0, 0, 16.6, 4.0, 2.4, 16.9, 'accent_t'),
  ],
  spawns: {
    ct: [
      spawn(-14.0, 0, -14.5, Math.PI),
      spawn(-7.0, 0, -14.8, Math.PI),
      spawn(-3.0, 0, -14.8, Math.PI),
      spawn(0.0, 0, -14.8, Math.PI),
      spawn(3.0, 0, -14.8, Math.PI),
      spawn(7.0, 0, -14.8, Math.PI),
      spawn(14.0, 0, -14.5, Math.PI),
      spawn(-6.0, 0, -12.8, Math.PI),
      spawn(0.0, 0, -13.0, Math.PI),
      spawn(6.0, 0, -12.8, Math.PI),
    ],
    t: [
      spawn(-14.0, 0, 14.5, 0),
      spawn(-7.0, 0, 14.8, 0),
      spawn(-3.0, 0, 14.8, 0),
      spawn(0.0, 0, 14.8, 0),
      spawn(3.0, 0, 14.8, 0),
      spawn(7.0, 0, 14.8, 0),
      spawn(14.0, 0, 14.5, 0),
      spawn(-6.0, 0, 12.8, 0),
      spawn(0.0, 0, 13.0, 0),
      spawn(6.0, 0, 12.8, 0),
    ],
    ffa: [
      spawn(0.0, 0, -14.8, Math.PI),
      spawn(0.0, 0, 14.8, 0),
      spawn(-14.0, 0, -14.5, Math.PI),
      spawn(14.0, 0, -14.5, Math.PI),
      spawn(-14.0, 0, 14.5, 0),
      spawn(14.0, 0, 14.5, 0),
      spawn(-15.2, 2.0, 0.0, -Math.PI / 2),
      spawn(15.2, 2.0, 0.0, Math.PI / 2),
      spawn(-15.2, 2.0, -5.5, -2.0),
      spawn(15.2, 2.0, 5.5, 1.1),
      spawn(-8.5, 0, -4.5, -0.8),
      spawn(8.5, 0, 4.5, 2.3),
      spawn(-8.5, 0, 4.5, -2.3),
      spawn(8.5, 0, -4.5, 0.8),
      spawn(-5.0, 0, 7.5, -0.5),
      spawn(5.0, 0, -7.5, 2.6),
    ],
  },
};

export const MAP_DUST2_BOMB: MapDef = buildDust2BombMap();

export const MAPS: Record<MapId, MapDef> = {
  mini_dust2: MAP_MINI_DUST2,
  mini_warehouse: MAP_MINI_WAREHOUSE,
  dust2_bomb: MAP_DUST2_BOMB,
};

export const MAP_LIST: readonly MapDef[] = [
  MAP_MINI_DUST2,
  MAP_MINI_WAREHOUSE,
  MAP_DUST2_BOMB,
];

export function isMapId(id: string): id is MapId {
  return id === 'mini_dust2' || id === 'mini_warehouse' || id === 'dust2_bomb';
}

export function getMap(id: MapId): MapDef {
  return MAPS[id];
}
