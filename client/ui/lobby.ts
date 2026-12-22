import { MAPS, MAP_LIST } from '../../shared/maps';
import type { MapId } from '../../shared/maps';
import type {
  GameMode,
  Loadout,
  RoomSummary,
  ServerInfoResponse,
  Team,
} from '../../shared/protocol';
import {
  DEFAULT_LOADOUT,
  PRIMARY_WEAPONS,
  SECONDARY_WEAPONS,
  WEAPONS,
  isPrimaryWeapon,
  isSecondaryWeapon,
} from '../../shared/weapons';
import type {
  PrimaryWeaponId,
  SecondaryWeaponId,
  WeaponId,
} from '../../shared/weapons';

export interface CreateRoomParams {
  name: string;
  mapId: MapId;
  mode: GameMode;
  maxPlayers: number;
  scoreLimit: number;
  timeLimitSec: number;
  playerName: string;
}

export interface JoinRoomParams {
  roomId: string;
  playerName: string;
  team?: Team;
}

export interface LobbyCallbacks {
  onNicknameChange?: (name: string) => void;
  onSelectLoadout?: (loadout: Loadout) => void;
  onRefreshRooms?: () => void;
  onCreateRoom?: (params: CreateRoomParams) => void;
  onJoinRoom?: (params: JoinRoomParams) => void;
}

export interface WeaponStatBars {
  damagePct: number;
  rpmPct: number;
  accuracyPct: number;
  damageVal: number;
  headDamageVal: number;
  rpmVal: number;
}

const STORAGE_NICKNAME_KEY = 'minics_nickname';
const STORAGE_LOADOUT_KEY = 'minics_loadout';

const WEAPON_DISPLAY_NAMES: Partial<Record<WeaponId, string>> = {
  ak47: 'AK-47',
  m4a1: 'M4A1-S',
  awp: 'AWP',
  usp: 'USP-S',
  deagle: 'Deagle',
  knife: '战术刀',
  he: '高爆雷',
  flash: '闪光弹',
  smoke: '烟雾弹',
  molotov: '燃烧瓶',
  incendiary: '燃烧弹',
  decoy: '诱饵弹',
};

const WEAPON_SHORT_LABELS: Partial<Record<WeaponId, string>> = {
  ak47: 'AK-47',
  m4a1: 'M4A1-S',
  awp: 'AWP',
  usp: 'USP-S',
  deagle: 'Deagle',
  knife: '战术刀',
  he: '高爆雷',
  flash: '闪光弹',
  smoke: '烟雾弹',
  molotov: '燃烧瓶',
  incendiary: '燃烧弹',
  decoy: '诱饵弹',
};

const WEAPON_ROLE_TAGS: Partial<Record<PrimaryWeaponId | SecondaryWeaponId, string>> = {
  ak47: '30发 · 步枪',
  m4a1: '30发 · 消音',
  awp: '5发 · 狙击',
  usp: '12发 · 消音',
  deagle: '7发 · 重型',
  glock18: '20发 · 手枪',
  p2000: '13发 · 手枪',
  dual_berettas: '30发 · 双持',
  p250: '13发 · 手枪',
  five_seven: '20发 · 手枪',
  tec9: '24发 · 手枪',
  cz75: '12发 · 全自动',
  r8_revolver: '8发 · 左轮',
  mp9: '30发 · 冲锋枪',
  mac10: '30发 · 冲锋枪',
  mp7: '30发 · 冲锋枪',
  mp5sd: '30发 · 消音',
  ump45: '25发 · 冲锋枪',
  p90: '50发 · 冲锋枪',
  bizon: '64发 · 冲锋枪',
  m4a4: '30发 · 步枪',
  galil: '35发 · 步枪',
  famas: '25发 · 步枪',
  sg553: '30发 · 步枪',
  aug: '30发 · 步枪',
  ssg08: '10发 · 狙击',
  g3sg1: '20发 · 连狙',
  scar20: '20发 · 连狙',
  nova: '8发 · 霰弹枪',
  xm1014: '7发 · 霰弹枪',
  mag7: '5发 · 霰弹枪',
  sawedoff: '7发 · 霰弹枪',
  m249: '100发 · 机枪',
  negev: '150发 · 机枪',
};

const CONTROLS_LEGEND: ReadonlyArray<{ key: string; desc: string }> = [
  { key: 'WASD', desc: '移动' },
  { key: 'Shift', desc: '静步' },
  { key: 'Ctrl', desc: '蹲下' },
  { key: 'Space', desc: '跳跃' },
  { key: '左键', desc: '射击' },
  { key: '右键', desc: 'AWP开镜' },
  { key: 'R', desc: '换弹' },
  { key: '1-8', desc: '切枪 / 刀 / 投掷物' },
  { key: 'B', desc: '购买菜单 / 换装备' },
  { key: 'Tab', desc: '记分板' },
  { key: 'T', desc: '聊天' },
  { key: 'Esc', desc: '菜单/设置' },
];

const TOUCH_CONTROLS_LEGEND: ReadonlyArray<{ key: string; desc: string }> = [
  { key: '左摇杆', desc: '移动 / 内圈静步' },
  { key: '右屏滑', desc: '视角瞄准转向' },
  { key: '右开火', desc: '按住拖动边射边瞄' },
  { key: '左开火', desc: '三/四指左侧开火' },
  { key: '弧形键', desc: '开镜 / 换弹 / 跳 / 蹲' },
  { key: '武器栏', desc: '点按 1-8 切枪/刀/投雷' },
  { key: '顶部栏', desc: '菜单 / 战绩 / 聊天 / 全屏' },
  { key: '横屏', desc: '推荐横屏游玩最佳手感' },
];

export function getWeaponDisplayName(id: WeaponId): string {
  return WEAPON_DISPLAY_NAMES[id] ?? WEAPONS[id]?.name ?? id;
}

export function getWeaponShortLabel(id: WeaponId): string {
  return WEAPON_SHORT_LABELS[id] ?? WEAPONS[id]?.shortName ?? id;
}

const MAP_SHORT_NAMES: Record<MapId, string> = {
  mini_dust2: '迷你沙漠',
  mini_warehouse: '迷你仓库',
  dust2_bomb: '炙热沙城 II',
};

export function getMapShortName(mapId: MapId): string {
  return MAP_SHORT_NAMES[mapId] ?? MAPS[mapId].name;
}

export function getWeaponStatBars(id: WeaponId): WeaponStatBars {
  const w = WEAPONS[id];
  const damagePct = Math.max(8, Math.min(100, Math.round((w.damage / 115) * 100)));
  const rpmPct = Math.max(8, Math.min(100, Math.round((w.fireRateRpm / 700) * 100)));
  const effectiveSpread =
    w.canScope && w.scopeSpreadMult !== undefined
      ? w.baseSpread * w.scopeSpreadMult
      : w.baseSpread;
  const accuracyPct = Math.max(15, Math.min(99, Math.round(100 - effectiveSpread * 4000)));
  return {
    damagePct,
    rpmPct,
    accuracyPct,
    damageVal: w.damage,
    headDamageVal: w.headDamage,
    rpmVal: w.fireRateRpm,
  };
}

export function formatMatchTime(seconds: number): string {
  const clamped = Math.max(0, Math.ceil(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand on non-HTTPS LAN origins
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function createWeaponCardElement(
  weaponId: PrimaryWeaponId | SecondaryWeaponId,
  selected: boolean,
  testId: string,
  onClick: () => void,
): HTMLButtonElement {
  const stats = getWeaponStatBars(weaponId);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = selected ? 'weapon-card selected' : 'weapon-card';
  btn.dataset.testid = testId;
  btn.dataset.weaponId = weaponId;
  btn.title = `${getWeaponDisplayName(weaponId)} · 身体 ${stats.damageVal} / 爆头 ${stats.headDamageVal} · ${stats.rpmVal} RPM`;

  const top = document.createElement('div');
  top.className = 'weapon-card-top';

  const nameEl = document.createElement('span');
  nameEl.className = 'weapon-card-name';
  nameEl.textContent = getWeaponDisplayName(weaponId);

  const tagEl = document.createElement('span');
  tagEl.className = 'weapon-card-tag';
  tagEl.textContent = WEAPON_ROLE_TAGS[weaponId] ?? `${WEAPONS[weaponId].magSize}发 · ${WEAPONS[weaponId].name}`;

  top.append(nameEl, tagEl);

  const statsEl = document.createElement('div');
  statsEl.className = 'weapon-stats';

  const rows: ReadonlyArray<{ label: string; pct: number; cls: string }> = [
    { label: '伤害', pct: stats.damagePct, cls: 'stat-dmg' },
    { label: '射速', pct: stats.rpmPct, cls: 'stat-rpm' },
    { label: '精准', pct: stats.accuracyPct, cls: 'stat-acc' },
  ];

  for (const row of rows) {
    const rowEl = document.createElement('div');
    rowEl.className = 'stat-row';

    const labelEl = document.createElement('span');
    labelEl.className = 'stat-label';
    labelEl.textContent = row.label;

    const trackEl = document.createElement('div');
    trackEl.className = 'stat-track';

    const fillEl = document.createElement('div');
    fillEl.className = `stat-fill ${row.cls}`;
    fillEl.style.width = `${row.pct}%`;

    trackEl.appendChild(fillEl);
    rowEl.append(labelEl, trackEl);
    statsEl.appendChild(rowEl);
  }

  btn.append(top, statsEl);
  btn.addEventListener('click', onClick);
  return btn;
}

export function loadStoredNickname(): string {
  try {
    const saved = localStorage.getItem(STORAGE_NICKNAME_KEY)?.trim();
    if (saved) return saved.slice(0, 20);
  } catch {
    // Ignore storage restriction
  }
  const suffix = String(1000 + Math.floor(Math.random() * 9000));
  const generated = `Player-${suffix}`;
  saveStoredNickname(generated);
  return generated;
}

export function saveStoredNickname(name: string): void {
  try {
    localStorage.setItem(STORAGE_NICKNAME_KEY, name);
  } catch {
    // Ignore storage restriction
  }
}

export function loadStoredLoadout(): Loadout {
  try {
    const raw = localStorage.getItem(STORAGE_LOADOUT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Loadout>;
      if (
        typeof parsed.primary === 'string' &&
        isPrimaryWeapon(parsed.primary) &&
        typeof parsed.secondary === 'string' &&
        isSecondaryWeapon(parsed.secondary)
      ) {
        return { primary: parsed.primary, secondary: parsed.secondary };
      }
    }
  } catch {
    // Ignore invalid storage data
  }
  return { ...DEFAULT_LOADOUT };
}

export function saveStoredLoadout(loadout: Loadout): void {
  try {
    localStorage.setItem(STORAGE_LOADOUT_KEY, JSON.stringify(loadout));
  } catch {
    // Ignore storage restriction
  }
}

export class LobbyView {
  private readonly root: HTMLDivElement;
  private readonly callbacks: LobbyCallbacks;

  private nickname: string;
  private loadout: Loadout;
  private rooms: RoomSummary[] = [];
  private urls: string[] = [];
  private activeUrl = '';
  private connected = false;
  private copyResetTimer: number | null = null;

  // Key DOM refs
  private readonly lanUrlWrap: HTMLDivElement;
  private readonly lanStatsEl: HTMLSpanElement;
  private readonly copyBtn: HTMLButtonElement;
  private readonly connPill: HTMLDivElement;
  private readonly connTextEl: HTMLSpanElement;
  private readonly nicknameInput: HTMLInputElement;
  private readonly primaryGrid: HTMLDivElement;
  private readonly secondaryGrid: HTMLDivElement;
  private readonly controlsTitleEl: HTMLDivElement;
  private readonly controlsGridEl: HTMLDivElement;
  private readonly roomCountBadge: HTMLSpanElement;
  private readonly createDrawer: HTMLFormElement;
  private readonly createNameInput: HTMLInputElement;
  private readonly createModeSelect: HTMLSelectElement;
  private readonly createMapSelect: HTMLSelectElement;
  private readonly createMaxSelect: HTMLSelectElement;
  private readonly createScoreSelect: HTMLSelectElement;
  private readonly createTimeSelect: HTMLSelectElement;
  private readonly mapDescHint: HTMLSpanElement;
  private readonly roomTableBody: HTMLTableSectionElement;
  private readonly roomEmptyEl: HTMLDivElement;

  constructor(parent: HTMLElement, callbacks: LobbyCallbacks, initialLoadout?: Loadout) {
    this.callbacks = callbacks;
    this.nickname = loadStoredNickname();
    this.loadout = initialLoadout ? { ...initialLoadout } : loadStoredLoadout();
    const fallbackOrigin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'http://127.0.0.1:3000';
    this.urls = [fallbackOrigin];
    this.activeUrl = fallbackOrigin;

    this.root = document.createElement('div');
    this.root.className = 'lobby-layer';
    this.root.dataset.testid = 'lobby-screen';

    // === Top Header ===
    const header = document.createElement('header');
    header.className = 'lobby-header';

    const brand = document.createElement('div');
    brand.className = 'lobby-brand';

    const logo = document.createElement('div');
    logo.className = 'lobby-logo';
    logo.innerHTML = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#4ea8de" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="7" stroke-opacity="0.85"/><line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/><circle cx="12" cy="12" r="1.5" fill="#f4a261" stroke="none"/></svg>`;

    const brandText = document.createElement('div');
    const title = document.createElement('h1');
    title.className = 'lobby-title';
    title.textContent = 'MINI-CS LAN';
    const sub = document.createElement('div');
    sub.className = 'lobby-subtitle';
    sub.textContent = '局域网 3D 战术射击 · 离线直连';
    brandText.append(title, sub);
    brand.append(logo, brandText);

    // LAN URL bar
    const lanBar = document.createElement('div');
    lanBar.className = 'lan-bar';

    const lanLabel = document.createElement('span');
    lanLabel.className = 'lan-bar-label';
    lanLabel.textContent = '局域网联机地址';

    this.lanUrlWrap = document.createElement('div');

    this.copyBtn = document.createElement('button');
    this.copyBtn.type = 'button';
    this.copyBtn.className = 'mc-btn mc-btn-sm mc-btn-primary';
    this.copyBtn.dataset.testid = 'copy-lan-url-btn';
    this.copyBtn.textContent = '复制地址';
    this.copyBtn.addEventListener('click', () => {
      void this.handleCopyUrl();
    });

    this.lanStatsEl = document.createElement('span');
    this.lanStatsEl.className = 'lan-stats tabular';
    this.lanStatsEl.textContent = '房间 0 · 在线 0';

    lanBar.append(lanLabel, this.lanUrlWrap, this.copyBtn, this.lanStatsEl);

    // Connection Status Pill
    this.connPill = document.createElement('div');
    this.connPill.className = 'conn-pill connecting';
    this.connPill.dataset.testid = 'connection-status';
    const connDot = document.createElement('span');
    connDot.className = 'conn-dot';
    this.connTextEl = document.createElement('span');
    this.connTextEl.textContent = '连接中...';
    this.connPill.append(connDot, this.connTextEl);

    header.append(brand, lanBar, this.connPill);

    // === Main 2-Column Content ===
    const main = document.createElement('main');
    main.className = 'lobby-main';

    // --- Left Panel: Profile, Loadout & Controls ---
    const leftPanel = document.createElement('section');
    leftPanel.className = 'tactical-panel';

    const leftHeader = document.createElement('div');
    leftHeader.className = 'panel-header';
    const leftTitle = document.createElement('h2');
    leftTitle.className = 'panel-title';
    leftTitle.textContent = '特勤档案与装备';
    leftHeader.appendChild(leftTitle);

    const leftBody = document.createElement('div');
    leftBody.className = 'panel-body';

    // Nickname field
    const profileRow = document.createElement('div');
    profileRow.className = 'profile-row';
    const nickLabel = document.createElement('label');
    nickLabel.className = 'field-label';
    nickLabel.htmlFor = 'mc-nickname-input';
    nickLabel.innerHTML = '<span>玩家代号</span><span style="color:var(--text-muted);font-weight:400;">自动保存</span>';

    this.nicknameInput = document.createElement('input');
    this.nicknameInput.id = 'mc-nickname-input';
    this.nicknameInput.type = 'text';
    this.nicknameInput.className = 'mc-input';
    this.nicknameInput.maxLength = 20;
    this.nicknameInput.placeholder = '输入你的昵称';
    this.nicknameInput.value = this.nickname;
    this.nicknameInput.dataset.testid = 'nickname-input';

    this.nicknameInput.addEventListener('input', () => {
      const cleaned = this.nicknameInput.value.trim().slice(0, 20);
      if (cleaned) {
        this.nickname = cleaned;
        saveStoredNickname(cleaned);
        this.callbacks.onNicknameChange?.(cleaned);
      }
    });
    this.nicknameInput.addEventListener('blur', () => {
      const cleaned = this.nicknameInput.value.trim().slice(0, 20);
      if (!cleaned) {
        this.nicknameInput.value = this.nickname;
      } else {
        this.nickname = cleaned;
        this.nicknameInput.value = cleaned;
        saveStoredNickname(cleaned);
        this.callbacks.onNicknameChange?.(cleaned);
      }
    });
    profileRow.append(nickLabel, this.nicknameInput);

    // Primary Loadout
    const primarySection = document.createElement('div');
    primarySection.className = 'loadout-section';
    const primaryTitle = document.createElement('div');
    primaryTitle.className = 'loadout-section-title';
    primaryTitle.innerHTML = '<span>主武器 (槽位 1)</span><span>伤害 / 射速 / 精准</span>';
    this.primaryGrid = document.createElement('div');
    this.primaryGrid.className = 'weapon-grid weapon-grid-3';
    primarySection.append(primaryTitle, this.primaryGrid);

    // Secondary Loadout
    const secondarySection = document.createElement('div');
    secondarySection.className = 'loadout-section';
    const secondaryTitle = document.createElement('div');
    secondaryTitle.className = 'loadout-section-title';
    secondaryTitle.innerHTML = '<span>副武器 (槽位 2)</span><span>附带 战术刀 + 高爆雷 + 闪光弹</span>';
    this.secondaryGrid = document.createElement('div');
    this.secondaryGrid.className = 'weapon-grid weapon-grid-2';
    secondarySection.append(secondaryTitle, this.secondaryGrid);

    // Controls Legend
    const controlsWrap = document.createElement('div');
    controlsWrap.className = 'controls-legend';
    this.controlsTitleEl = document.createElement('div');
    this.controlsTitleEl.className = 'loadout-section-title';
    this.controlsGridEl = document.createElement('div');
    this.controlsGridEl.className = 'controls-grid';
    controlsWrap.append(this.controlsTitleEl, this.controlsGridEl);
    this.renderControlsLegend(false);

    leftBody.append(profileRow, primarySection, secondarySection, controlsWrap);
    leftPanel.append(leftHeader, leftBody);

    // --- Right Panel: Room List & Create Room ---
    const rightPanel = document.createElement('section');
    rightPanel.className = 'tactical-panel';

    const rightHeader = document.createElement('div');
    rightHeader.className = 'panel-header';

    const rightTitleWrap = document.createElement('div');
    rightTitleWrap.style.display = 'flex';
    rightTitleWrap.style.alignItems = 'center';
    rightTitleWrap.style.gap = '10px';
    const rightTitle = document.createElement('h2');
    rightTitle.className = 'panel-title';
    rightTitle.textContent = '局域网对战房间';
    this.roomCountBadge = document.createElement('span');
    this.roomCountBadge.className = 'mc-badge mc-badge-ct tabular';
    this.roomCountBadge.textContent = '0 个房间';
    rightTitleWrap.append(rightTitle, this.roomCountBadge);

    const toolbar = document.createElement('div');
    toolbar.className = 'room-toolbar-actions';

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'mc-btn mc-btn-sm';
    refreshBtn.dataset.testid = 'refresh-rooms-btn';
    refreshBtn.textContent = '刷新列表';
    refreshBtn.addEventListener('click', () => {
      this.callbacks.onRefreshRooms?.();
    });

    const toggleCreateBtn = document.createElement('button');
    toggleCreateBtn.type = 'button';
    toggleCreateBtn.className = 'mc-btn mc-btn-sm mc-btn-primary';
    toggleCreateBtn.dataset.testid = 'create-room-btn';
    toggleCreateBtn.textContent = '+ 创建房间';
    toggleCreateBtn.addEventListener('click', () => {
      this.toggleCreateDrawer();
    });

    toolbar.append(refreshBtn, toggleCreateBtn);
    rightHeader.append(rightTitleWrap, toolbar);

    // Collapsible Create Room Drawer
    this.createDrawer = document.createElement('form');
    this.createDrawer.className = 'create-room-drawer hidden';
    this.createDrawer.dataset.testid = 'create-room-form';

    const formGrid = document.createElement('div');
    formGrid.className = 'create-form-grid';

    // Room name
    const nameField = this.makeFormField('房间名称', 'form-field form-field-wide');
    this.createNameInput = document.createElement('input');
    this.createNameInput.type = 'text';
    this.createNameInput.className = 'mc-input';
    this.createNameInput.maxLength = 32;
    this.createNameInput.placeholder = '例如：午休刚枪局 / Dust2 对战';
    this.createNameInput.dataset.testid = 'create-room-name';
    nameField.appendChild(this.createNameInput);

    // Mode
    const modeField = this.makeFormField('对战模式');
    this.createModeSelect = document.createElement('select');
    this.createModeSelect.className = 'mc-select';
    this.createModeSelect.dataset.testid = 'create-room-mode';
    this.addOptions(this.createModeSelect, [
      { value: 'tdm', label: '团队死斗 (TDM)' },
      { value: 'ffa', label: '个人混战 (FFA)' },
      { value: 'bomb', label: '爆破模式 (Bomb 5v5)' },
    ]);
    modeField.appendChild(this.createModeSelect);

    // Map
    const mapField = this.makeFormField('地图选择');
    this.createMapSelect = document.createElement('select');
    this.createMapSelect.className = 'mc-select';
    this.createMapSelect.dataset.testid = 'create-room-map';
    this.addOptions(
      this.createMapSelect,
      MAP_LIST.map((m) => ({ value: m.id, label: m.name })),
    );
    mapField.appendChild(this.createMapSelect);

    // Max Players (2-16)
    const maxField = this.makeFormField('人数上限');
    this.createMaxSelect = document.createElement('select');
    this.createMaxSelect.className = 'mc-select';
    this.createMaxSelect.dataset.testid = 'create-room-max-players';
    this.addOptions(this.createMaxSelect, [
      { value: '2', label: '2 人 (1v1)' },
      { value: '4', label: '4 人' },
      { value: '6', label: '6 人' },
      { value: '8', label: '8 人' },
      { value: '10', label: '10 人 (5v5)' },
      { value: '12', label: '12 人' },
      { value: '16', label: '16 人' },
    ]);
    this.createMaxSelect.value = '12';
    maxField.appendChild(this.createMaxSelect);

    // Kill limit (15 / 25 / 30 / 50)
    const scoreField = this.makeFormField('目标击杀');
    this.createScoreSelect = document.createElement('select');
    this.createScoreSelect.className = 'mc-select';
    this.createScoreSelect.dataset.testid = 'create-room-score-limit';
    this.addOptions(this.createScoreSelect, [
      { value: '15', label: '15 击杀' },
      { value: '25', label: '25 击杀' },
      { value: '30', label: '30 击杀' },
      { value: '50', label: '50 击杀' },
    ]);
    this.createScoreSelect.value = '30';
    scoreField.appendChild(this.createScoreSelect);

    // Time limit (5 / 8 / 10 / 15 min)
    const timeField = this.makeFormField('单局时长');
    this.createTimeSelect = document.createElement('select');
    this.createTimeSelect.className = 'mc-select';
    this.createTimeSelect.dataset.testid = 'create-room-time-limit';
    this.addOptions(this.createTimeSelect, [
      { value: '300', label: '5 分钟' },
      { value: '480', label: '8 分钟' },
      { value: '600', label: '10 分钟' },
      { value: '900', label: '15 分钟' },
    ]);
    this.createTimeSelect.value = '600';
    timeField.appendChild(this.createTimeSelect);

    formGrid.append(nameField, modeField, mapField, maxField, scoreField, timeField);

    const formFooter = document.createElement('div');
    formFooter.className = 'create-form-footer';

    this.mapDescHint = document.createElement('span');
    this.mapDescHint.className = 'map-desc-hint';

    const formBtns = document.createElement('div');
    formBtns.style.display = 'flex';
    formBtns.style.gap = '8px';

    const cancelCreateBtn = document.createElement('button');
    cancelCreateBtn.type = 'button';
    cancelCreateBtn.className = 'mc-btn mc-btn-sm';
    cancelCreateBtn.textContent = '取消';
    cancelCreateBtn.addEventListener('click', () => {
      this.createDrawer.classList.add('hidden');
    });

    const submitCreateBtn = document.createElement('button');
    submitCreateBtn.type = 'submit';
    submitCreateBtn.className = 'mc-btn mc-btn-sm mc-btn-primary';
    submitCreateBtn.dataset.testid = 'create-room-submit-btn';
    submitCreateBtn.textContent = '创建并进入';

    formBtns.append(cancelCreateBtn, submitCreateBtn);
    formFooter.append(this.mapDescHint, formBtns);
    this.createDrawer.append(formGrid, formFooter);

    this.createMapSelect.addEventListener('change', () => this.updateMapDescHint());
    this.createModeSelect.addEventListener('change', () => {
      if (this.createModeSelect.value === 'ffa' && this.createScoreSelect.value === '30') {
        this.createScoreSelect.value = '25';
      } else if (this.createModeSelect.value === 'tdm' && this.createScoreSelect.value === '25') {
        this.createScoreSelect.value = '30';
      }
      if (this.createModeSelect.value === 'bomb') {
        this.createMapSelect.value = 'dust2_bomb';
        this.updateMapDescHint();
      }
    });
    this.createDrawer.addEventListener('submit', (e) => {
      e.preventDefault();
      this.handleCreateRoomSubmit();
    });

    // Room List Table
    const rightBody = document.createElement('div');
    rightBody.className = 'panel-body';
    rightBody.style.padding = '0';

    const tableWrap = document.createElement('div');
    tableWrap.className = 'room-table-wrap';

    const table = document.createElement('table');
    table.className = 'room-table';
    table.dataset.testid = 'room-list';

    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    const headers = ['房间名称', '模式', '地图', '人数', '目标击杀', '操作'];
    headers.forEach((h, idx) => {
      const th = document.createElement('th');
      th.textContent = h;
      if (idx === headers.length - 1) th.style.textAlign = 'right';
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);

    this.roomTableBody = document.createElement('tbody');
    table.append(thead, this.roomTableBody);

    this.roomEmptyEl = document.createElement('div');
    this.roomEmptyEl.className = 'room-empty-state';
    this.roomEmptyEl.textContent = '正在获取局域网房间列表，或点击右上角「+ 创建房间」开局…';

    tableWrap.append(table, this.roomEmptyEl);
    rightBody.appendChild(tableWrap);
    rightPanel.append(rightHeader, this.createDrawer, rightBody);

    main.append(leftPanel, rightPanel);
    this.root.append(header, main);
    parent.appendChild(this.root);

    this.renderLanUrlControl();
    this.renderLoadoutCards();
    this.updateMapDescHint();
    this.renderRoomRows();
  }

  public show(): void {
    this.root.classList.remove('hidden');
  }

  public hide(): void {
    this.root.classList.add('hidden');
  }

  public isVisible(): boolean {
    return !this.root.classList.contains('hidden');
  }

  public getNickname(): string {
    const val = this.nicknameInput.value.trim().slice(0, 20);
    return val || this.nickname;
  }

  public getLoadout(): Loadout {
    return { ...this.loadout };
  }

  public setLoadout(loadout: Loadout): void {
    this.loadout = { ...loadout };
    saveStoredLoadout(this.loadout);
    this.renderLoadoutCards();
  }

  public setTouchMode(enabled: boolean): void {
    this.renderControlsLegend(enabled);
  }

  private renderControlsLegend(touchMode: boolean): void {
    this.controlsTitleEl.textContent = touchMode ? '双指 / 多指触控说明' : '键鼠操作速查';
    this.controlsGridEl.innerHTML = '';
    const items = touchMode ? TOUCH_CONTROLS_LEGEND : CONTROLS_LEGEND;
    for (const item of items) {
      const el = document.createElement('div');
      el.className = 'control-item';
      const cap = document.createElement('span');
      cap.className = 'keycap';
      cap.textContent = item.key;
      const desc = document.createElement('span');
      desc.textContent = item.desc;
      el.append(cap, desc);
      this.controlsGridEl.appendChild(el);
    }
  }

  public setConnected(connected: boolean, statusText?: string): void {
    this.connected = connected;
    this.connPill.classList.remove('connected', 'connecting', 'disconnected');
    if (connected) {
      this.connPill.classList.add('connected');
      this.connTextEl.textContent = statusText ?? '已连接';
    } else if (statusText && statusText.includes('连接中')) {
      this.connPill.classList.add('connecting');
      this.connTextEl.textContent = statusText;
    } else {
      this.connPill.classList.add('disconnected');
      this.connTextEl.textContent = statusText ?? '已断开';
    }
    this.renderRoomRows();
  }

  public updateServerInfo(info: ServerInfoResponse): void {
    const rawUrls = Array.isArray(info.urls) && info.urls.length > 0 ? info.urls : [];
    if (rawUrls.length > 0) {
      // Prioritize non-loopback LAN addresses first
      const sorted = [...rawUrls].sort((a, b) => {
        const aLocal = a.includes('127.0.0.1') || a.includes('localhost') ? 1 : 0;
        const bLocal = b.includes('127.0.0.1') || b.includes('localhost') ? 1 : 0;
        return aLocal - bLocal;
      });
      this.urls = sorted;
      if (!this.urls.includes(this.activeUrl)) {
        this.activeUrl = this.urls[0];
      }
      this.renderLanUrlControl();
    }
    this.lanStatsEl.textContent = `房间 ${info.roomCount} · 在线 ${info.playerCount}`;
  }

  public getPrimaryLanUrl(): string {
    return this.activeUrl;
  }

  public updateRooms(rooms: RoomSummary[]): void {
    this.rooms = [...rooms];
    this.roomCountBadge.textContent = `${rooms.length} 个房间`;
    this.renderRoomRows();
  }

  public dispose(): void {
    if (this.copyResetTimer !== null) {
      window.clearTimeout(this.copyResetTimer);
      this.copyResetTimer = null;
    }
    this.root.remove();
  }

  private toggleCreateDrawer(): void {
    const willOpen = this.createDrawer.classList.contains('hidden');
    this.createDrawer.classList.toggle('hidden');
    if (willOpen) {
      if (!this.createNameInput.value.trim()) {
        this.createNameInput.value = `${this.getNickname()} 的房间`;
      }
      this.createNameInput.focus();
      this.createNameInput.select();
    }
  }

  private handleCreateRoomSubmit(): void {
    const playerName = this.getNickname();
    const mapId = this.createMapSelect.value as MapId;
    const mode = this.createModeSelect.value as GameMode;
    const modeName = mode === 'tdm' ? '团队死斗' : mode === 'bomb' ? '爆破模式' : '个人混战';
    const roomName = this.createNameInput.value.trim().slice(0, 32) || `${getMapShortName(mapId)} ${modeName}`;
    const maxPlayers = Math.max(2, Math.min(16, Number(this.createMaxSelect.value) || 12));
    const scoreLimit = Math.max(5, Number(this.createScoreSelect.value) || 30);
    const timeLimitSec = Math.max(60, Number(this.createTimeSelect.value) || 600);

    this.createDrawer.classList.add('hidden');
    this.callbacks.onCreateRoom?.({
      name: roomName,
      mapId,
      mode,
      maxPlayers,
      scoreLimit,
      timeLimitSec,
      playerName,
    });
  }

  private async handleCopyUrl(): Promise<void> {
    const ok = await copyTextToClipboard(this.activeUrl);
    if (this.copyResetTimer !== null) {
      window.clearTimeout(this.copyResetTimer);
    }
    this.copyBtn.textContent = ok ? '已复制 ✓' : '复制失败';
    this.copyResetTimer = window.setTimeout(() => {
      this.copyBtn.textContent = '复制地址';
      this.copyResetTimer = null;
    }, 2000);
  }

  private renderLanUrlControl(): void {
    this.lanUrlWrap.innerHTML = '';
    if (this.urls.length <= 1) {
      const span = document.createElement('span');
      span.className = 'lan-url-text';
      span.dataset.testid = 'lan-url';
      span.textContent = this.activeUrl;
      span.title = this.activeUrl;
      this.lanUrlWrap.appendChild(span);
    } else {
      const select = document.createElement('select');
      select.className = 'lan-url-select';
      select.dataset.testid = 'lan-url';
      for (const u of this.urls) {
        const opt = document.createElement('option');
        opt.value = u;
        opt.textContent = u;
        if (u === this.activeUrl) opt.selected = true;
        select.appendChild(opt);
      }
      select.addEventListener('change', () => {
        this.activeUrl = select.value;
      });
      this.lanUrlWrap.appendChild(select);
    }
  }

  private renderLoadoutCards(): void {
    this.primaryGrid.innerHTML = '';
    for (const id of PRIMARY_WEAPONS) {
      const card = createWeaponCardElement(
        id,
        this.loadout.primary === id,
        `loadout-primary-${id}`,
        () => {
          if (this.loadout.primary === id) return;
          this.loadout = { ...this.loadout, primary: id };
          saveStoredLoadout(this.loadout);
          this.renderLoadoutCards();
          this.callbacks.onSelectLoadout?.({ ...this.loadout });
        },
      );
      this.primaryGrid.appendChild(card);
    }

    this.secondaryGrid.innerHTML = '';
    for (const id of SECONDARY_WEAPONS) {
      const card = createWeaponCardElement(
        id,
        this.loadout.secondary === id,
        `loadout-secondary-${id}`,
        () => {
          if (this.loadout.secondary === id) return;
          this.loadout = { ...this.loadout, secondary: id };
          saveStoredLoadout(this.loadout);
          this.renderLoadoutCards();
          this.callbacks.onSelectLoadout?.({ ...this.loadout });
        },
      );
      this.secondaryGrid.appendChild(card);
    }
  }

  private renderRoomRows(): void {
    this.roomTableBody.innerHTML = '';
    if (this.rooms.length === 0) {
      this.roomEmptyEl.classList.remove('hidden');
      this.roomEmptyEl.textContent = this.connected
        ? '暂无活跃房间，点击右上角「+ 创建房间」即可开启局域网对战。'
        : '正在连接服务器获取房间列表…';
      return;
    }

    this.roomEmptyEl.classList.add('hidden');
    for (const room of this.rooms) {
      const tr = document.createElement('tr');
      tr.dataset.testid = `room-row-${room.id}`;

      const tdName = document.createElement('td');
      tdName.className = 'room-name-cell';
      tdName.textContent = room.name;

      const tdMode = document.createElement('td');
      const modeBadge = document.createElement('span');
      modeBadge.className =
        room.mode === 'tdm'
          ? 'mc-badge mc-badge-tdm'
          : room.mode === 'bomb'
            ? 'mc-badge mc-badge-bomb'
            : 'mc-badge mc-badge-ffa';
      modeBadge.textContent =
        room.mode === 'tdm' ? '团队死斗 TDM' : room.mode === 'bomb' ? '爆破模式 BOMB' : '个人混战 FFA';
      tdMode.appendChild(modeBadge);

      const tdMap = document.createElement('td');
      tdMap.className = 'room-map-name';
      tdMap.textContent = getMapShortName(room.mapId);
      tdMap.title = MAPS[room.mapId]?.name ?? room.mapId;

      const tdPlayers = document.createElement('td');
      tdPlayers.className = 'tabular';
      const isFull = room.playerCount >= room.maxPlayers;
      tdPlayers.textContent = `${room.playerCount} / ${room.maxPlayers}`;
      if (isFull) tdPlayers.style.color = 'var(--danger)';

      const tdLimit = document.createElement('td');
      tdLimit.className = 'tabular';
      tdLimit.textContent = `${room.scoreLimit} 击杀 · ${Math.round(room.timeLimitSec / 60)}分`;

      const tdActions = document.createElement('td');
      const actWrap = document.createElement('div');
      actWrap.className = 'room-join-actions';

      const joinWithTeam = (team?: Team): void => {
        this.callbacks.onJoinRoom?.({
          roomId: room.id,
          playerName: this.getNickname(),
          team,
        });
      };

      if (room.mode === 'tdm' || room.mode === 'bomb') {
        const ctBtn = document.createElement('button');
        ctBtn.type = 'button';
        ctBtn.className = 'mc-btn mc-btn-sm mc-btn-ct';
        ctBtn.dataset.testid = 'join-ct-btn';
        ctBtn.textContent = '加入 CT';
        ctBtn.disabled = isFull || !this.connected;
        ctBtn.addEventListener('click', () => joinWithTeam('ct'));

        const tBtn = document.createElement('button');
        tBtn.type = 'button';
        tBtn.className = 'mc-btn mc-btn-sm mc-btn-t';
        tBtn.dataset.testid = 'join-t-btn';
        tBtn.textContent = '加入 T';
        tBtn.disabled = isFull || !this.connected;
        tBtn.addEventListener('click', () => joinWithTeam('t'));

        const autoBtn = document.createElement('button');
        autoBtn.type = 'button';
        autoBtn.className = 'mc-btn mc-btn-sm';
        autoBtn.dataset.testid = 'join-room-btn';
        autoBtn.textContent = isFull ? '已满' : '自动分配';
        autoBtn.disabled = isFull || !this.connected;
        autoBtn.addEventListener('click', () => joinWithTeam(undefined));

        actWrap.append(ctBtn, tBtn, autoBtn);
      } else {
        const ffaBtn = document.createElement('button');
        ffaBtn.type = 'button';
        ffaBtn.className = 'mc-btn mc-btn-sm mc-btn-ffa';
        ffaBtn.dataset.testid = 'join-room-btn';
        ffaBtn.textContent = isFull ? '已满' : '加入房间';
        ffaBtn.disabled = isFull || !this.connected;
        ffaBtn.addEventListener('click', () => joinWithTeam('ffa'));
        actWrap.appendChild(ffaBtn);
      }

      tdActions.appendChild(actWrap);
      tr.append(tdName, tdMode, tdMap, tdPlayers, tdLimit, tdActions);
      this.roomTableBody.appendChild(tr);
    }
  }

  private updateMapDescHint(): void {
    const mapId = this.createMapSelect.value as MapId;
    const def = MAPS[mapId];
    this.mapDescHint.textContent = def ? def.description : '';
  }

  private makeFormField(labelText: string, className = 'form-field'): HTMLDivElement {
    const wrap = document.createElement('div');
    wrap.className = className;
    const label = document.createElement('label');
    label.className = 'field-label';
    label.textContent = labelText;
    wrap.appendChild(label);
    return wrap;
  }

  private addOptions(
    select: HTMLSelectElement,
    options: ReadonlyArray<{ value: string; label: string }>,
  ): void {
    for (const opt of options) {
      const el = document.createElement('option');
      el.value = opt.value;
      el.textContent = opt.label;
      select.appendChild(el);
    }
  }
}
