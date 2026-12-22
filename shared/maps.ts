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
  | 'terracotta'
  | 'plaster'
  | 'stone_arch'
  | 'site_floor';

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

export interface MapZoneAABB {
  min: Vec3;
  max: Vec3;
}

export interface BombSiteZone {
  id: 'A' | 'B';
  name: string;
  center: Vec3;
  min: Vec3;
  max: Vec3;
  radius: number;
}

export interface MapCallout {
  name: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export type MapId =
  | 'mini_dust2'
  | 'mini_warehouse'
  | 'mini_inferno'
  | 'mini_awp_arena';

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
  bombSites?: BombSiteZone[];
  buyZones?: {
    ct: MapZoneAABB;
    t: MapZoneAABB;
  };
  callouts?: MapCallout[];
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
    box('a_site_platform', 16, 0, -22, 26, 1.6, -11, 'site_floor'),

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
  bombSites: [
    {
      id: 'A',
      name: 'A 包点',
      center: { x: 20.5, y: 1.6, z: -13.8 },
      min: { x: 16.0, y: 1.4, z: -22.0 },
      max: { x: 26.0, y: 4.0, z: -11.0 },
      radius: 5.0,
    },
    {
      id: 'B',
      name: 'B 包点',
      center: { x: -19.5, y: 0, z: -14.0 },
      min: { x: -26.0, y: -0.1, z: -22.0 },
      max: { x: -13.0, y: 2.8, z: -8.0 },
      radius: 5.5,
    },
  ],
  buyZones: {
    ct: {
      min: { x: -17.0, y: -0.2, z: -27.0 },
      max: { x: 17.0, y: 4.5, z: -19.0 },
    },
    t: {
      min: { x: -17.0, y: -0.2, z: 19.0 },
      max: { x: 17.0, y: 4.5, z: 27.0 },
    },
  },
  callouts: [
    { name: 'CT 出生点', minX: -16, maxX: 16, minZ: -27, maxZ: -19 },
    { name: 'T 出生点', minX: -16, maxX: 16, minZ: 19, maxZ: 27 },
    { name: 'A 点', minX: 16, maxX: 27, minZ: -25, maxZ: -10 },
    { name: 'A 小道', minX: 10, maxX: 16, minZ: -16, maxZ: -6 },
    { name: 'A 大', minX: 11, maxX: 27, minZ: -10, maxZ: 19 },
    { name: '中门', minX: -9, maxX: 9, minZ: -18, maxZ: -7 },
    { name: '中路', minX: -9, maxX: 9, minZ: -7, maxZ: 19 },
    { name: 'B 点', minX: -27, maxX: -11, minZ: -27, maxZ: -3.5 },
    { name: 'B 洞', minX: -27, maxX: -11, minZ: -3.5, maxZ: 16 },
  ],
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
  bombSites: [
    {
      id: 'A',
      name: 'A 包点',
      center: { x: 9.2, y: 0, z: -3.5 },
      min: { x: 6.0, y: -0.1, z: -7.2 },
      max: { x: 12.8, y: 2.5, z: 2.0 },
      radius: 4.5,
    },
    {
      id: 'B',
      name: 'B 包点',
      center: { x: -9.2, y: 0, z: 3.5 },
      min: { x: -12.8, y: -0.1, z: -2.0 },
      max: { x: -6.0, y: 2.5, z: 7.2 },
      radius: 4.5,
    },
  ],
  buyZones: {
    ct: {
      min: { x: -16.8, y: -0.2, z: -16.8 },
      max: { x: 16.8, y: 4.5, z: -11.6 },
    },
    t: {
      min: { x: -16.8, y: -0.2, z: 11.6 },
      max: { x: 16.8, y: 4.5, z: 16.8 },
    },
  },
  callouts: [
    { name: 'CT 出生点', minX: -17, maxX: 17, minZ: -17, maxZ: -11.5 },
    { name: 'T 出生点', minX: -17, maxX: 17, minZ: 11.5, maxZ: 17 },
    { name: '西高架', minX: -17, maxX: -12.5, minZ: -11, maxZ: 11 },
    { name: '东高架', minX: 12.5, maxX: 17, minZ: -11, maxZ: 11 },
    { name: 'A 包点', minX: 6, maxX: 12.5, minZ: -7.5, maxZ: 3 },
    { name: 'B 包点', minX: -12.5, maxX: -6, minZ: -3, maxZ: 7.5 },
    { name: '中央集装箱', minX: -6, maxX: 6, minZ: -11.5, maxZ: 11.5 },
  ],
};

export const MAP_MINI_INFERNO: MapDef = {
  id: 'mini_inferno',
  name: '迷你小镇 Mini Inferno',
  description: '地中海风情爆破小镇：经典香蕉道与 B 点喷泉、中路拱门、二楼阳台走廊与 A 点庭院。',
  bounds: {
    minX: -27,
    maxX: 27,
    minY: 0,
    maxY: 14,
    minZ: -27,
    maxZ: 27,
  },
  skyColor: '#84bde6',
  fogColor: '#e2d2bc',
  fogNear: 26,
  fogFar: 80,
  ambientColor: '#fff5e6',
  sunColor: '#ffdfb0',
  sunDir: { x: 0.42, y: 0.84, z: 0.34 },
  boxes: [
    // Ground cobble courtyard
    box('ground', -27, -1, -27, 27, 0, 27, 'sand_ground'),

    // Outer village perimeter walls (6m high plaster + terracotta cap)
    box('wall_north', -27, 0, -27, 27, 6, -26, 'plaster'),
    box('wall_south', -27, 0, 26, 27, 6, 27, 'plaster'),
    box('wall_west', -27, 0, -26, -26, 6, 26, 'plaster'),
    box('wall_east', 26, 0, -26, 27, 6, 26, 'plaster'),

    // CT Spawn stone arch gateway (North, z in [-19, -17.5])
    box('ct_arch_w', -10, 0, -19, -3.5, 4.8, -17.5, 'stone_arch'),
    box('ct_arch_e', 3.5, 0, -19, 10, 4.8, -17.5, 'stone_arch'),
    box('ct_arch_lintel', -3.5, 3.8, -19, 3.5, 5.2, -17.5, 'stone_arch'),
    box('ct_accent_banner', -4.0, 0, -25.9, 4.0, 2.2, -25.5, 'accent_ct'),
    box('t_accent_banner', -4.0, 0, 25.5, 4.0, 2.2, 25.9, 'accent_t'),

    // West lane divider separating Banana / B-Site from Mid (x in [-10.5, -8.5])
    box('inf_west_north', -10.5, 0, -17.5, -8.5, 5.2, -7.5, 'plaster'),
    box('inf_west_mid', -10.5, 0, -2.5, -8.5, 5.2, 14.5, 'plaster'),

    // East lane divider separating Mid from A-Site / Apartments (x in [8.5, 10.5])
    box('inf_east_north', 8.5, 0, -17.5, 10.5, 5.2, -10.5, 'plaster'),
    box('inf_east_mid', 8.5, 0, -4.5, 10.5, 5.2, 14.5, 'plaster'),

    // Classic Banana corridor (West, x in [-26, -10.5], z in [-2, 14.5])
    box('banana_west_bulge', -26, 0, 1.5, -22.5, 4.6, 12.0, 'brick'),
    box('banana_roof_overhang', -26, 4.4, 2.0, -21.0, 5.1, 11.5, 'terracotta'),
    box('banana_car_cover', -20.0, 0, 1.0, -17.4, 1.35, 3.8, 'crate_metal'),
    box('banana_half_wall', -15.5, 0, 6.5, -12.0, 1.35, 8.2, 'stone_arch'),
    box('banana_sandbags', -21.5, 0, -2.2, -19.2, 1.25, -0.5, 'sandstone'),
    box('banana_entry_pillar', -15.0, 0, 12.5, -13.2, 3.8, 14.2, 'stone_arch'),

    // B-Site courtyard (NW, x in [-26, -10.5], z in [-26, -3])
    box('b_site_deck', -22.5, 0, -17.5, -13.5, 0.12, -9.0, 'site_floor'),
    // Iconic Inferno B-Site central fountain
    box('b_fountain_base', -19.2, 0.12, -14.8, -16.2, 1.05, -11.8, 'stone_arch'),
    box('b_fountain_pillar', -18.2, 1.05, -13.8, -17.2, 2.5, -12.8, 'stone_arch'),
    box('b_site_coffin_crate', -24.8, 0, -22.0, -22.5, 1.65, -19.5, 'crate_wood'),
    box('b_site_newbox', -14.8, 0.12, -16.8, -13.5, 1.75, -15.2, 'crate_wood'),
    box('b_site_first_orange', -22.4, 0.12, -11.2, -20.8, 1.55, -9.4, 'accent_t'),

    // Mid lane (x in [-8.5, 8.5]) with iconic Mid Arch & Boiler cover
    box('mid_arch_pillar_w', -8.5, 0, -9.5, -4.5, 4.8, -8.0, 'stone_arch'),
    box('mid_arch_pillar_e', 4.5, 0, -9.5, 8.5, 4.8, -8.0, 'stone_arch'),
    box('mid_arch_lintel', -4.5, 3.8, -9.5, 4.5, 5.2, -8.0, 'terracotta'),
    box('mid_cart_crate', -1.8, 0, 1.5, 1.8, 1.45, 3.8, 'crate_wood'),
    box('mid_side_planter_w', -7.2, 0, 8.5, -4.8, 1.25, 10.5, 'brick'),
    box('mid_side_planter_e', 4.8, 0, 5.5, 7.2, 1.25, 7.5, 'brick'),

    // A-Site courtyard (NE, x in [10.5, 26], z in [-26, -7])
    box('a_site_deck', 13.5, 0, -18.5, 22.0, 0.12, -11.0, 'site_floor'),
    box('a_site_crate_quad', 16.5, 0.12, -16.0, 19.2, 1.75, -13.5, 'crate_wood'),
    box('a_site_crate_small', 19.2, 0.12, -15.2, 20.6, 1.05, -13.8, 'crate_metal'),
    box('a_site_graveyard_wall', 23.2, 0, -21.5, 25.5, 1.5, -18.0, 'plaster'),

    // Apartments / 2nd-floor Balcony Corridor (East, y = 1.6m, 0.4m stepped stairs on both ends)
    box('apt_balcony_deck', 20.5, 0, -6.5, 25.8, 1.6, 6.5, 'terracotta'),
    // South stairs from T-Apartments (climbing North z: 9.5 -> 6.5)
    box('apt_s_step_1', 21.0, 0, 8.5, 25.8, 0.4, 9.5, 'concrete'),
    box('apt_s_step_2', 21.0, 0, 7.5, 25.8, 0.8, 8.5, 'concrete'),
    box('apt_s_step_3', 21.0, 0, 6.5, 25.8, 1.2, 7.5, 'concrete'),
    // North stairs into A-Site (climbing South z: -9.5 -> -6.5)
    box('apt_n_step_1', 21.0, 0, -9.5, 25.8, 0.4, -8.5, 'concrete'),
    box('apt_n_step_2', 21.0, 0, -8.5, 25.8, 0.8, -7.5, 'concrete'),
    box('apt_n_step_3', 21.0, 0, -7.5, 25.8, 1.2, -6.5, 'concrete'),
    // Balcony railings & cover (with central jump-down gap z in [-1.5, 1.5])
    box('apt_rail_n', 20.5, 1.6, -6.2, 21.0, 2.55, -1.8, 'plaster'),
    box('apt_rail_s', 20.5, 1.6, 1.8, 21.0, 2.55, 6.2, 'plaster'),
    box('apt_roof_canopy', 20.5, 4.4, -5.0, 26.0, 5.0, 5.0, 'terracotta'),

    // A-Short / Pit ground cover west of Apartments
    box('a_pit_crate', 12.5, 0, 1.0, 15.0, 1.45, 3.5, 'crate_wood'),
    box('a_short_wall', 14.5, 0, -4.5, 17.5, 1.35, -3.0, 'brick'),

    // T-Spawn courtyard decorative fountain/planter cover
    box('t_courtyard_cover_w', -7.5, 0, 18.0, -5.0, 1.35, 19.5, 'stone_arch'),
    box('t_courtyard_cover_e', 5.0, 0, 18.0, 7.5, 1.35, 19.5, 'stone_arch'),
  ],
  spawns: {
    ct: [
      spawn(-8.0, 0, -23.5, Math.PI),
      spawn(-4.0, 0, -23.5, Math.PI),
      spawn(0.0, 0, -23.5, Math.PI),
      spawn(4.0, 0, -23.5, Math.PI),
      spawn(8.0, 0, -23.5, Math.PI),
      spawn(-12.0, 0, -22.5, Math.PI),
      spawn(-2.0, 0, -21.2, Math.PI),
      spawn(2.0, 0, -21.2, Math.PI),
      spawn(12.0, 0, -22.5, Math.PI),
      spawn(16.0, 0, -23.0, Math.PI),
    ],
    t: [
      spawn(-8.0, 0, 23.5, 0),
      spawn(-4.0, 0, 23.5, 0),
      spawn(0.0, 0, 23.5, 0),
      spawn(4.0, 0, 23.5, 0),
      spawn(8.0, 0, 23.5, 0),
      spawn(-12.0, 0, 22.0, 0),
      spawn(-2.0, 0, 21.0, 0),
      spawn(2.0, 0, 21.0, 0),
      spawn(12.0, 0, 22.0, 0),
      spawn(16.5, 0, 21.5, 0),
    ],
    ffa: [
      spawn(0.0, 0, -23.5, Math.PI),
      spawn(0.0, 0, 23.5, 0),
      spawn(-20.5, 0.12, -16.2, -2.2),
      spawn(-15.5, 0.12, -10.8, 0.8),
      spawn(-18.5, 0, -5.5, 0),
      spawn(-16.0, 0, 4.0, 0),
      spawn(-18.0, 0, 11.5, 0),
      spawn(-4.0, 0, -14.0, -1.5),
      spawn(4.0, 0, -4.0, 1.2),
      spawn(0.0, 0, 10.0, 0),
      spawn(15.0, 0.12, -12.2, -0.7),
      spawn(21.0, 0.12, -17.0, 2.3),
      spawn(23.5, 1.6, 0.0, Math.PI / 2),
      spawn(23.5, 1.6, -4.5, Math.PI / 2),
      spawn(15.5, 0, 8.5, 0),
      spawn(16.5, 0, -0.5, 0.4),
    ],
  },
  bombSites: [
    {
      id: 'A',
      name: 'A 包点',
      center: { x: 17.8, y: 0.12, z: -14.8 },
      min: { x: 13.5, y: 0.0, z: -18.5 },
      max: { x: 22.0, y: 2.8, z: -11.0 },
      radius: 4.8,
    },
    {
      id: 'B',
      name: 'B 包点',
      center: { x: -18.0, y: 0.12, z: -13.2 },
      min: { x: -22.5, y: 0.0, z: -17.5 },
      max: { x: -13.5, y: 2.8, z: -9.0 },
      radius: 4.8,
    },
  ],
  buyZones: {
    ct: {
      min: { x: -18.0, y: -0.2, z: -26.0 },
      max: { x: 18.0, y: 4.5, z: -19.2 },
    },
    t: {
      min: { x: -18.0, y: -0.2, z: 19.2 },
      max: { x: 18.0, y: 4.5, z: 26.0 },
    },
  },
  callouts: [
    { name: 'CT 出生点', minX: -18, maxX: 18, minZ: -26, maxZ: -19 },
    { name: 'T 出生点', minX: -18, maxX: 18, minZ: 19, maxZ: 26 },
    { name: 'B 包点', minX: -26, maxX: -10.5, minZ: -26, maxZ: -4 },
    { name: '香蕉道', minX: -26, maxX: -10.5, minZ: -4, maxZ: 16 },
    { name: '中路', minX: -8.5, maxX: 8.5, minZ: -17.5, maxZ: 18 },
    { name: 'A 二楼阳台', minX: 20, maxX: 26, minZ: -10, maxZ: 10 },
    { name: 'A 包点', minX: 10.5, maxX: 26, minZ: -26, maxZ: -9.5 },
  ],
};

export const MAP_MINI_AWP_ARENA: MapDef = {
  id: 'mini_awp_arena',
  name: '迷你狙击广场 Mini AWP Arena',
  description: '经典对称狙击竞技场：中央高架天桥与穿底通道、对称阶梯、两侧狙击掩体墙与木箱。',
  bounds: {
    minX: -24,
    maxX: 24,
    minY: 0,
    maxY: 14,
    minZ: -18,
    maxZ: 18,
  },
  skyColor: '#7eb6df',
  fogColor: '#d4be9e',
  fogNear: 24,
  fogFar: 74,
  ambientColor: '#fff2de',
  sunColor: '#ffe0a8',
  sunDir: { x: 0.35, y: 0.86, z: 0.36 },
  boxes: [
    // Sand arena ground
    box('ground', -24, -1, -18, 24, 0, 18, 'sand_ground'),

    // Outer perimeter walls (6.5m high)
    box('wall_north', -24, 0, -18, 24, 6.5, -17, 'sandstone'),
    box('wall_south', -24, 0, 17, 24, 6.5, 18, 'sandstone'),
    box('wall_west', -24, 0, -17, -23, 6.5, 17, 'sandstone'),
    box('wall_east', 23, 0, -17, 24, 6.5, 17, 'sandstone'),

    // Central Elevated Sniper Overpass (y = 2.4m) with 2.05m walkable underpass in center (x in [-4, 4])
    box('bridge_deck_top', -10.0, 2.05, -2.5, 10.0, 2.4, 2.5, 'stone_arch'),
    box('bridge_pier_w', -10.0, 0, -2.5, -4.0, 2.05, 2.5, 'sandstone'),
    box('bridge_pier_e', 4.0, 0, -2.5, 10.0, 2.05, 2.5, 'sandstone'),

    // West symmetrical stairs onto bridge (5 risers of 0.4m -> 2.4m deck)
    box('bridge_w_step_1', -15.0, 0, -2.5, -14.0, 0.4, 2.5, 'concrete'),
    box('bridge_w_step_2', -14.0, 0, -2.5, -13.0, 0.8, 2.5, 'concrete'),
    box('bridge_w_step_3', -13.0, 0, -2.5, -12.0, 1.2, 2.5, 'concrete'),
    box('bridge_w_step_4', -12.0, 0, -2.5, -11.0, 1.6, 2.5, 'concrete'),
    box('bridge_w_step_5', -11.0, 0, -2.5, -10.0, 2.0, 2.5, 'concrete'),

    // East symmetrical stairs onto bridge (5 risers of 0.4m -> 2.4m deck)
    box('bridge_e_step_1', 14.0, 0, -2.5, 15.0, 0.4, 2.5, 'concrete'),
    box('bridge_e_step_2', 13.0, 0, -2.5, 14.0, 0.8, 2.5, 'concrete'),
    box('bridge_e_step_3', 12.0, 0, -2.5, 13.0, 1.2, 2.5, 'concrete'),
    box('bridge_e_step_4', 11.0, 0, -2.5, 12.0, 1.6, 2.5, 'concrete'),
    box('bridge_e_step_5', 10.0, 0, -2.5, 11.0, 2.0, 2.5, 'concrete'),

    // Sniper cover blocks on top of the bridge
    box('bridge_cover_w', -6.5, 2.4, -1.2, -4.5, 3.7, 1.2, 'crate_wood'),
    box('bridge_cover_e', 4.5, 2.4, -1.2, 6.5, 3.7, 1.2, 'crate_wood'),

    // Symmetrical North (CT) & South (T) sniper peek walls
    box('ct_mid_wall', -3.2, 0, -10.2, 3.2, 2.6, -9.2, 'sandstone'),
    box('t_mid_wall', -3.2, 0, 9.2, 3.2, 2.6, 10.2, 'sandstone'),
    box('ct_wing_wall_w', -14.5, 0, -10.5, -9.5, 2.8, -9.5, 'brick'),
    box('ct_wing_wall_e', 9.5, 0, -10.5, 14.5, 2.8, -9.5, 'brick'),
    box('t_wing_wall_w', -14.5, 0, 9.5, -9.5, 2.8, 10.5, 'brick'),
    box('t_wing_wall_e', 9.5, 0, 9.5, 14.5, 2.8, 10.5, 'brick'),

    // Symmetrical tactical low crates for crouch/stand peeking
    box('awp_crate_nw', -7.2, 0, -6.8, -5.2, 1.45, -5.0, 'crate_wood'),
    box('awp_crate_ne', 5.2, 0, -6.8, 7.2, 1.45, -5.0, 'crate_wood'),
    box('awp_crate_sw', -7.2, 0, 5.0, -5.2, 1.45, 6.8, 'crate_wood'),
    box('awp_crate_se', 5.2, 0, 5.0, 7.2, 1.45, 6.8, 'crate_wood'),

    // Outer flank pillars & low cover
    box('flank_pillar_nw', -20.0, 0, -7.5, -18.2, 3.6, -5.7, 'stone_arch'),
    box('flank_pillar_ne', 18.2, 0, -7.5, 20.0, 3.6, -5.7, 'stone_arch'),
    box('flank_pillar_sw', -20.0, 0, 5.7, -18.2, 3.6, 7.5, 'stone_arch'),
    box('flank_pillar_se', 18.2, 0, 5.7, 20.0, 3.6, 7.5, 'stone_arch'),

    // East (A) & West (B) bombsite floor pads
    box('site_a_pad', 16.5, 0, -3.5, 22.0, 0.12, 3.5, 'site_floor'),
    box('site_b_pad', -22.0, 0, -3.5, -16.5, 0.12, 3.5, 'site_floor'),
    box('site_a_crate', 18.8, 0.12, -1.0, 20.6, 1.5, 1.0, 'crate_metal'),
    box('site_b_crate', -20.6, 0.12, -1.0, -18.8, 1.5, 1.0, 'crate_metal'),

    // Spawn accent banners
    box('awp_ct_banner', -5.0, 0, -16.9, 5.0, 2.4, -16.5, 'accent_ct'),
    box('awp_t_banner', -5.0, 0, 16.5, 5.0, 2.4, 16.9, 'accent_t'),
  ],
  spawns: {
    ct: [
      spawn(-16.0, 0, -14.5, Math.PI),
      spawn(-11.0, 0, -14.5, Math.PI),
      spawn(-6.0, 0, -14.5, Math.PI),
      spawn(-2.0, 0, -14.5, Math.PI),
      spawn(2.0, 0, -14.5, Math.PI),
      spawn(6.0, 0, -14.5, Math.PI),
      spawn(11.0, 0, -14.5, Math.PI),
      spawn(16.0, 0, -14.5, Math.PI),
      spawn(-19.5, 0, -13.0, Math.PI),
      spawn(19.5, 0, -13.0, Math.PI),
    ],
    t: [
      spawn(-16.0, 0, 14.5, 0),
      spawn(-11.0, 0, 14.5, 0),
      spawn(-6.0, 0, 14.5, 0),
      spawn(-2.0, 0, 14.5, 0),
      spawn(2.0, 0, 14.5, 0),
      spawn(6.0, 0, 14.5, 0),
      spawn(11.0, 0, 14.5, 0),
      spawn(16.0, 0, 14.5, 0),
      spawn(-19.5, 0, 13.0, 0),
      spawn(19.5, 0, 13.0, 0),
    ],
    ffa: [
      spawn(0.0, 0, -14.5, Math.PI),
      spawn(0.0, 0, 14.5, 0),
      spawn(-16.0, 0, -14.5, Math.PI),
      spawn(16.0, 0, -14.5, Math.PI),
      spawn(-16.0, 0, 14.5, 0),
      spawn(16.0, 0, 14.5, 0),
      spawn(0.0, 2.4, 0.0, 0),
      spawn(-8.2, 2.4, 0.0, -Math.PI / 2),
      spawn(8.2, 2.4, 0.0, Math.PI / 2),
      spawn(0.0, 0, 0.0, Math.PI),
      spawn(-17.4, 0.12, -2.2, -1.2),
      spawn(17.4, 0.12, 2.2, 1.9),
      spawn(-11.5, 0, -6.5, -0.6),
      spawn(11.5, 0, 6.5, 2.5),
      spawn(-11.5, 0, 6.5, -2.5),
      spawn(11.5, 0, -6.5, 0.6),
    ],
  },
  bombSites: [
    {
      id: 'A',
      name: 'A 包点',
      center: { x: 19.2, y: 0.12, z: 0 },
      min: { x: 16.5, y: 0.0, z: -3.5 },
      max: { x: 22.0, y: 2.5, z: 3.5 },
      radius: 4.0,
    },
    {
      id: 'B',
      name: 'B 包点',
      center: { x: -19.2, y: 0.12, z: 0 },
      min: { x: -22.0, y: 0.0, z: -3.5 },
      max: { x: -16.5, y: 2.5, z: 3.5 },
      radius: 4.0,
    },
  ],
  buyZones: {
    ct: {
      min: { x: -22.0, y: -0.2, z: -16.8 },
      max: { x: 22.0, y: 4.5, z: -11.2 },
    },
    t: {
      min: { x: -22.0, y: -0.2, z: 11.2 },
      max: { x: 22.0, y: 4.5, z: 16.8 },
    },
  },
  callouts: [
    { name: 'CT 狙击台', minX: -23, maxX: 23, minZ: -17, maxZ: -10.5 },
    { name: 'T 狙击台', minX: -23, maxX: 23, minZ: 10.5, maxZ: 17 },
    { name: '中央天桥', minX: -15, maxX: 15, minZ: -3, maxZ: 3 },
    { name: 'A 侧翼', minX: 15, maxX: 23, minZ: -10.5, maxZ: 10.5 },
    { name: 'B 侧翼', minX: -23, maxX: -15, minZ: -10.5, maxZ: 10.5 },
  ],
};

export const MAPS: Record<MapId, MapDef> = {
  mini_dust2: MAP_MINI_DUST2,
  mini_warehouse: MAP_MINI_WAREHOUSE,
  mini_inferno: MAP_MINI_INFERNO,
  mini_awp_arena: MAP_MINI_AWP_ARENA,
};

export const MAP_LIST: readonly MapDef[] = [
  MAP_MINI_DUST2,
  MAP_MINI_WAREHOUSE,
  MAP_MINI_INFERNO,
  MAP_MINI_AWP_ARENA,
];

export function isMapId(id: string): id is MapId {
  return (
    id === 'mini_dust2' ||
    id === 'mini_warehouse' ||
    id === 'mini_inferno' ||
    id === 'mini_awp_arena'
  );
}

export function getMap(id: MapId): MapDef {
  return MAPS[id];
}

export function getCalloutAt(map: MapDef, pos: Vec3): string | null {
  if (!map.callouts) return null;
  for (let i = 0; i < map.callouts.length; i++) {
    const c = map.callouts[i];
    if (pos.x >= c.minX && pos.x <= c.maxX && pos.z >= c.minZ && pos.z <= c.maxZ) {
      return c.name;
    }
  }
  return null;
}

export function getBombSiteAt(map: MapDef, pos: Vec3): BombSiteZone | null {
  if (!map.bombSites) return null;
  for (let i = 0; i < map.bombSites.length; i++) {
    const s = map.bombSites[i];
    if (
      pos.x >= s.min.x &&
      pos.x <= s.max.x &&
      pos.y >= s.min.y - 0.5 &&
      pos.y <= s.max.y + 0.5 &&
      pos.z >= s.min.z &&
      pos.z <= s.max.z
    ) {
      return s;
    }
  }
  return null;
}

export function isInBuyZone(map: MapDef, team: 'ct' | 't', pos: Vec3): boolean {
  const zone = map.buyZones?.[team];
  if (!zone) return true;
  return (
    pos.x >= zone.min.x &&
    pos.x <= zone.max.x &&
    pos.y >= zone.min.y &&
    pos.y <= zone.max.y &&
    pos.z >= zone.min.z &&
    pos.z <= zone.max.z
  );
}
