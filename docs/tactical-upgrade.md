# Mini-CS 战术爆破升级说明

> 在原有 TDM / FFA 代码之上**增量**增加「5v5 爆破模式（`bomb`）」与地图 `dust2_bomb`。
> 原有模式的数值、逻辑与测试全部保持不变（`shared/physics.ts`、`WEAPONS`、默认房间等均未改动）。
> 所有数值集中在 `shared/config.ts`，共享纯函数在 `shared/`，服务端权威在 `server/gameRoom.ts`。

## 1. 项目总纲（Prompt 1）

### 目录与职责

| 位置 | 内容 |
| --- | --- |
| `shared/config.ts` | 全部可调参数：`TACTICAL_WEAPONS`、`DAMAGE_MODEL`、`MATERIAL_PENETRATION`、`HITBOX_LAYOUT`、`MOVEMENT_CONFIG`、`ROUND_CONFIG`、`ECONOMY_CONFIG`、`BUY_ITEMS`、`VISUAL_CONFIG`、`HUD_CUSTOMIZATION_LIMITS`、`READABILITY_CHECKPOINTS` |
| `shared/combat.ts` | 伤害计算、后坐力轨道、6 部位命中盒、带材质穿透的射线检测 |
| `shared/movement.ts` | Source 风格移动（独立于旧 `shared/physics.ts`，仅 `bomb` 模式使用） |
| `shared/dust2BombMap.ts` | 沙 2 爆破地图（几何、可走区域、包点、出生点、战术点、室内灯、检查点） |
| `shared/maps.ts` | 地图注册表，新增 `dust2_bomb`；旧地图不动 |
| `shared/protocol.ts` | 新协议字段：`bomb` 房间信息、经济/护甲/动作进度、购买与调试消息、回合事件 |
| `server/gameRoom.ts` | `bomb` 分支：回合流程、经济、下包/拆包/爆炸、权威命中与后坐力 |
| `server/roomManager.ts` / `server/index.ts` | `bomb` 房间创建、`buy` / `debug_set` 消息路由 |
| `client/net.ts` | 预测器可切换 Source 物理、`buy()` / `sendDebugSet()` |
| `client/main.ts` | 画面/HUD 同步、本地后坐力恢复、死亡第一人称观战、击杀回放 |
| `client/controls.ts` | 互动键 `E`、`F3` 调试面板、触屏互动键 |
| `client/ui/buyMenu.ts` | 购买菜单（阶段/金钱/阵营过滤） |
| `client/ui/debugPanel.ts` | 武器数值实时调试面板（F3） |
| `client/ui/hud.ts` / `styles.css` | 新 HUD（金钱、护甲、炸弹状态、进度条、复活/观战提示、动态准星） |
| `client/ui/scoreboard.ts` | 自定义准星/缩放/透明度、计分板金钱与状态、暂停菜单外观设置 |
| `client/ui/lobby.ts` | 爆破模式房间创建与地图显示 |
| `client/ui/touchControls.ts` | 触屏互动按钮 |
| `client/engine/effects.ts` | 抛壳（重力、反弹、旋转） |
| `client/engine/mapBuilder.ts` | 室内暖色点光源 |
| `client/engine/sceneManager.ts` | 固定曝光与 CSS 对比度/饱和度 |

### 回合流程（`ROUND_CONFIG`）

```
热身 warmup 3s → 购买 buy 20s（冻结移动，可买） → 进行 live 115s
  └─ T 在包点按住 E 3.2s 下包 → planted 40s（炸弹倒计时）→ 爆炸 T 胜
  └─ CT 距炸弹 ≤2.4m 按住 E 拆包 10s（有钳 5s）→ CT 胜
  └─ live 超时 → CT 胜
  └─ 时间结束后 round_end 5s（结算/经济）→ 下一回合
先到 8 胜者获胜（roundsToWin=8），比赛结束 5s 后重置
```

- 5v5 两队：T（进攻/下包）与 CT（防守/拆包）。任一队空人时为「单人练习」，不会因对方无人自动结束回合。
- 每回合随机一名 T 携带 C4，死亡掉落，T 走近 1.3m 自动拾取。
- 爆包半径 8m，500 伤害线性衰减，无视护甲与出生保护。

### 经济（`ECONOMY_CONFIG`）

| 项 | 数值 |
| --- | --- |
| 初始 / 上限 | 800 / 16000 |
| 胜场 | +3250 |
| 连败补偿 | 1400 → 1900 → 2400 → 2900 → 3400 |
| T 下包奖励 | 胜 +300 / 负 +800 |
| 拆包奖励 | 拆包 CT +300 |
| 击杀奖励 | 步枪/手枪/雷 300，AWP 100，刀 1500 |

购买菜单（`BUY_ITEMS`，仅热身/购买阶段）：AK-47 2700（T）、M4A1 3100（CT）、AWP 4750、USP 200（CT）、沙鹰 700、防弹衣 650、拆弹钳 400（CT）。

### 胜利条件与测试

- 单元测试：`shared/combat.test.ts`、`shared/movement.test.ts`、`shared/dust2BombMap.test.ts`
- 服务端集成：`server/bomb.test.ts`（买枪经济、下包、拆包、爆炸、连败奖励、命中/护甲/后坐力、调试覆盖）
- 原有 `server/server.test.ts`、`shared/physics.test.ts`、`client/net.test.ts` 全部通过。

---

## 2. 炙热沙城 II 地图（Dust II / Prompt 2 升级版）

坐标以米为单位（1 m = 100 引擎单位）：`+x` 东（A 方向），`-x` 西（B 方向），`+z` 南（T 出生点），`-z` 北（CT 出生点）。边界 x[-40,40] / z[-30,36]，墙高 4.0 m、厚 1.0 m，隧道顶棚底部 4.0 m。

### 俯视示意图（上 = 北 = CT，下 = 南 = T）

```
                       [ CT 出生点 x -8..8, z -28..-20 ]
        CT→B 通道 (-24..-8, z -28..-24)          CT→A 通道 (8..24, z -28..-24)
              │ B Window 竖道 (-24..-20)                │ A 竖道 (20..24, z -24..-14)
 z=-18 ┌──────── B 点 (-38..-24, -18..-4) ─────────┐   ┌──────── A 点 (24..38, -18..-4) ─────────┐
       │  B 平台(-38..-33)  B 默认箱  B 车/箱        │   │  A 平台(33..38) A 默认箱  A 大箱         │
       │         B 包点 (-35..-25, -16..-6)          │   │        A 包点 (25..35, -16..-6)          │
 z=-14 │  └─ 下水道 (-26..-3, -14..-10) ─────┐       │   │  ct_to_a_v 入口 ┤ A 小入口 (x=24, z -14..-10)
 z=-12 │  └─ B 门 (-30..-16, -16..-12) ──┐   │       │   │  A 小 (14..24, -14..-10) ← Catwalk (10..14, -14..8)
 z=-6  │        │ Upper Tunnels (-16..-12, -16..25)  │   │       └─ 中路 (Mid) (-4..4, -6..14) 中门 (z -6.5..-5.5, 2m 缝)
 z=0   │        │ (下水道东连 CT 中路 x -12..-3)      │   │  A 小楼梯口 (4..10, 3..8) ──┘
 z=8   │        │                                   │   │  Xbox (-2..0, 6..8)
 z=14  │        │            T 中路 (Top Mid) (-3..3, 14..26)
 z=26  └ T→B 入口 (-16..-5, 25..29) [ T 出生点 (-5..5, 26..34) ]  A 大外场 (5..30, 26..30) ─┐
 z=30                                                  │ A 大 (Long A) (30..36, -4..30) 长门 (z 18..19, 3m 缝)
```

按 CS:GO Dust II 呼叫点组织：T 出生点、A 大外场（Outside Long）、长门（Long Doors）、A 大（Long A）、A 小（A Short / Catwalk）、A 点、A 平台；T 中路（Top Mid）、中路（Mid）、Xbox、中门（Mid Doors）、CT 中路、CT 出生点；B 洞（Outside Tunnels / Upper Tunnels）、B 门（B Doors）、下水道（Lower Tunnels，连 B 点与 CT 中路）、B Window 竖道、B 点、B 平台；CT→A / CT→B 连接通道。包点地面绘有 A/B 涂装标记（`site_mark_a` / `site_mark_b`，仅客户端视觉网格，不参与碰撞）。

### 可走区域坐标表（`DUST2_BOMB_WALKABLE_RECTS`）

| id | 名称 | x 范围 | z 范围 | 尺寸 (m) |
| --- | --- | --- | --- | --- |
| `t_spawn` | T 出生点 | -5..5 | 26..34 | 10 × 8 |
| `outside_long` | A 大外场 | 5..30 | 26..30 | 25 × 4 |
| `outside_tunnels` | T→B 通道入口 | -16..-5 | 25..29 | 11 × 4 |
| `top_mid` | T 中路 | -3..3 | 14..26 | 6 × 12 |
| `mid` | 中路 / Xbox | -4..4 | -6..14 | 8 × 20 |
| `ct_mid` | CT 中路 | -3..3 | -22..-6 | 6 × 16 |
| `long_a` | A 大 (Long A) | 30..36 | -4..30 | 6 × 34 |
| `catwalk_stairs` | A 小楼梯口 | 4..10 | 3..8 | 6 × 5 |
| `catwalk` | A 小走廊 (Catwalk) | 10..14 | -14..8 | 4 × 22 |
| `a_short` | A 小 (A Short) | 14..24 | -14..-10 | 10 × 4 |
| `a_site` | A 点 (A Site) | 24..38 | -18..-4 | 14 × 14 |
| `upper_tunnels` | B 通道 (Upper Tunnels) | -16..-12 | -16..25 | 4 × 41 |
| `b_doors` | B 门 (B Doors) | -30..-16 | -16..-12 | 14 × 4 |
| `lower_tunnels` | 下水道 (Lower Tunnels) | -26..-3 | -14..-10 | 23 × 4 |
| `b_site` | B 点 (B Site) | -38..-24 | -18..-4 | 14 × 14 |
| `ct_spawn` | CT 出生点 | -8..8 | -28..-20 | 16 × 8 |
| `ct_to_a_h` | CT→A 连接通道 | 8..24 | -28..-24 | 16 × 4 |
| `ct_to_a_v` | CT→A 竖通道 | 20..24 | -24..-14 | 4 × 10 |
| `ct_to_b_h` | CT→B 连接通道 | -24..-8 | -28..-24 | 16 × 4 |
| `ct_to_b_v` | CT→B 竖通道 (B Window) | -24..-20 | -24..-14 | 4 × 10 |

门/窄口：中门 2 m 缝（x -1..1，z -6.5..-5.5）、长门 3 m 缝（x 31.5..34.5，z 18..19）、B Window 2 m 缝（x -24.6..-24，z -16..-14）。

### 包点、连通性与路线

| 包点 | 中心 | 触发区 | 尺寸 | 入口 |
| --- | --- | --- | --- | --- |
| A | (31, 0, -11) | x 25..35, z -16..-6 | 10 × 10 m | A 大、A 小、CT 竖道 |
| B | (-31, 0, -11) | x -35..-25, z -16..-6 | 10 × 10 m | B 门、下水道、B Window 竖道 |

- A/B 中心直线距离 62 m（要求 60–70 m）；中路中心到两个包点边缘 25.3 m（要求 25–30 m）；T 出生点沿网格 BFS 到 A/B 的距离对称（差 ≤8 格，测试断言）。
- 起点→终点估算：T→中路 ≈12 m（≈5 s @2.5 m/s）；T→A 经外场+长门+A 大 ≈72 m（≈29 s）；T→B 经隧道+B 门 ≈75 m（≈30 s）；A⇄B 回防经 CT ≈80 m；中路→A 小/A 点入口 ≈25 m。
- 无死路：所有可走网格均 ≥2 个出口；A、B 各 3 个入口；CT 出生点分别经 `ct_to_a_h/v`、`ct_to_b_h/v` 回防（测试断言）。

### 出生点与战术点

- T：10 个（主排 5 个 z=30、x=-4..4 间距 2 m 朝北；备用 z=32）；CT：10 个（z=-25 / -23 朝南）；FFA：16 个全图分布；全部通过 `isPositionClear` 校验。
- 战术点（7 个）：`long_corner` A 大拐角 (35.2, 0, 0.5)、`a_platform` A 平台 (37, 1.2, -16.5)、`a_short_exit` A 小出口 (22, 0, -12)、`mid_doors` 中门 (0, 0, -4)、`xbox` Xbox (1.2, 0, 7)、`b_tunnel_exit` B 洞口 (-14, 0, 0)、`b_platform` B 平台 (-37, 1.2, -16.5)。
- 掩体：A/B 默认箱与金属箱（1.8 m，AWP 可穿透金属）、A/B 平台（1.2 m + 0.8/0.4 m 两级台阶 + 平台木箱）、A 小矮箱、长门前后木箱、中路 Xbox / 矮箱 / 金属箱、隧道木箱、外场木箱、出生点角落木箱。
- 视线校验（测试断言）：T 出生点看不到 A/B；中门缝可见但中路看不到 A/B；A 大看不到 A 小；B 洞深处看不到 B 点，B 门出口可见 B 点。
- 可读性检查点（`READABILITY_CHECKPOINTS`）：A 大入口 (33,1.6,22)、中门 (0,1.6,4)、B 洞出口 (-14,1.6,2)、A 小出口 (20,1.6,-12)、A 平台 (35,2.8,-16.5)。

## 3. 枪械逻辑（Prompt 3）

### WeaponData / 有效数值入口

`getEffectiveWeapon(weaponId, mode)`：`bomb` 模式合并 `TACTICAL_WEAPONS`，其他模式返回旧 `WEAPONS`（有调试覆盖时叠加覆盖值）。旧默认值（如 AWP `scopeFov=25`）未改；爆破模式 AWP 使用 `TACTICAL_WEAPONS.awp.scopeFov = 40`。

### 完整 CS:GO 枪械库（34 把枪 + 6 种投掷物 + 28 款刀皮）

`shared/weapons.ts` 的 `WEAPONS` / `PRIMARY_WEAPONS` / `SECONDARY_WEAPONS` 现包含全部 CS:GO 枪械，全部可在爆破购买菜单购买、并可在任意模式使用（TDM/FFA 仍用旧 `WEAPONS` 数值）：

| 分类 | 武器（id） | 价格 |
| --- | --- | --- |
| 手枪 (10) | Glock-18 `glock18`、P2000 `p2000`、USP-S `usp`、Dual Berettas `dual_berettas`、P250 `p250`、Five-SeveN `five_seven`、Tec-9 `tec9`、CZ75-Auto `cz75`、Desert Eagle `deagle`、R8 Revolver `r8_revolver` | $200–700 |
| 冲锋枪 (7) | MP9、MAC-10、MP7、MP5-SD、UMP-45、P90、PP-Bizon | $1050–2350 |
| 步枪/狙击 (11) | Galil AR、FAMAS、AK-47、M4A4、M4A1-S、SSG 08、SG 553、AUG、AWP、G3SG1、SCAR-20 | $1700–5000 |
| 霰弹枪 (4) | Nova、XM1014、MAG-7、Sawed-Off | $1050–2000 |
| 机枪 (2) | M249、Negev | $1700–5200 |
| 投掷物 (6) | 高爆手雷 `he`、闪光弹 `flash`、烟雾弹 `smoke`、燃烧瓶 `molotov`(T)、燃烧弹 `incendiary`(CT)、诱饵弹 `decoy` | $50–600 |
| 装备 | 防弹衣 $650、拆弹器 $400 (CT) | — |
| 刀皮 (28) | 19 种 CS:GO 刀型（爪子刀/蝴蝶刀/M9/刺刀/折叠刀/穿肠刀/猎杀者/廓尔喀/弯刀/暗影双匕/鲍伊/熊刀/折刀/短剑/求生/流浪者/骷髅/系绳/经典）配渐变、多普勒、屠夫、表面淬火、深红之网、虎牙、红宝石、大理石渐变等涂装 | $400–1800 |

- 队伍限制：AK/Galil/SG553/G3SG1/Glock/Tec-9/MAC-10/Sawed-Off/Molotov 仅 T；M4A4/M4A1-S/AUG/SCAR-20/FAMAS/P2000/USP/Five-SeveN/MP9/MAG-7/Incendiary/拆弹器仅 CT；其余通用。
- 爆破模式初始副武器：T = Glock-18，CT = USP-S（`getBombDefaultLoadoutForTeam`）；TDM/FFA 旧默认（AK/Deagle、M4/USP）不变。
- `TACTICAL_WEAPONS`：原有 AK/M4/AWP/USP/Deagle 逐项保留，其余枪械依据 `WEAPONS` 表按武器类别自动生成 3 段距离衰减、前 10 发固定后坐弹道、随机后坐包络、连射散布与穿透参数。
- 投掷物栏位：4=HE、5=Flash、6=Smoke、7=Molotov(T)/Incendiary(CT)、8=Decoy；数字键 1–8 或滚轮切换，HUD 武器栏 8 格。
  - 烟雾弹：4 m 半径烟雾 14 s，服务端子弹射线在烟雾球面被拦截，客户端渲染半透明烟团。
  - 燃烧瓶/燃烧弹：3.4 m 半径火区 7 s，每 0.25 s 造成 8 点无视护甲伤害（不伤队友，可烧自己）。
  - 诱饵弹：小型声响/视觉爆发，无伤害。
- 刀皮：`KNIFE_SKINS` 定义刀型/涂装/价格；购买后写入快照 `knifeSkin`，只改变第一人称匕首外观（模型按刀型与涂装颜色生成），不影响伤害/移速，阵亡不丢失，整场重置时恢复默认。
- 购买菜单在 `BUY_ITEMS` 中按分类（`BUY_CATEGORY_ORDER`）分组：手枪 / 冲锋枪 / 步枪 / 狙击枪 / 霰弹枪 / 机枪 / 投掷物 / 装备 / 刀皮。

### 三把主武器参数（`TACTICAL_WEAPONS`）

### 伤害公式

```
部位倍率: head 4.0 / chest 1.0 / abdomen 1.0 / legs 0.75 / arms 0.9       (DAMAGE_MODEL)
距离倍率: 取所在距离段 mult
穿透保留: 穿过可穿透掩体后逐层相乘 (crate_wood 0.65 / crate_metal 0.45)
raw = damage × 部位 × 距离 × 穿透保留 × 爆头?   （爆头已在部位倍率内）
护甲: 吸收 raw × 50%，上限为剩余护甲值；护甲耐久按吸收量 1:1 扣除
hpDamage = raw - 实际吸收
```

参考值：AK 近距无甲爆头 144（≈143），胸部 36；AK 远距胸部 28.08；M4 近胸 33、远胸 26.4；AWP 远距带甲胸 210×0.96×0.5 = 100.8 ≥ 100 一枪。

### 后坐力与散布

- 前 10 发固定弹道（`AK_PATTERN` 合计 20.0°，`M4_PATTERN` 合计 19.2°，首发均为 1.5°），第 11 发起在 `recoilRandom` 包络内随机（俯仰 1.6–2.6° / 横摆 ±0.6°）。
- 停火 0.35 s 内恢复 70% 累计后坐（`stepRecoilRecovery`，线性窗口，增量式不重复扣减）。
- 散布 = 基础 + 移动 + 空中 + 连射 bloom（`spreadPerShot`，`spreadDecayPerSec` 衰减，上限 0.09），下蹲/开镜有乘数；首发 0 散布。
- 服务端在射击时施加后坐到准星（俯仰/偏航）并通过 `shot` 事件下发 `recoilPitch/recoilYaw`；客户端 `controls.applyRecoil` + 本地恢复镜像。
- 换弹可被切枪/开火打断（`bomb` 模式开火取消换弹）。

### 调试面板（F3）

可实时修改 AK/M4/AWP 的伤害、射速、爆头倍率、换弹时间（未来可扩展弹匣），通过 `debug_set` 同步到服务端，`setWeaponDebugOverride` 同时作用于本地与服务端；重置按钮恢复 `shared/config.ts` 默认值。

### 表现

抛壳（重力、反弹、旋转）、弹孔、枪口火焰、音效沿用 `client/engine/effects.ts` 并在爆破模式追加弹壳。动态准星大小随散布变化，可在暂停菜单自定义颜色/大小/间距。

---

## 4. 物理逻辑（Prompt 4）

### 移动状态机

```
        ┌──────────── 落地 ─────────────┐
        ▼                               │
  ┌──────────┐  jump  ┌────────┐       │
  │ Ground   │───────▶│  Air   │───────┘
  │ 摩擦+加速 │        │ 空加速 │  落地冲击 ≥4.5 m/s
  └────┬─────┘        │ 30 cap │  → 0.2–0.4s 减速(×0.6)
       │              └────────┘
       │ crouch/stand (0.12s 平滑过渡, 顶头时禁止起立)
       ▼
  ┌──────────┐   hits wall    ┌────────────┐
  │ Crouch   │────────────────▶│ Wall Slide │ (X/Z 分轴滑动)
  └──────────┘                 └────────────┘
       │ 前方障碍 ≤0.45m
       ▼
  ┌──────────┐
  │ Step-Up  │ (逐级 0.15m 三级台阶，落地保持 onGround)
  └──────────┘
```

实现：`shared/movement.ts` 的 `stepSourcePhysics`（纯函数，按 1/60 s 子步长确定性推进，客户端预测与服务端一致）。旧 `shared/physics.ts` 完全未动，TDM/FFA 仍走旧物理。

### 参数表（`MOVEMENT_CONFIG`）

| 参数 | 值 | 说明 |
| --- | --- | --- |
| `maxSpeed` | 2.5 m/s | 250 u/s |
| `crouchSpeed` / `walkSpeed` | 0.85 / 1.3 m/s | 蹲行 / 静步 |
| `accelerate` / `friction` / `stopSpeed` | 5.5 / 5.2 / 0.1 | 地面加速与摩擦 |
| `airAccelerate` / `airSpeedCap` | 12 / 0.3 | 空中加速，wishSpeed 上限 0.3（防无限加速） |
| `gravity` / `jumpSpeed` | 8.0 / 3.01 m/s | 跳跃高度 ≈0.566 m（≈57 u） |
| `playerRadius` / `standHeight` / `crouchHeight` | 0.4 / 1.8 / 1.2 m | 胶囊半径 40 cm、站高 180、蹲高 120 |
| `eyeHeight` / `eyeCrouchHeight` | 1.58 / 1.0 m | 站立/蹲下眼高 |
| `crouchTransitionSec` | 0.12 s | 平滑下蹲/起立；头顶有障碍时禁止起立 |
| `stepHeight` | 0.45 m | 自动上台阶 ≤45 cm（≤45° 斜坡/台阶） |
| 落地惩罚 | 冲击 4.5–9.0 m/s → 0.2–0.4 s，移速 ×0.6 | `landingSlowMult` |
| `hitShakeIntensity` | 0.16 | 受击镜头抖动，不打断移动 |

### 命中盒与穿透（`HITBOX_LAYOUT` / `getPartHitboxes`）

| 部位 | 站立高度范围（m，相对脚底） | 半宽 | 优先级 |
| --- | --- | --- | --- |
| 头 head | 1.48–1.80 | 0.18 | 最高 |
| 胸 chest | 1.116–1.48 | 0.36 | 2 |
| 腹 abdomen | 0.756–1.116 | 0.36 | 3 |
| 腿 legs | 0.0–0.756 | 0.32 | 4（最低） |
| 左/右臂 arm_l / arm_r | 0.9–1.512 两侧 ±0.36..±0.50 | 0.14 | 与躯干同级时优先躯干 |

蹲下时整体高度按 1.2/1.8 缩放（头中心约 1.1 m）。子弹不穿透玩家（命中最近部位即停）。

材质穿透（`MATERIAL_PENETRATION`）：

| 材质 | 可穿透 | 最大厚度（AWP 200 威力） | 伤害保留 |
| --- | --- | --- | --- |
| `crate_wood` 木板 | 是 | 0.06 m 基准（AWP 0.20 m） | 0.65 |
| `crate_metal` 薄金属 | 是 | 0.12 m 基准 | 0.45 |
| 其他（砖/混凝土/沙地等） | 否 | — | — |

### 测试场景（自动化等价场景）

Prompt 4 要求的测试场景（直道 + 三级台阶 + 可跳箱子 + 可穿透木板）没有单独做一个可视化关卡，而是由单元测试覆盖同样的几何：`shared/movement.test.ts` 中「直道加速/摩擦」「walk/crouch 速度」「跳高 ≈0.57 m」「空中加速上限」「三级 0.15 m 台阶」「墙体滑动」「高台落地减速 0.2–0.4 s」「低顶棚下蹲」「`shared/combat.test.ts` 木板/金属掩体穿透（AWP 可穿木板，AK 不能穿较厚金属，实墙阻挡）」。爆破地图内也放置了 1.2m/1.8m 掩体与台阶（A/B 平台两级 0.4/0.8m）用于实战验证。

---

## 5. 画面显示（Prompt 5）

### 光照与后处理参数（`VISUAL_CONFIG`）

| 项 | 值 |
| --- | --- |
| 曝光 | 固定手动 `exposure = 1.0`（无自动曝光） |
| 主光（太阳） | `#fff5e8`（≈5500K），强度 1.9，方向 (0.45, 0.8, 0.4)（仰角 ≈53°） |
| 天空 / 雾 | 天空 `#9fb8cc`；距离雾 `#c9c2b4`，near 48 m / far 120 m（不遮头部高度目标） |
| 半球光 | 天 `#fff2dc` / 地 `#c9b089`，强度 1.25 |
| 补光 | `#c6e0f8`，强度 0.5 |
| 室内灯 | 点光 `#ffb870`，强度 6.0，距离 14 m，高度 3.2 m（A 小、B 洞、下水道共 6 盏） |
| 调色 | `contrast(1.06) saturate(0.94)`（对比略升、饱和略降） |
| 抗锯齿 | `antialias: true`；`pixelRatioCap: 2` |
| 禁用的特效 | 无运动模糊、无景深、无色差、无镜头光晕（CSS 滤镜仅对比度/饱和度） |
| 背景/敌人 | 暖灰沙色环境 + 冷深色敌方轮廓；地面低噪点；可穿透材质（木箱/薄金属）与实心墙材质区分 |

以上参数集中在 `shared/config.ts` 的 `VISUAL_CONFIG`；`sceneManager.ts` 在加载 `dust2_bomb` 时应用曝光与调色，`mapBuilder.ts` 构建室内点光。

### HUD 布局

```
┌──────────────────────────────────────────────────────────────┐
│         [回合 3/8] [计时/炸弹 40.0s] [CT 2 : 1 T]  （顶部中）  │
│  [击杀信息]                                      [阶段提示]   │
│                                                              │
│                         + (动态准星)                          │
│                    （炸弹已安放 / 倒计时脉冲提示）              │
│                    （下包/拆包进度条）                         │
│                                                              │
│  [HP 100] [护甲 100]                                [30 / 90]  │
│  [金钱 $800]   （左下）                              （右下）   │
└──────────────────────────────────────────────────────────────┘
  Tab 计分板：阵营 / 名字 / K / D / A / 金钱 / 存活状态
  死亡后第一人称观战：自动切到存活队友，左键/空格切换目标，头顶徽标显示当前视角
  击杀回放：本地记录最近 3 s 位置与朝向（33 ms 采样），自己阵亡时回放并跳过观战
  **B 键购买弹窗**：局内按 B 弹出全屏购买菜单（按分类分组展示全部枪械/道具/装备/刀皮），显示金钱与购买倒计时；热身与购买阶段可点击购买，其余阶段按钮禁用；再按 B / Esc / 点遮罩关闭并自动重新锁定鼠标。购买由服务端校验（阵营/金钱/已拥有）。F3 为武器数值调试面板。
```

- 准星与 HUD 外观可在暂停菜单调整：准星颜色、大小（4–24）、间距（0–18）、HUD 缩放（0.8–1.2）、透明度（0.4–1.0），保存在 `localStorage`。
- 动态准星间距 = 自定义间距 + 当前散布 × 320；实时反映移动/连射/下蹲/开镜。
- 受击方向指示、队友雷达、击杀信息、低血量提示沿用原 HUD。
- 触屏：新增「互动」按住按钮（下包/拆包/拾取）。

### 可读性检查清单（5 点，`READABILITY_CHECKPOINTS`）

在 `a_long_entrance`、`mid_doors`、`b_tunnel_exit`、`catwalk`、`a_platform` 五个点位检查：

1. 1.58 m 眼高下，20 m 内敌方轮廓与暖灰背景对比清晰；准星颜色（默认 `#5cff9a`）在沙色/阴影下都可见。
2. 阴影/室内（B 洞、下水道、A 小）亮度足够辨认掩体边缘，不出现纯黑区域。
3. 距离雾在 48 m 内不影响目标与掩体辨认，不覆盖头部高度。
4. 弹孔、弹壳、枪口火焰不遮挡准星中心；无镜头光晕/景深/运动模糊干扰瞄准。
5. HUD 文字/数字（HP、护甲、弹药、金钱、倒计时、炸弹状态）在 720p–4K 下尺寸可读，可调缩放与透明度，不遮挡准星区域。

---

## 已知取舍 / 未做项

- AWP 基础伤害沿用 210 以保证「带甲胸部一枪」；新枪械数值为 CS:GO 近似值（尤其霰弹枪用单发高伤害近似多弹丸，未实现逐颗弹丸）。
- 炙热沙城 II 按 CS:GO Dust II 呼叫点与拓扑在 AABB 网格上重建，未导入 Valve 原始模型/贴图（版权资源），仍为沙色方块 + 程序化贴图风格；斜坡用台阶/平台近似（≤0.45 m 自动上台阶）。
- 烟雾只拦截子弹射线，不遮挡玩家视野（无体积烟雾视线遮挡）；燃烧弹/诱饵弹为简化实现（诱饵弹不模拟假枪声）。
- 刀皮仅第一人称可见，第三人称模型仍显示默认匕首；每把刀型挑选 1–3 个代表涂装（共 28 款），非完整 19×30 涂装矩阵。
- 击杀回放仅记录本地玩家 3 s 位置与朝向；助攻未统计；旧 TDM/FFA 仍走旧 `shared/physics.ts`。
- 单人/空队练习模式不会自动结算回合；需要手动下包/拆包或等待超时。
