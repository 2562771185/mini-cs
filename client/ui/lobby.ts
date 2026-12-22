import { MAPS, MAP_LIST } from '../../shared/maps';
import type { MapId } from '../../shared/maps';
import type {
  GameMode,
  Loadout,
  RoomSummary,
  ServerInfoResponse,
  StatsResponse,
  Team,
} from '../../shared/protocol';
import {
  DEFAULT_LOADOUT,
  PRIMARY_WEAPONS,
  SECONDARY_WEAPONS,
  WEAPONS,
  WEAPON_PRESETS,
  WEAPON_PRESET_LIST,
  isPrimaryWeapon,
  isSecondaryWeapon,
} from '../../shared/weapons';
import type {
  PrimaryWeaponId,
  SecondaryWeaponId,
  WeaponId,
  WeaponPreset,
} from '../../shared/weapons';
import { renderQrToCanvas } from './qrcode';

export interface CreateRoomParams {
  name: string;
  mapId: MapId;
  mode: GameMode;
  weaponPreset?: WeaponPreset;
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
  onRefreshStats?: () => void;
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

const WEAPON_DISPLAY_NAMES: Record<WeaponId, string> = {
  ak47: 'AK-47',
  m4a1: 'M4A1-S',
  awp: 'AWP',
  mp5: 'MP5-SD',
  p90: 'P90',
  nova: 'Nova',
  xm1014: 'XM1014',
  usp: 'USP-S',
  deagle: 'Deagle',
  knife: '战术刀',
  he: '高爆雷',
  flash: '闪光弹',
  smoke: '烟雾弹',
  c4: 'C4 炸药包',
};

const WEAPON_SHORT_LABELS: Record<WeaponId, string> = {
  ak47: 'AK-47',
  m4a1: 'M4A1-S',
  awp: 'AWP',
  mp5: 'MP5',
  p90: 'P90',
  nova: 'Nova',
  xm1014: 'XM1014',
  usp: 'USP-S',
  deagle: 'Deagle',
  knife: '战术刀',
  he: '高爆雷',
  flash: '闪光弹',
  smoke: '烟雾弹',
  c4: 'C4',
};

const WEAPON_ROLE_TAGS: Record<PrimaryWeaponId | SecondaryWeaponId, string> = {
  ak47: '30发 · 步枪',
  m4a1: '30发 · 消音',
  awp: '5发 · 狙击',
  mp5: '30发 · 冲锋',
  p90: '50发 · 冲锋',
  nova: '8发 · 霰弹',
  xm1014: '7发 · 连喷',
  usp: '12发 · 消音',
  deagle: '7发 · 重型',
};

const MAP_SHORT_NAMES: Record<MapId, string> = {
  mini_dust2: '迷你沙漠',
  mini_warehouse: '迷你仓库',
  mini_inferno: '迷你小镇',
  mini_awp_arena: '狙击广场',
};

const CONTROLS_LEGEND: ReadonlyArray<{ key: string; desc: string }> = [
  { key: 'WASD', desc: '移动' },
  { key: 'Shift', desc: '静步' },
  { key: 'Ctrl', desc: '蹲下' },
  { key: 'Space', desc: '跳跃' },
  { key: '左/右键', desc: '射击 / 开镜' },
  { key: 'R / F', desc: '换弹 / 检视' },
  { key: '1-7', desc: '切枪/雷/C4' },
  { key: 'E', desc: '安放/拆除 C4' },
  { key: 'B', desc: '买枪 / 换装' },
  { key: 'Z', desc: '战术无线电' },
  { key: 'Tab', desc: '记分板' },
  { key: 'T / Esc', desc: '聊天 / 菜单' },
];

const TOUCH_CONTROLS_LEGEND: ReadonlyArray<{ key: string; desc: string }> = [
  { key: '左摇杆', desc: '移动 / 内圈静步' },
  { key: '右屏滑', desc: '视角瞄准转向' },
  { key: '右开火', desc: '按住拖动边射边瞄' },
  { key: '左开火', desc: '三/四指左侧开火' },
  { key: '弧形键', desc: '开镜 / 换弹 / 跳 / 蹲' },
  { key: '情境键', desc: 'E 拆装 C4 / 无线电' },
  { key: '武器栏', desc: '点按 1-7 切枪/雷/C4' },
  { key: '顶部栏', desc: '商店 / 检视 / 菜单 / 战绩' },
];

export function getWeaponDisplayName(id: WeaponId): string {
  return WEAPON_DISPLAY_NAMES[id] ?? WEAPONS[id]?.name ?? id;
}

export function getWeaponShortLabel(id: WeaponId): string {
  return WEAPON_SHORT_LABELS[id] ?? WEAPONS[id]?.shortName ?? id;
}

export function getMapShortName(mapId: MapId): string {
  return MAP_SHORT_NAMES[mapId] ?? MAPS[mapId].name;
}

export function getModeLabel(mode: GameMode): string {
  switch (mode) {
    case 'tdm':
      return '团队死斗 TDM';
    case 'ffa':
      return '个人混战 FFA';
    case 'defuse':
      return '经典爆破 C4';
    case 'gungame':
      return '军备竞赛 GG';
  }
}

export function getModeBadgeClass(mode: GameMode): string {
  switch (mode) {
    case 'tdm':
      return 'mc-badge mc-badge-tdm';
    case 'ffa':
      return 'mc-badge mc-badge-ffa';
    case 'defuse':
      return 'mc-badge mc-badge-defuse';
    case 'gungame':
      return 'mc-badge mc-badge-gungame';
  }
}

export function getWeaponPresetLabel(preset: WeaponPreset): string {
  return WEAPON_PRESETS[preset]?.name ?? preset;
}

export function getWeaponStatBars(id: WeaponId): WeaponStatBars {
  const w = WEAPONS[id];
  const effectiveDamage =
    w.pellets > 1 ? w.damage * Math.min(w.pellets, 5) : w.damage;
  const damagePct = Math.max(8, Math.min(100, Math.round((effectiveDamage / 115) * 100)));
  const rpmPct = Math.max(8, Math.min(100, Math.round((w.fireRateRpm / 860) * 100)));
  const effectiveSpread =
    w.canScope && w.scopeSpreadMult !== undefined
      ? w.baseSpread * w.scopeSpreadMult
      : w.baseSpread + (w.pelletSpread ? w.pelletSpread * 0.25 : 0);
  const accuracyPct = Math.max(15, Math.min(99, Math.round(100 - effectiveSpread * 3800)));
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
  const w = WEAPONS[weaponId];
  const stats = getWeaponStatBars(weaponId);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = selected ? 'weapon-card selected' : 'weapon-card';
  btn.dataset.testid = testId;
  btn.dataset.weaponId = weaponId;
  const pelletHint = w.pellets > 1 ? ` ×${w.pellets}弹片` : '';
  btn.title = `${getWeaponDisplayName(weaponId)} · 身体 ${stats.damageVal}${pelletHint} / 爆头 ${stats.headDamageVal} · ${stats.rpmVal} RPM`;

  const top = document.createElement('div');
  top.className = 'weapon-card-top';

  const nameEl = document.createElement('span');
  nameEl.className = 'weapon-card-name';
  nameEl.textContent = getWeaponDisplayName(weaponId);

  const tagEl = document.createElement('span');
  tagEl.className = 'weapon-card-tag';
  tagEl.textContent = WEAPON_ROLE_TAGS[weaponId];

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

function normalizeShareUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    // Keep origin + optional non-root pathname without trailing slash
    const path = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : '';
    return `${parsed.origin}${path}`;
  } catch {
    return null;
  }
}

function stripIpv6Brackets(host: string): string {
  const lower = host.toLowerCase();
  if (lower.startsWith('[') && lower.endsWith(']')) {
    return lower.slice(1, -1);
  }
  return lower;
}

function isLoopbackHost(hostname: string): boolean {
  const h = stripIpv6Brackets(hostname);
  return (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h === '::1' ||
    h === '0:0:0:0:0:0:0:1' ||
    h === '0.0.0.0' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)
  );
}

function isPrivateOrLocalHost(hostname: string): boolean {
  const h = stripIpv6Brackets(hostname);
  if (!h || isLoopbackHost(h) || h.endsWith('.local')) return true;

  // Private IPv4 ranges: 10.0.0.0/8, 192.168.0.0/16, 172.16.0.0/12, 169.254.0.0/16
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }

  // Private / link-local IPv6 (fc00::/7, fe80::/10)
  if (h.includes(':')) {
    if (h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80:')) return true;
  }

  return false;
}

export function isPublicOrHttpsUrl(rawUrl: string): boolean {
  const normalized = normalizeShareUrl(rawUrl);
  if (!normalized) return false;
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol === 'https:') return true;
    return !isPrivateOrLocalHost(parsed.hostname);
  } catch {
    return false;
  }
}

function isLoopbackUrl(rawUrl: string): boolean {
  try {
    return isLoopbackHost(new URL(rawUrl).hostname);
  } catch {
    return rawUrl.includes('127.0.0.1') || rawUrl.includes('localhost');
  }
}

function getBrowserOriginUrl(): string | null {
  if (typeof window === 'undefined' || !window.location?.origin) return null;
  return normalizeShareUrl(window.location.origin);
}

function mergeAndSortShareUrls(serverUrls: readonly string[]): string[] {
  const browserOrigin = getBrowserOriginUrl();
  const browserIsPublic = browserOrigin !== null && isPublicOrHttpsUrl(browserOrigin);

  const seen = new Set<string>();
  const publicList: string[] = [];
  const lanList: string[] = [];
  const loopbackList: string[] = [];

  const pushUnique = (raw: string): void => {
    const u = normalizeShareUrl(raw);
    if (!u || seen.has(u)) return;
    seen.add(u);
    if (isPublicOrHttpsUrl(u)) {
      publicList.push(u);
    } else if (isLoopbackUrl(u)) {
      loopbackList.push(u);
    } else {
      lanList.push(u);
    }
  };

  if (browserIsPublic && browserOrigin) {
    pushUnique(browserOrigin);
  }
  for (const raw of serverUrls) {
    pushUnique(raw);
  }

  const merged = [...publicList, ...lanList, ...loopbackList];
  if (merged.length > 0) return merged;
  return [browserOrigin ?? 'http://127.0.0.1:3000'];
}

export class LobbyView {
  private readonly root: HTMLDivElement;
  private readonly callbacks: LobbyCallbacks;

  private nickname: string;
  private loadout: Loadout;
  private rooms: RoomSummary[] = [];
  private urls: string[] = [];
  private activeUrl = '';
  private userSelectedUrl = false;
  private connected = false;
  private copyResetTimer: number | null = null;
  private qrCopyResetTimer: number | null = null;

  // Header & LAN/Public QR refs
  private readonly lanLabelEl: HTMLSpanElement;
  private readonly lanUrlWrap: HTMLDivElement;
  private readonly lanStatsEl: HTMLSpanElement;
  private readonly copyBtn: HTMLButtonElement;
  private readonly qrThumbBtn: HTMLButtonElement;
  private readonly qrThumbCanvas: HTMLCanvasElement;
  private readonly connPill: HTMLDivElement;
  private readonly connTextEl: HTMLSpanElement;

  // QR Modal refs
  private readonly qrModalEl: HTMLDivElement;
  private readonly qrTitleEl: HTMLHeadingElement;
  private readonly qrLargeCanvas: HTMLCanvasElement;
  private readonly qrModalUrlEl: HTMLDivElement;
  private readonly qrHintEl: HTMLDivElement;
  private readonly qrModalCopyBtn: HTMLButtonElement;

  // Stats Modal refs
  private readonly statsModalEl: HTMLDivElement;
  private readonly statsTableBody: HTMLTableSectionElement;
  private readonly statsEmptyEl: HTMLDivElement;
  private readonly statsMetaEl: HTMLSpanElement;

  // Left Panel refs
  private readonly nicknameInput: HTMLInputElement;
  private readonly primaryGrid: HTMLDivElement;
  private readonly secondaryGrid: HTMLDivElement;
  private readonly controlsTitleEl: HTMLDivElement;
  private readonly controlsGridEl: HTMLDivElement;

  // Right Panel refs
  private readonly roomCountBadge: HTMLSpanElement;
  private readonly createDrawer: HTMLFormElement;
  private readonly createNameInput: HTMLInputElement;
  private readonly createModeSelect: HTMLSelectElement;
  private readonly createMapSelect: HTMLSelectElement;
  private readonly createPresetSelect: HTMLSelectElement;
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
    const initialUrls = mergeAndSortShareUrls([]);
    this.urls = initialUrls;
    this.activeUrl = initialUrls[0];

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

    // LAN / Public URL + Offline QR Code Bar
    const lanBar = document.createElement('div');
    lanBar.className = 'lan-bar';

    this.lanLabelEl = document.createElement('span');
    this.lanLabelEl.className = 'lan-bar-label';
    this.lanLabelEl.textContent = '局域网联机地址';

    this.lanUrlWrap = document.createElement('div');

    this.copyBtn = document.createElement('button');
    this.copyBtn.type = 'button';
    this.copyBtn.className = 'mc-btn mc-btn-sm mc-btn-primary';
    this.copyBtn.dataset.testid = 'copy-lan-url-btn';
    this.copyBtn.textContent = '复制地址';
    this.copyBtn.addEventListener('click', () => {
      void this.handleCopyUrl();
    });

    this.qrThumbBtn = document.createElement('button');
    this.qrThumbBtn.type = 'button';
    this.qrThumbBtn.className = 'lan-qr-thumb-btn';
    this.qrThumbBtn.dataset.testid = 'lan-qr-btn';
    this.qrThumbBtn.title = '点击放大扫码联机';
    this.qrThumbBtn.setAttribute('aria-label', '放大局域网二维码');
    this.qrThumbCanvas = document.createElement('canvas');
    this.qrThumbCanvas.className = 'lan-qr-thumb-canvas';
    this.qrThumbBtn.appendChild(this.qrThumbCanvas);
    this.qrThumbBtn.addEventListener('click', () => this.openQrModal());

    this.lanStatsEl = document.createElement('span');
    this.lanStatsEl.className = 'lan-stats tabular';
    this.lanStatsEl.textContent = '房间 0 · 在线 0';

    lanBar.append(
      this.lanLabelEl,
      this.lanUrlWrap,
      this.copyBtn,
      this.qrThumbBtn,
      this.lanStatsEl,
    );

    // Header Right: Stats Button + Connection Pill
    const headerRight = document.createElement('div');
    headerRight.className = 'lobby-header-right';

    const statsBtn = document.createElement('button');
    statsBtn.type = 'button';
    statsBtn.className = 'mc-btn mc-btn-sm';
    statsBtn.dataset.testid = 'stats-btn';
    statsBtn.textContent = '战绩榜';
    statsBtn.addEventListener('click', () => {
      this.openStatsModal();
      this.callbacks.onRefreshStats?.();
    });

    this.connPill = document.createElement('div');
    this.connPill.className = 'conn-pill connecting';
    this.connPill.dataset.testid = 'connection-status';
    const connDot = document.createElement('span');
    connDot.className = 'conn-dot';
    this.connTextEl = document.createElement('span');
    this.connTextEl.textContent = '连接中...';
    this.connPill.append(connDot, this.connTextEl);

    headerRight.append(statsBtn, this.connPill);
    header.append(brand, lanBar, headerRight);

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
    nickLabel.innerHTML =
      '<span>玩家代号</span><span style="color:var(--text-muted);font-weight:400;">自动保存</span>';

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

    // Primary Loadout (All 7 primary weapons in crisp 2-col compact grid)
    const primarySection = document.createElement('div');
    primarySection.className = 'loadout-section';
    const primaryTitle = document.createElement('div');
    primaryTitle.className = 'loadout-section-title';
    primaryTitle.innerHTML = '<span>主武器 (7 款可选 · 槽位 1)</span><span>伤害 / 射速 / 精准</span>';
    this.primaryGrid = document.createElement('div');
    this.primaryGrid.className = 'weapon-grid weapon-grid-2 weapon-grid-compact';
    primarySection.append(primaryTitle, this.primaryGrid);

    // Secondary Loadout
    const secondarySection = document.createElement('div');
    secondarySection.className = 'loadout-section';
    const secondaryTitle = document.createElement('div');
    secondaryTitle.className = 'loadout-section-title';
    secondaryTitle.innerHTML = '<span>副武器 (槽位 2)</span><span>附带 刀 / 高爆 / 闪光 / 烟雾</span>';
    this.secondaryGrid = document.createElement('div');
    this.secondaryGrid.className = 'weapon-grid weapon-grid-2 weapon-grid-compact';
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

    // Collapsible Create Room Drawer (4 modes, 4 maps, weapon presets)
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
    this.createNameInput.placeholder = '例如：午休爆破局 / 小镇刚枪';
    this.createNameInput.dataset.testid = 'create-room-name';
    nameField.appendChild(this.createNameInput);

    // Mode (4 modes)
    const modeField = this.makeFormField('对战模式');
    this.createModeSelect = document.createElement('select');
    this.createModeSelect.className = 'mc-select';
    this.createModeSelect.dataset.testid = 'create-room-mode';
    this.addOptions(this.createModeSelect, [
      { value: 'tdm', label: '团队死斗 (TDM)' },
      { value: 'ffa', label: '个人混战 (FFA)' },
      { value: 'defuse', label: '经典爆破 (C4)' },
      { value: 'gungame', label: '军备竞赛 (GunGame)' },
    ]);
    modeField.appendChild(this.createModeSelect);

    // Map (4 maps)
    const mapField = this.makeFormField('地图选择');
    this.createMapSelect = document.createElement('select');
    this.createMapSelect.className = 'mc-select';
    this.createMapSelect.dataset.testid = 'create-room-map';
    this.addOptions(
      this.createMapSelect,
      MAP_LIST.map((m) => ({ value: m.id, label: m.name })),
    );
    mapField.appendChild(this.createMapSelect);

    // Weapon Preset (TDM / FFA only)
    const presetField = this.makeFormField('武器规则');
    this.createPresetSelect = document.createElement('select');
    this.createPresetSelect.className = 'mc-select';
    this.createPresetSelect.dataset.testid = 'create-room-weapon-preset';
    this.addOptions(
      this.createPresetSelect,
      WEAPON_PRESET_LIST.map((p) => ({ value: p.id, label: p.name })),
    );
    presetField.appendChild(this.createPresetSelect);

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

    // Score / Round limit
    const scoreField = this.makeFormField('胜负目标');
    this.createScoreSelect = document.createElement('select');
    this.createScoreSelect.className = 'mc-select';
    this.createScoreSelect.dataset.testid = 'create-room-score-limit';
    this.syncScoreOptionsForMode('tdm');
    scoreField.appendChild(this.createScoreSelect);

    // Time limit
    const timeField = this.makeFormField('单局时长');
    this.createTimeSelect = document.createElement('select');
    this.createTimeSelect.className = 'mc-select';
    this.createTimeSelect.dataset.testid = 'create-room-time-limit';
    this.addOptions(this.createTimeSelect, [
      { value: '300', label: '5 分钟' },
      { value: '480', label: '8 分钟' },
      { value: '600', label: '10 分钟' },
      { value: '900', label: '15 分钟' },
      { value: '1200', label: '20 分钟' },
    ]);
    this.createTimeSelect.value = '600';
    timeField.appendChild(this.createTimeSelect);

    formGrid.append(
      nameField,
      modeField,
      mapField,
      presetField,
      maxField,
      scoreField,
      timeField,
    );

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
      const mode = this.createModeSelect.value as GameMode;
      this.syncScoreOptionsForMode(mode);
      const allowPreset = mode === 'tdm' || mode === 'ffa';
      this.createPresetSelect.disabled = !allowPreset;
      if (!allowPreset) {
        this.createPresetSelect.value = 'all';
      }
      if (mode === 'defuse') {
        this.createTimeSelect.value = '1200';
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
    const headers = ['房间名称', '模式 / 规则', '地图', '人数', '目标', '操作'];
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

    // === Enlarged Offline QR Modal ===
    this.qrModalEl = document.createElement('div');
    this.qrModalEl.className = 'lobby-modal-backdrop hidden';
    this.qrModalEl.dataset.testid = 'qr-modal';
    this.qrModalEl.addEventListener('click', (e) => {
      if (e.target === this.qrModalEl) this.closeQrModal();
    });

    const qrCard = document.createElement('div');
    qrCard.className = 'lobby-modal-card qr-modal-card';
    const qrHead = document.createElement('div');
    qrHead.className = 'panel-header';
    this.qrTitleEl = document.createElement('h3');
    this.qrTitleEl.className = 'panel-title';
    this.qrTitleEl.textContent = '手机扫码直连局域网';
    const qrCloseBtn = document.createElement('button');
    qrCloseBtn.type = 'button';
    qrCloseBtn.className = 'mc-btn mc-btn-sm';
    qrCloseBtn.dataset.testid = 'qr-modal-close';
    qrCloseBtn.textContent = '关闭';
    qrCloseBtn.addEventListener('click', () => this.closeQrModal());
    qrHead.append(this.qrTitleEl, qrCloseBtn);

    const qrBody = document.createElement('div');
    qrBody.className = 'qr-modal-body';
    const qrFrame = document.createElement('div');
    qrFrame.className = 'qr-large-frame';
    this.qrLargeCanvas = document.createElement('canvas');
    this.qrLargeCanvas.className = 'qr-large-canvas';
    this.qrLargeCanvas.dataset.testid = 'qr-modal-canvas';
    qrFrame.appendChild(this.qrLargeCanvas);

    this.qrModalUrlEl = document.createElement('div');
    this.qrModalUrlEl.className = 'qr-modal-url';

    this.qrHintEl = document.createElement('div');
    this.qrHintEl.className = 'qr-modal-hint';
    this.qrHintEl.textContent = '同一 Wi-Fi / 局域网下打开手机相机扫码即可直连，100% 离线无需外网。';

    this.qrModalCopyBtn = document.createElement('button');
    this.qrModalCopyBtn.type = 'button';
    this.qrModalCopyBtn.className = 'mc-btn mc-btn-primary';
    this.qrModalCopyBtn.textContent = '复制联机地址';
    this.qrModalCopyBtn.addEventListener('click', () => {
      void this.handleCopyQrModalUrl();
    });

    qrBody.append(qrFrame, this.qrModalUrlEl, this.qrHintEl, this.qrModalCopyBtn);
    qrCard.append(qrHead, qrBody);
    this.qrModalEl.appendChild(qrCard);

    // === Cumulative LAN Stats Modal ===
    this.statsModalEl = document.createElement('div');
    this.statsModalEl.className = 'lobby-modal-backdrop hidden';
    this.statsModalEl.dataset.testid = 'stats-modal';
    this.statsModalEl.addEventListener('click', (e) => {
      if (e.target === this.statsModalEl) this.closeStatsModal();
    });

    const statsCard = document.createElement('div');
    statsCard.className = 'lobby-modal-card stats-modal-card';
    const statsHead = document.createElement('div');
    statsHead.className = 'panel-header';

    const statsHeadLeft = document.createElement('div');
    statsHeadLeft.style.display = 'flex';
    statsHeadLeft.style.alignItems = 'center';
    statsHeadLeft.style.gap = '10px';
    const statsTitle = document.createElement('h3');
    statsTitle.className = 'panel-title';
    statsTitle.textContent = '局域网累计战绩榜';
    this.statsMetaEl = document.createElement('span');
    this.statsMetaEl.className = 'mc-badge mc-badge-ct tabular';
    this.statsMetaEl.textContent = '0 名玩家';
    statsHeadLeft.append(statsTitle, this.statsMetaEl);

    const statsHeadActions = document.createElement('div');
    statsHeadActions.style.display = 'flex';
    statsHeadActions.style.gap = '6px';
    const statsRefreshBtn = document.createElement('button');
    statsRefreshBtn.type = 'button';
    statsRefreshBtn.className = 'mc-btn mc-btn-sm mc-btn-primary';
    statsRefreshBtn.dataset.testid = 'stats-refresh-btn';
    statsRefreshBtn.textContent = '刷新';
    statsRefreshBtn.addEventListener('click', () => this.callbacks.onRefreshStats?.());

    const statsCloseBtn = document.createElement('button');
    statsCloseBtn.type = 'button';
    statsCloseBtn.className = 'mc-btn mc-btn-sm';
    statsCloseBtn.dataset.testid = 'stats-close-btn';
    statsCloseBtn.textContent = '关闭';
    statsCloseBtn.addEventListener('click', () => this.closeStatsModal());
    statsHeadActions.append(statsRefreshBtn, statsCloseBtn);
    statsHead.append(statsHeadLeft, statsHeadActions);

    const statsBody = document.createElement('div');
    statsBody.className = 'panel-body stats-modal-body';
    const statsTable = document.createElement('table');
    statsTable.className = 'sb-table stats-table';
    const statsThead = document.createElement('thead');
    const statsHRow = document.createElement('tr');
    for (const col of ['玩家代号', '击杀', '死亡', 'K/D', '爆头率', '胜场', '场次']) {
      const th = document.createElement('th');
      th.textContent = col;
      statsHRow.appendChild(th);
    }
    statsThead.appendChild(statsHRow);
    this.statsTableBody = document.createElement('tbody');
    statsTable.append(statsThead, this.statsTableBody);

    this.statsEmptyEl = document.createElement('div');
    this.statsEmptyEl.className = 'room-empty-state';
    this.statsEmptyEl.textContent = '暂无局域网累计战绩，打完任意对局即可上榜！';

    statsBody.append(statsTable, this.statsEmptyEl);
    statsCard.append(statsHead, statsBody);
    this.statsModalEl.appendChild(statsCard);

    this.root.append(header, main, this.qrModalEl, this.statsModalEl);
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
    this.closeQrModal();
    this.closeStatsModal();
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
    const merged = mergeAndSortShareUrls(rawUrls);
    const prevActive = this.activeUrl;
    const urlsChanged =
      merged.length !== this.urls.length || merged.some((u, idx) => u !== this.urls[idx]);
    this.urls = merged;
    if (!this.userSelectedUrl || !this.urls.includes(this.activeUrl)) {
      this.activeUrl = this.urls[0];
      this.userSelectedUrl = false;
    }
    if (urlsChanged || this.activeUrl !== prevActive) {
      this.renderLanUrlControl();
    }
    this.lanStatsEl.textContent = `房间 ${info.roomCount} · 在线 ${info.playerCount}`;
  }

  public updateStats(stats: StatsResponse): void {
    const list = Array.isArray(stats.players) ? stats.players : [];
    this.statsMetaEl.textContent = `${list.length} 名玩家`;
    this.statsTableBody.innerHTML = '';

    if (list.length === 0) {
      this.statsEmptyEl.classList.remove('hidden');
      return;
    }
    this.statsEmptyEl.classList.add('hidden');

    list.forEach((rec, idx) => {
      const tr = document.createElement('tr');
      const rank = idx + 1;

      const tdName = document.createElement('td');
      const rankSpan = document.createElement('span');
      rankSpan.className = `sb-rank-pill${rank <= 3 ? ` sb-rank-${rank}` : ''}`;
      rankSpan.textContent = `#${rank}`;
      const nameSpan = document.createElement('span');
      nameSpan.textContent = rec.name;
      tdName.append(rankSpan, nameSpan);

      const tdKills = document.createElement('td');
      tdKills.className = 'tabular';
      tdKills.textContent = String(rec.kills);

      const tdDeaths = document.createElement('td');
      tdDeaths.className = 'tabular';
      tdDeaths.textContent = String(rec.deaths);

      const tdKd = document.createElement('td');
      tdKd.className = 'tabular';
      tdKd.textContent = Number.isFinite(rec.kd) ? rec.kd.toFixed(2) : '0.00';

      const tdHs = document.createElement('td');
      tdHs.className = 'tabular';
      const hsPct = Number.isFinite(rec.hsRate) ? Math.round(rec.hsRate * 100) : 0;
      tdHs.textContent = `${hsPct}%`;

      const tdWins = document.createElement('td');
      tdWins.className = 'tabular';
      tdWins.textContent = String(rec.wins);

      const tdMatches = document.createElement('td');
      tdMatches.className = 'tabular';
      tdMatches.textContent = String(rec.matches);

      tr.append(tdName, tdKills, tdDeaths, tdKd, tdHs, tdWins, tdMatches);
      this.statsTableBody.appendChild(tr);
    });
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
    if (this.qrCopyResetTimer !== null) {
      window.clearTimeout(this.qrCopyResetTimer);
      this.qrCopyResetTimer = null;
    }
    this.root.remove();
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

  private renderQrCanvases(): void {
    renderQrToCanvas(this.qrThumbCanvas, this.activeUrl, {
      size: 72,
      margin: 2,
      darkColor: '#0e131a',
      lightColor: '#ffffff',
    });
    if (!this.qrModalEl.classList.contains('hidden')) {
      renderQrToCanvas(this.qrLargeCanvas, this.activeUrl, {
        size: 224,
        margin: 4,
        darkColor: '#0e131a',
        lightColor: '#ffffff',
      });
      this.qrModalUrlEl.textContent = this.activeUrl;
    }
  }

  private openQrModal(): void {
    this.qrModalEl.classList.remove('hidden');
    this.renderQrCanvases();
  }

  private closeQrModal(): void {
    this.qrModalEl.classList.add('hidden');
  }

  private openStatsModal(): void {
    this.statsModalEl.classList.remove('hidden');
  }

  private closeStatsModal(): void {
    this.statsModalEl.classList.add('hidden');
  }

  private syncScoreOptionsForMode(mode: GameMode): void {
    this.createScoreSelect.innerHTML = '';
    if (mode === 'defuse') {
      this.addOptions(this.createScoreSelect, [
        { value: '5', label: '先赢 5 回合' },
        { value: '8', label: '先赢 8 回合' },
        { value: '12', label: '先赢 12 回合' },
      ]);
      this.createScoreSelect.value = '8';
    } else if (mode === 'gungame') {
      this.addOptions(this.createScoreSelect, [{ value: '10', label: '10 级武器通关' }]);
      this.createScoreSelect.value = '10';
    } else {
      this.addOptions(this.createScoreSelect, [
        { value: '15', label: '15 击杀' },
        { value: '25', label: '25 击杀' },
        { value: '30', label: '30 击杀' },
        { value: '50', label: '50 击杀' },
      ]);
      this.createScoreSelect.value = mode === 'ffa' ? '25' : '30';
    }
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
    const weaponPreset: WeaponPreset =
      mode === 'tdm' || mode === 'ffa'
        ? (this.createPresetSelect.value as WeaponPreset)
        : 'all';
    const roomName =
      this.createNameInput.value.trim().slice(0, 32) ||
      `${getMapShortName(mapId)} ${getModeLabel(mode)}`;
    const maxPlayers = Math.max(2, Math.min(16, Number(this.createMaxSelect.value) || 12));
    const scoreLimit = Math.max(1, Number(this.createScoreSelect.value) || 30);
    const timeLimitSec = Math.max(60, Number(this.createTimeSelect.value) || 600);

    this.createDrawer.classList.add('hidden');
    this.callbacks.onCreateRoom?.({
      name: roomName,
      mapId,
      mode,
      weaponPreset,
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

  private async handleCopyQrModalUrl(): Promise<void> {
    const ok = await copyTextToClipboard(this.activeUrl);
    if (this.qrCopyResetTimer !== null) {
      window.clearTimeout(this.qrCopyResetTimer);
    }
    this.qrModalCopyBtn.textContent = ok ? '已复制地址 ✓' : '复制失败';
    this.qrCopyResetTimer = window.setTimeout(() => {
      this.qrModalCopyBtn.textContent = '复制联机地址';
      this.qrCopyResetTimer = null;
    }, 2000);
  }

  private syncShareModeLabels(): void {
    const isPublicMode = isPublicOrHttpsUrl(this.activeUrl);
    this.lanLabelEl.textContent = isPublicMode ? '公网联机地址' : '局域网联机地址';
    this.qrThumbBtn.setAttribute(
      'aria-label',
      isPublicMode ? '放大公网联机二维码' : '放大局域网二维码',
    );
    this.qrTitleEl.textContent = isPublicMode ? '手机扫码直连公网对战' : '手机扫码直连局域网';
    this.qrHintEl.textContent = isPublicMode
      ? '打开手机相机扫码即可直连公网服务器加入对战，二维码 100% 本地离线生成。'
      : '同一 Wi-Fi / 局域网下打开手机相机扫码即可直连，100% 离线无需外网。';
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
        this.userSelectedUrl = true;
        this.syncShareModeLabels();
        this.renderQrCanvases();
      });
      this.lanUrlWrap.appendChild(select);
    }
    this.syncShareModeLabels();
    this.renderQrCanvases();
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
      const modeStack = document.createElement('div');
      modeStack.className = 'room-badges-wrap';
      const modeBadge = document.createElement('span');
      modeBadge.className = getModeBadgeClass(room.mode);
      modeBadge.textContent = getModeLabel(room.mode);
      modeStack.appendChild(modeBadge);
      if (room.weaponPreset && room.weaponPreset !== 'all') {
        const presetBadge = document.createElement('span');
        presetBadge.className = 'mc-badge mc-badge-preset';
        presetBadge.textContent = getWeaponPresetLabel(room.weaponPreset);
        modeStack.appendChild(presetBadge);
      }
      tdMode.appendChild(modeStack);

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
      if (room.mode === 'defuse') {
        tdLimit.textContent = `${room.scoreLimit} 胜局`;
      } else if (room.mode === 'gungame') {
        tdLimit.textContent = `${room.scoreLimit} 级`;
      } else {
        tdLimit.textContent = `${room.scoreLimit} 杀 · ${Math.round(room.timeLimitSec / 60)}分`;
      }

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

      if (room.mode === 'tdm' || room.mode === 'defuse') {
        const ctBtn = document.createElement('button');
        ctBtn.type = 'button';
        ctBtn.className = 'mc-btn mc-btn-sm mc-btn-ct';
        ctBtn.dataset.testid = 'join-ct-btn';
        ctBtn.textContent = 'CT';
        ctBtn.title = '加入 CT 蓝方';
        ctBtn.disabled = isFull || !this.connected;
        ctBtn.addEventListener('click', () => joinWithTeam('ct'));

        const tBtn = document.createElement('button');
        tBtn.type = 'button';
        tBtn.className = 'mc-btn mc-btn-sm mc-btn-t';
        tBtn.dataset.testid = 'join-t-btn';
        tBtn.textContent = 'T';
        tBtn.title = '加入 T 橙方';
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
        const joinBtn = document.createElement('button');
        joinBtn.type = 'button';
        joinBtn.className = 'mc-btn mc-btn-sm mc-btn-ffa';
        joinBtn.dataset.testid = 'join-room-btn';
        joinBtn.textContent = isFull ? '已满' : '加入房间';
        joinBtn.disabled = isFull || !this.connected;
        joinBtn.addEventListener('click', () => joinWithTeam('ffa'));
        actWrap.appendChild(joinBtn);
      }

      const specBtn = document.createElement('button');
      specBtn.type = 'button';
      specBtn.className = 'mc-btn mc-btn-sm mc-btn-spec';
      specBtn.dataset.testid = 'join-spec-btn';
      specBtn.textContent = '观战';
      specBtn.disabled = isFull || !this.connected;
      specBtn.addEventListener('click', () => joinWithTeam('spec'));
      actWrap.appendChild(specBtn);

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
