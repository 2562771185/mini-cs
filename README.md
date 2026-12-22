# Mini-CS LAN

一款基于 **Three.js + WebSocket + TypeScript** 的局域网 H5 3D 第一人称射击游戏（CS 风格），支持同一 Wi-Fi / 局域网下的**桌面键鼠**与**手机/平板横屏双指/多指触控**跨端真人联机对战。**100% 本地离线运行**，零外部 CDN / 贴图 / 音频依赖，无 AI 机器人。

## 实机预览

### 桌面端 — 迷你小镇 (`mini_inferno` · A 包点地标与 3D 烟雾弹)
![Mini Inferno A 包点与 3D 烟雾弹实机画面](docs/screenshots/inferno-smoke.png)

### 桌面端 — 迷你沙漠 (`mini_dust2` · TDM 团队死斗)
![Mini Dust2 桌面实机画面](docs/screenshots/dust2-fps.png)

### 桌面端 — 迷你仓库 (`mini_warehouse` · FFA 个人混战)
![Mini Warehouse 桌面实机画面](docs/screenshots/warehouse-ffa.png)

### 移动端横屏 — 经典爆破 C4 模式 (`mini_dust2` · 844×390)
![移动端横屏经典爆破 C4 模式实机画面](docs/screenshots/mobile-defuse.png)

### 移动端横屏 — 双指 / 多指触控 (`mini_dust2` · 844×390)
![移动端横屏触控实机画面](docs/screenshots/mobile-dust2-fps.png)

---

## 核心特性

- **100% 离线局域网即开即玩**：单 Node.js 进程同时托管前端静态页面（`dist/`）、WebSocket 联机通道（`/ws`）、局域网 IP 查询（`/api/info`）与本地战绩榜接口（`/api/stats`）；大厅内置**纯离线二维码**，手机隔空扫码直连。
- **4 大玩法模式 + 武器规则预设 + 预置示范房**：
  - **经典爆破（Defuse / C4）**：默认房 `Dust2 经典爆破 (C4)`（MR8 先赢 8 回合），含 15s 购买期与 `$800–$16000` CS 经济商店、A/B 双包点 3D 地面标线、C4 掉落拾取 / 按住 `E` 安放（3.2s）与拆除（5.0s）及阵亡观战队友。
  - **团队死斗（TDM）**：默认房 `小镇 团队死斗 (TDM)`（`mini_inferno`），CT vs T，关闭友伤，随时加入开打。
  - **军备竞赛（GunGame）**：默认房 `迷你仓库 军备竞赛 (GunGame)`，10 级武器阶梯击杀自动晋级，最终战术刀绝杀获胜。
  - **个人混战（FFA）**与**武器规则预设**：建房/房主控制台支持自由组合「全武器 / 仅 AWP 狙击 / 仅手枪 / 纯刀战」。
- **4 张战术 3D 地图**：
  - **迷你沙漠 (`mini_dust2`)**：56×56m 经典三路沙漠地图，含中门、A 大高台、短道、B 洞与 A/B 双包点。
  - **迷你仓库 (`mini_warehouse`)**：36×36m 对称快节奏工业仓库，含中央集装箱群与两侧高架走廊。
  - **迷你小镇 (`mini_inferno`)**：54×54m 地中海风情爆破小镇，含香蕉道、B 点喷泉、中路拱门、二楼阳台走廊与 A 点庭院。
  - **迷你狙击广场 (`mini_awp_arena`)**：48×36m 对称狙击对枪竞技场，含中央高架天桥与穿底通道。
- **7 槽位 14 款 CS 武器装备 + 护甲压枪系统**：
  - `1` 主武器：**AK-47**、**M4A1-S**、**MP5-SD**（高移速低跑打扩散）、**P90**（50 发高射速）、**Nova**（8 弹片泵动霰弹）、**XM1014**（6 弹片连发霰弹）、**AWP**（开镜一枪身体致死）
  - `2` 副武器：**USP-S**、**Desert Eagle**
  - `3` 近战：**战术刀**
  - `4–6` 投掷物：**高爆手雷（HE）**、**闪光弹（Flash）**、**烟雾弹（Smoke，4.5m 体积烟雾持续 15s 遮挡视线）**
  - `7` **C4 炸药包**（爆破模式 T 阵营携包者专用）
  - 支持**防弹衣（`$650`）与防弹衣+头盔（`$1000`）**穿甲减伤，以及**确定性可控压枪弹道曲线**（如 AK-47 经典 7 字压枪）。
- **局域网社交与进阶体验**：
  - 局域网本地持久化**累计战绩榜**（`data/stats.json`，击杀/K/D/爆头率/胜场）。
  - **战术无线电**（`Z` + `1–7` 快捷播报与雷达信标）、**观战模式**（`spec` 自由切视角）、**房主管理**（踢人/局中切图切模式切预设）、**枪械检视**（`F` 翻转动画）与**连杀播报**（双杀至五杀 ACE）。
- **桌面键鼠 + 移动端横屏双指/多指触控 + 陀螺仪 + 自定义布局**：
  - 桌面端 Pointer Lock 键鼠操作、动态扩散准星、AWP 狙击镜、实时旋转战术雷达与受击方向指示。
  - 移动端自动识别触控设备，提供左下浮动摇杆（内圈静步/外圈奔跑）、右半屏滑瞄、**右侧边射边瞄主开火键**、左侧副开火键、弧形功能键、情境安包/拆包键、**横屏陀螺仪微调瞄准**与**可视化自定义按键位置/大小/透明度编辑器**。
- **权威同步与纯程序化视听**：
  - Node.js 60Hz 权威物理与战斗模拟 + 20Hz 状态快照广播；客户端输入预测纠偏 + 远端快照插值。
  - 全程序化 Canvas2D 漫反射/凹凸贴图、低多边形角色/武器/体积烟雾/闪烁 C4 模型、纯 Web Audio API 实时合成全套枪声、C4 嘀嘀倒计时、连杀和弦与耳鸣音效。

---

## 快速开始

环境要求：**Node.js >= 18**

### 1. 克隆并一键启动（推荐用于局域网联机）

```bash
git clone https://github.com/2562771185/mini-cs.git
cd mini-cs
npm install
npm run build && npm start
```

服务默认监听 `0.0.0.0:3000`（可通过 `PORT=8080 npm start` 自定义端口）。

### 2. 开发模式（前后端热重载）

分别在两个终端运行：

```bash
# 终端 1：启动权威游戏服务器（3000 端口）
npm run dev:server

# 终端 2：启动 Vite 前端开发服务器（5173 端口，自动代理 /api 与 /ws 到 3000）
npm run dev:client
```

### 3. 类型检查与测试

```bash
npm run typecheck
npm test
```

---

## 局域网联机指南

1. 房主电脑执行 `npm run build && npm start`。
2. 启动后终端会打印本机局域网地址，例如：
   ```text
   http://192.168.1.23:3000
   ```
   房主也可先在浏览器打开 `http://localhost:3000`，大厅顶部「局域网联机地址」栏会自动列出局域网地址并提供 **一键复制** 按钮。
3. 同一局域网 / Wi-Fi 下的好友使用桌面浏览器（Chrome / Edge / Firefox）或**手机/平板浏览器（iOS Safari / Android Chrome，推荐横屏）**打开该地址，填写昵称后加入默认房间或自建房间即可跨端联机对战。
4. 移动端进入房间后将自动启用横屏触控界面，也可在暂停菜单手动切换「触控操作：自动 / 开启 / 关闭」，或在地址后追加 `?touch=1` 强制开启。
5. 若好友无法访问，请检查房主防火墙是否放行 `3000` 端口（TCP），并确认路由器未开启访客 Wi-Fi 的客户端隔离（AP Isolation）。

---

## 公网持久化部署（Oracle Cloud Free Tier / VPS）

本项目内置多阶段 `Dockerfile`（基于 `node:22-alpine`，原生兼容 Oracle Cloud **ARM64 Ampere A1** 与 **AMD64 Micro**）、`docker-compose.yml`、Caddy 自动 HTTPS 反代与 `systemd` 模板，适合直接长期部署在公网 VPS 与异地好友随时开黑。

> **提示**：局域网和公网裸 IP（HTTP）均可正常游玩；若绑定域名启用 **HTTPS/WSS**，还可同步解锁手机端 **陀螺仪微调瞄准（DeviceOrientationEvent）** 与 **一键复制剪贴板**（浏览器安全上下文限制）。

### 1. Oracle Cloud 防火墙放行（必看避坑）

在 Oracle Cloud Ubuntu 实例上部署时，必须同时放行 **控制台安全列表** 和 **实例内部 `iptables`**（Oracle 官方 Ubuntu 镜像默认自带拦截流量的 `iptables REJECT` 规则，仅配置云控制台或 UFW 仍会无法访问）：

1. **云控制台（VCN → Security Lists → Ingress Rules）**：添加入站规则，放行源 CIDR `0.0.0.0/0` 的 TCP 端口：
   - 裸 IP 启动：放行 `3000`
   - 绑定域名 + Caddy HTTPS：放行 `80` 和 `443`
2. **SSH 登录 VPS 放行系统 `iptables` 并持久化**：
   ```bash
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 3000 -j ACCEPT
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
   sudo netfilter-persistent save
   ```
   > 若提示未找到 `netfilter-persistent`，可先执行 `sudo apt-get update && sudo apt-get install -y iptables-persistent` 再保存。

### 2. 方案 A：Docker Compose 一键持久化部署（推荐）

确保服务器已安装 Docker 与 Docker Compose 插件后：

```bash
git clone https://github.com/2562771185/mini-cs.git
cd mini-cs
mkdir -p data
```

> 若使用 `root` 用户创建 `data/` 目录，请先执行 `chown -R 1000:1000 data`，确保容器内非 root `node` 用户（UID `1000`）拥有战绩文件写入权限。

#### 方式 1：裸公网 IP 直接启动（无需域名）

```bash
PUBLIC_URL=http://<你的VPS公网IP>:3000 docker compose up -d --build
```

启动后访问 `http://<你的VPS公网IP>:3000` 即可开战，大厅会自动置顶公网分享地址与二维码。检查健康状态：

```bash
curl http://127.0.0.1:3000/api/health
```

#### 方式 2：绑定域名 + Caddy 自动 HTTPS / WSS（推荐）

先将域名的 `A` 记录解析到 VPS 公网 IP，再启用内置的 `https` profile 启动：

```bash
DOMAIN=cs.example.com PUBLIC_URL=https://cs.example.com docker compose --profile https up -d --build
```

Caddy（配置见 [`deploy/Caddyfile`](deploy/Caddyfile)）会自动申请与续期 Let's Encrypt 证书，并将 `https://cs.example.com` 与 `wss://cs.example.com/ws` 反向代理至 `mini-cs:3000`。

#### 战绩持久化备份与无损更新

累计战绩通过卷挂载持久化在宿主机 `./data/stats.json`，容器收到 `SIGTERM` 停止时也会同步落盘，不会丢战绩：

```bash
# 无损拉取新版本并重建容器（裸 IP 模式）
git pull && PUBLIC_URL=http://<你的VPS公网IP>:3000 docker compose up -d --build

# 如启用了 Caddy HTTPS 模式
git pull && DOMAIN=cs.example.com PUBLIC_URL=https://cs.example.com docker compose --profile https up -d --build

# 手动备份战绩数据
cp data/stats.json "data/stats.backup.$(date +%F).json"
```

### 3. 方案 B：无 Docker 直接使用 `systemd` 常驻运行

若偏好在 VPS 上直接安装 Node.js >= 20 运行，可使用 [`deploy/mini-cs.service`](deploy/mini-cs.service)：

```bash
sudo git clone https://github.com/2562771185/mini-cs.git /opt/mini-cs
sudo chown -R ubuntu:ubuntu /opt/mini-cs
cd /opt/mini-cs && npm ci && npm run build && mkdir -p data
sudo cp deploy/mini-cs.service /etc/systemd/system/mini-cs.service
sudo systemctl daemon-reload && sudo systemctl enable --now mini-cs
sudo systemctl status mini-cs
```

### 4. 方案 C：免 VPS 一行命令临时公网联机

若只需偶尔和异地好友临时开黑，在本机先执行 `npm run build && npm start` 后，任选以下一条命令即可立即获得公网 HTTPS/WSS 链接（直接发给好友或在大厅扫码加入）：

- **Cloudflare Quick Tunnel**（免注册、零配置）：
  ```bash
  cloudflared tunnel --url http://127.0.0.1:3000
  ```
- **Tailscale Funnel**（适合已有 Tailscale 账号，自动提供固定 HTTPS 域名）：
  ```bash
  tailscale funnel 3000
  ```

---

## 操作说明

### 桌面键鼠键位表

| 按键 | 功能 |
| :--- | :--- |
| `W` / `A` / `S` / `D` | 前后左右移动 |
| `鼠标移动` | 视角瞄准（点击画面锁定指针） |
| `鼠标左键` | 开火 / 挥刀 / 投掷手雷 |
| `鼠标右键` | AWP 开镜 / 关镜切换 |
| `Space` | 跳跃 |
| `Ctrl` 或 `C` | 蹲下（降低弹道散布与身位） |
| `Shift` | 静步慢走（无脚步声） |
| `R` | 换弹 |
| `E`（按住） | 爆破模式安放 / 拆除 C4 |
| `F` | 检视当前武器动画 |
| `1` - `7` / `滚轮` | 切换武器与装备（1主 2副 3刀 4高爆 5闪光 6烟雾 7C4） |
| `Q` | 快速切回上一把武器 |
| `B` | 爆破购买期打开商店 / 其他模式打开换装菜单 |
| `Z` + `1` - `7` | 打开战术无线电快捷指令面板并发送信号 |
| `Tab` | 按住查看实时记分板与房主管理 |
| `T` 或 `Enter` | 打开局内聊天输入框 |
| `左键/右键/Space`（观战） | 观战模式切换观战目标 |
| `Esc` | 解锁鼠标 / 打开暂停、房主管理与灵敏度/音量设置菜单 |

### 移动端横屏双指 / 多指触控说明

| 触控区域 / 按键 | 功能 |
| :--- | :--- |
| 左下虚拟摇杆 | 360° 连续模拟移动（内圈静步慢走，外圈全速奔跑，松手自动归中） |
| 右半屏滑动区 | 拖动瞄准视角（支持叠加**横屏陀螺仪微调瞄准**，AWP 开镜自动降敏） |
| 右侧主开火键 | 按住开火；**按住开火同时拖动手指可一边连射一边跟枪瞄准**（双指核心手感） |
| 左侧副开火键 | 位于左摇杆上方偏左，适合三指 / 四指爪式左食指开火 + 右拇指瞄准 |
| 右侧功能键组 | `开镜`（持 AWP 高亮）、`换弹`、`跳跃`、`蹲下`（点击切换并高亮） |
| 情境 `装包/拆包` 键 | 爆破模式下进入包点或靠近 C4 时自动显现，按住执行安包/拆包 |
| 底部 1–7 武器栏 | 直接点击槽位切换主武器 / 副武器 / 战术刀 / 高爆 / 闪光 / 烟雾 / C4 |
| 顶部快捷栏 | 一键打开 `菜单`、`商店`（爆破购买期）、`战绩`、`无线电`、`聊天`、`检视` 与 `全屏` |
| 自定义按键布局 | 在设置菜单点击「自定义按键布局」，可视化拖动调整各按键位置、大小与透明度 |

---

## 技术栈与目录结构

- **前端**：TypeScript、Three.js、Canvas2D 程序化纹理、Web Audio API、Vite
- **服务端**：Node.js 原生 HTTP、`ws` WebSocket、60Hz 权威物理与战斗循环
- **共享层与测试**：前后端复用纯函数确定性物理/射线/协议定义、Vitest 单元与端到端集成测试

```text
mini-cs/
├── shared/                 # 前后端共享协议、武器参数、地图几何、确定性物理与单测
│   ├── protocol.ts         # 联机消息、快照、烟雾、C4、无线电与战绩类型契约
│   ├── weapons.ts          # 7 槽位 14 款武器装备、护甲穿甲公式、压枪曲线与预设
│   ├── maps.ts             # mini_dust2 / mini_warehouse / mini_inferno / mini_awp_arena
│   ├── physics.ts          # 玩家移动/阶梯/碰撞、射线命中盒、手雷反弹与烟雾视线检测
│   └── physics.test.ts     # 物理、4 张地图出生点/包点/购买区与武器单元测试
├── server/                 # Node.js HTTP/WS 权威服务器
│   ├── index.ts            # 静态托管、/api/health、/api/info、/api/stats 与 /ws 入口
│   ├── roomManager.ts      # 大厅、3 个预置示范房、观战、房主踢人与改房管理
│   ├── gameRoom.ts         # 60Hz 爆破/TDM/FFA/军备竞赛权威模拟与 20Hz 快照广播
│   ├── statsStore.ts       # 本地 JSON 局域网战绩持久化与排行榜聚合
│   └── *.test.ts           # 真实 WebSocket 集成测试与战绩存储单测
├── client/                 # 浏览器客户端
│   ├── main.ts             # 主循环、爆破商店、观战/Killcam、陀螺仪与模块整合入口
│   ├── net.ts              # WS 客户端、输入预测纠偏、远端插值与 /api/stats 拉取
│   ├── controls.ts         # Pointer Lock 键鼠与移动触控双模控制器（含无线电/检视/装拆包）
│   ├── gyro.ts             # 手机横屏 DeviceOrientationEvent 陀螺仪微调瞄准
│   ├── audio.ts            # 纯 Web Audio API 程序化音效引擎
│   ├── engine/             # Three.js 纹理、4 图场景、包点地标、体积烟雾、3D C4 与枪模
│   └── ui/                 # 大厅/离线二维码/战绩榜、FPS HUD、买枪商店、触控与布局编辑器
├── deploy/                 # 公网部署模板（Caddyfile 自动 HTTPS 与 systemd 服务配置）
├── Dockerfile              # 多阶段生产镜像（node:22-alpine，兼容 ARM64 / AMD64）
├── docker-compose.yml      # 一键持久化部署编排（含可选 Caddy HTTPS profile）
├── docs/screenshots/       # 实机预览截图
├── index.html              # 前端入口页
├── tsconfig.json           # TypeScript 严格配置
└── vite.config.ts          # Vite 构建与开发代理配置
```

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
