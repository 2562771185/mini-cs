import { MAPS, getBombSiteAt, isInBuyZone } from '../../shared/maps';
import type { MapDef, MapId, Vec3 } from '../../shared/maps';
import { EYE_CROUCH_HEIGHT, EYE_HEIGHT } from '../../shared/physics';
import { RADIO_LIST, RADIO_MESSAGES } from '../../shared/protocol';
import type {
  BombSnapshot,
  GameEvent,
  GameMode,
  Loadout,
  MatchState,
  PlayerSnapshot,
  RadioCode,
  RoundEndReason,
  ServerMessage,
  SmokeSnapshot,
  Team,
} from '../../shared/protocol';
import {
  DEFAULT_LOADOUT,
  GUN_GAME_LADDER,
  HELMET_UPGRADE_PRICE,
  KEVLAR_HELMET_PRICE,
  KEVLAR_PRICE,
  WEAPONS,
  getBuyableItemPrice,
  isPrimaryWeapon,
  isSecondaryWeapon,
  isSlotAllowedByPreset,
} from '../../shared/weapons';
import type {
  BuyableItem,
  PrimaryWeaponId,
  SecondaryWeaponId,
  WeaponId,
  WeaponSlot,
} from '../../shared/weapons';
import {
  formatMatchTime,
  getMapShortName,
  getWeaponDisplayName,
  getWeaponShortLabel,
} from './lobby';
import type { BombTouchAction } from './touchControls';

export type KillFeedEntry = Extract<GameEvent, { kind: 'kill' }>;
export type RadioEventEntry = Extract<GameEvent, { kind: 'radio' }>;
export type ChatDisplayMessage = Extract<ServerMessage, { type: 'chat' }>;

export interface HudUpdateState {
  match: MatchState | null;
  localPlayer: PlayerSnapshot | null;
  players: readonly PlayerSnapshot[];
  bomb?: BombSnapshot | null;
  smokes?: readonly SmokeSnapshot[];
  /** Optional client-predicted position for smooth 60fps radar & damage arcs. */
  localPos?: Vec3;
  /** Optional client-predicted yaw (radians, 0 = -Z) for smooth 60fps radar & damage arcs. */
  localYaw?: number;
  /** Dynamic crosshair spread in radians (e.g. 0.005..0.12). */
  spread?: number;
  /** Current local loadout so inactive primary/secondary slot names stay accurate. */
  loadout?: Loadout;
  /** Whether local player currently has spawn protection active. */
  spawnProtected?: boolean;
  /** Optional local RTT ping in ms. */
  pingMs?: number;
  /** Optional frame dt in seconds. */
  dt?: number;
}

export interface HudCallbacks {
  onSendChat?: (text: string) => void;
  onRequestPointerLock?: () => void;
  onChatStateChange?: (open: boolean) => void;
  onSelectSlot?: (slot: WeaponSlot) => void;
  onBuyItem?: (item: BuyableItem) => void;
  onBuyMenuStateChange?: (open: boolean) => void;
  onSendRadio?: (code: RadioCode) => void;
  onRadioStateChange?: (open: boolean) => void;
  onSpectateTarget?: (target: string | 'next' | 'prev' | null) => void;
}

interface ActiveDamageArc {
  id: number;
  el: HTMLDivElement;
  attackerPos: Vec3;
  createdAt: number;
  durationMs: number;
}

interface RadarPing {
  playerId?: string;
  x: number;
  z: number;
  createdAt: number;
  durationMs: number;
}

interface RadarBeacon {
  x: number;
  z: number;
  color: string;
  label?: string;
  createdAt: number;
  durationMs: number;
}

interface KillFeedItemState {
  el: HTMLDivElement;
  createdAt: number;
}

interface ChatItemState {
  el: HTMLDivElement;
  createdAt: number;
}

interface DeathContext {
  killerName: string;
  killerTeam: Team;
  weaponId: WeaponId;
  headshot: boolean;
}

interface BuyItemDef {
  item: BuyableItem;
  label: string;
  sub: string;
}

const BUY_CATEGORIES: ReadonlyArray<{ title: string; items: readonly BuyItemDef[] }> = [
  {
    title: '步枪 & 狙击',
    items: [
      { item: 'ak47', label: 'AK-47', sub: '30发 · 一枪爆头' },
      { item: 'm4a1', label: 'M4A1-S', sub: '30发 · 消音稳控' },
      { item: 'awp', label: 'AWP', sub: '5发 · 重型狙击' },
    ],
  },
  {
    title: '冲锋枪 (SMG)',
    items: [
      { item: 'mp5', label: 'MP5-SD', sub: '30发 · 消音跑打' },
      { item: 'p90', label: 'P90', sub: '50发 · 高射速' },
    ],
  },
  {
    title: '霰弹枪',
    items: [
      { item: 'nova', label: 'Nova', sub: '8发 · 8弹片高赏金' },
      { item: 'xm1014', label: 'XM1014', sub: '7发 · 连发霰弹' },
    ],
  },
  {
    title: '手枪',
    items: [
      { item: 'usp', label: 'USP-S', sub: '12发 · 精准消音' },
      { item: 'deagle', label: 'Deagle', sub: '7发 · 重型手枪' },
    ],
  },
  {
    title: '防具与头盔',
    items: [
      { item: 'kevlar', label: '防弹衣', sub: '100 护甲减伤' },
      { item: 'kevlar_helmet', label: '防弹衣 + 头盔', sub: '100 甲 + 头部防护' },
    ],
  },
  {
    title: '战术投掷物',
    items: [
      { item: 'he', label: '高爆手雷', sub: '范围破片伤害' },
      { item: 'flash', label: '闪光弹', sub: '致盲干扰视野' },
      { item: 'smoke', label: '烟雾弹', sub: '15s 遮蔽视线' },
    ],
  },
];

const MAX_KILLFEED_ITEMS = 5;
const KILLFEED_LIFETIME_MS = 6000;
const KILLFEED_FADE_MS = 500;
const MAX_CHAT_ITEMS = 12;
const CHAT_VISIBLE_IDLE_MS = 10000;
const RADAR_SIZE = 160;
const RADAR_SCALE_PX_PER_M = 3.1;
const RADAR_PING_DURATION_MS = 2400;
const RADAR_BEACON_DURATION_MS = 4500;
const RADAR_MIN_INTERVAL_MS = 33;
const EMPTY_SMOKES: readonly SmokeSnapshot[] = [];

const domTextCache = new WeakMap<Element, string>();
const domClassNameCache = new WeakMap<Element, string>();
const domStyleCache = new WeakMap<HTMLElement, Map<string, string>>();

function setText(el: Element, value: string): void {
  if (domTextCache.get(el) === value) return;
  domTextCache.set(el, value);
  el.textContent = value;
}

function setClassName(el: Element, value: string): void {
  if (domClassNameCache.get(el) === value) return;
  domClassNameCache.set(el, value);
  el.className = value;
}

function setClass(el: Element, cls: string, active: boolean): void {
  if (el.classList.contains(cls) !== active) {
    el.classList.toggle(cls, active);
    domClassNameCache.delete(el);
  }
}

function setStyleProp(el: HTMLElement, prop: string, val: string): void {
  let map = domStyleCache.get(el);
  if (!map) {
    map = new Map<string, string>();
    domStyleCache.set(el, map);
  }
  if (map.get(prop) === val) return;
  map.set(prop, val);
  el.style.setProperty(prop, val);
}

function teamTextClass(team: Team): string {
  if (team === 'ct') return 'team-text-ct';
  if (team === 't') return 'team-text-t';
  if (team === 'spec') return 'team-text-spec';
  return 'team-text-ffa';
}

function teamBadgeClass(team: Team): string {
  if (team === 'ct') return 'mc-badge mc-badge-ct';
  if (team === 't') return 'mc-badge mc-badge-t';
  if (team === 'spec') return 'mc-badge mc-badge-spec';
  return 'mc-badge mc-badge-ffa';
}

function teamShortLabel(team: Team): string {
  if (team === 'ct') return 'CT';
  if (team === 't') return 'T';
  if (team === 'spec') return '观战';
  return 'FFA';
}

function roundReasonText(reason: RoundEndReason): string {
  switch (reason) {
    case 'elimination':
      return '全歼敌方阵营';
    case 'bomb_exploded':
      return 'C4 炸药包成功引爆';
    case 'bomb_defused':
      return 'C4 炸药包已被拆除';
    case 'time_expired':
      return '回合时间耗尽，防守成功';
    case 'draw':
      return '双方战平';
  }
}

export class HudView {
  private readonly layer: HTMLDivElement;
  private readonly pointerLockBanner: HTMLDivElement;
  private readonly buyModalLayer: HTMLDivElement;
  private readonly callbacks: HudCallbacks;

  private visible = false;
  private pointerLocked = false;
  private pauseMenuOpen = false;
  private matchEnded = false;
  private chatOpen = false;
  private buyMenuOpen = false;
  private radioMenuOpen = false;
  private touchEditorOpen = false;
  private spectating = false;
  private touchMode = false;
  private lastSlotTouchMs = 0;

  private localPlayerId: string | null = null;
  private currentLoadout: Loadout = { ...DEFAULT_LOADOUT };
  private roomLoadout: Loadout | null = null;
  private defuseOwnedPrimary: PrimaryWeaponId | null = null;
  private defuseOwnedSecondary: SecondaryWeaponId | null = null;
  private currentMap: MapDef | null = null;
  private lastLocalPos: Vec3 = { x: 0, y: 0, z: 0 };
  private lastLocalYaw = 0;
  private lastLocalScoped = false;
  private lastLocalTeam: Team = 'ffa';
  private lastMode: GameMode = 'tdm';
  private lastPlayers: readonly PlayerSnapshot[] = [];
  private lastLocalPlayer: PlayerSnapshot | null = null;
  private lastMatch: MatchState | null = null;
  private lastBomb: BombSnapshot | null = null;
  private lastSmokes: readonly SmokeSnapshot[] = EMPTY_SMOKES;
  private currentBombTouchAction: BombTouchAction = null;
  private currentBuyAvailable = false;

  // Animation states (driven synchronously inside main.ts rAF via update())
  private currentSpreadGap = 6;
  private targetSpreadGap = 6;
  private appliedSpreadGap = -1;
  private hitmarkerStart = 0;
  private hitmarkerDuration = 140;
  private hitmarkerHeadshot = false;
  private flashStart = 0;
  private flashDurationMs = 0;
  private flashIntensity = 0;
  private hurtVignetteUntil = 0;
  private multiKillUntil = 0;
  private roundBannerUntil = 0;
  private nextDamageId = 1;
  private damageArcs: ActiveDamageArc[] = [];
  private radarPings: RadarPing[] = [];
  private radarBeacons: RadarBeacon[] = [];
  private killItems: KillFeedItemState[] = [];
  private chatItems: ChatItemState[] = [];
  private deathContext: DeathContext | null = null;

  // Offscreen static radar cache & 30Hz throttle
  private readonly radarDpr: number;
  private radarFovGrad: CanvasGradient | null = null;
  private radarMapCanvas: HTMLCanvasElement | null = null;
  private radarMapOriginX = 0;
  private radarMapOriginZ = 0;
  private radarMapWorldW = 0;
  private radarMapWorldD = 0;
  private lastRadarRenderMs = 0;
  private readonly radarProjOut = { rx: 0, ry: 0, clamped: false };

  // DOM refs
  private readonly flashOverlay: HTMLDivElement;
  private readonly smokeOverlay: HTMLDivElement;
  private readonly hurtVignette: HTMLDivElement;
  private readonly scopeEl: HTMLDivElement;
  private readonly crosshairEl: HTMLDivElement;
  private readonly hitmarkerEl: HTMLDivElement;
  private readonly hitmarkerSvg: SVGSVGElement;
  private readonly damageRingEl: HTMLDivElement;

  // Top bar refs
  private readonly topLeftBox: HTMLDivElement;
  private readonly topLeftLabel: HTMLDivElement;
  private readonly topLeftVal: HTMLDivElement;
  private readonly topRightBox: HTMLDivElement;
  private readonly topRightLabel: HTMLDivElement;
  private readonly topRightVal: HTMLDivElement;
  private readonly timerEl: HTMLDivElement;
  private readonly matchMetaEl: HTMLDivElement;

  // Radar refs
  private readonly radarCanvas: HTMLCanvasElement;
  private readonly radarCtx: CanvasRenderingContext2D | null;
  private readonly radarCaption: HTMLDivElement;

  // Killfeed
  private readonly killfeedEl: HTMLDivElement;

  // Vitality + Armor + Money refs
  private readonly vitalityEl: HTMLDivElement;
  private readonly teamBadgeEl: HTMLSpanElement;
  private readonly spawnProtEl: HTMLSpanElement;
  private readonly hpValueEl: HTMLSpanElement;
  private readonly hpFillEl: HTMLDivElement;
  private readonly armorValEl: HTMLSpanElement;
  private readonly helmetTagEl: HTMLSpanElement;
  private readonly moneyBadgeEl: HTMLSpanElement;

  // Weapon & slot strip refs (1-7)
  private readonly weaponDockEl: HTMLDivElement;
  private readonly weaponNameEl: HTMLDivElement;
  private readonly ammoMagEl: HTMLSpanElement;
  private readonly ammoSepEl: HTMLSpanElement;
  private readonly ammoReserveEl: HTMLSpanElement;
  private readonly reloadWrapEl: HTMLDivElement;
  private readonly reloadTimeEl: HTMLSpanElement;
  private readonly reloadFillEl: HTMLDivElement;
  private readonly slotElements: Map<WeaponSlot, HTMLDivElement> = new Map();
  private readonly slotNameElements: Map<WeaponSlot, HTMLSpanElement> = new Map();
  private readonly slotCountElements: Map<WeaponSlot, HTMLSpanElement> = new Map();

  // Death banner refs
  private readonly deathBannerEl: HTMLDivElement;
  private readonly deathKillerNameEl: HTMLSpanElement;
  private readonly deathWeaponEl: HTMLSpanElement;
  private readonly deathHsEl: HTMLSpanElement;
  private readonly deathTimerEl: HTMLSpanElement;
  private readonly deathHintEl: HTMLDivElement;

  // Defuse Bomb prompt, progress, round banner, multikill, spectator, radio
  private readonly bombPromptEl: HTMLDivElement;
  private readonly bombProgressEl: HTMLDivElement;
  private readonly bombProgressLabelEl: HTMLDivElement;
  private readonly bombProgressFillEl: HTMLDivElement;
  private readonly roundBannerEl: HTMLDivElement;
  private readonly roundBannerTitleEl: HTMLDivElement;
  private readonly roundBannerSubEl: HTMLDivElement;
  private readonly multiKillEl: HTMLDivElement;
  private readonly multiKillMainEl: HTMLDivElement;
  private readonly multiKillSubEl: HTMLDivElement;
  private readonly spectatorBannerEl: HTMLDivElement;
  private readonly specTargetNameEl: HTMLSpanElement;
  private readonly specTargetMetaEl: HTMLSpanElement;
  private readonly radioMenuEl: HTMLDivElement;

  // Buy Menu Modal refs
  private readonly buyMoneyEl: HTMLSpanElement;
  private readonly buyStatusEl: HTMLSpanElement;
  private readonly buyItemButtons: Map<
    BuyableItem,
    { btn: HTMLButtonElement; priceEl: HTMLSpanElement; statusEl: HTMLSpanElement }
  > = new Map();

  // Chat refs
  private readonly chatContainerEl: HTMLDivElement;
  private readonly chatMessagesEl: HTMLDivElement;
  private readonly chatInputRowEl: HTMLFormElement;
  private readonly chatInputEl: HTMLInputElement;

  constructor(parent: HTMLElement, callbacks: HudCallbacks) {
    this.callbacks = callbacks;

    this.layer = document.createElement('div');
    this.layer.className = 'hud-layer hidden';
    this.layer.dataset.testid = 'hud-layer';

    // 1. Flashbang overlay
    this.flashOverlay = document.createElement('div');
    this.flashOverlay.className = 'hud-flash-overlay';
    this.flashOverlay.dataset.testid = 'hud-flash';

    // 2. Hurt vignette
    this.hurtVignette = document.createElement('div');
    this.hurtVignette.className = 'hud-hurt-vignette';

    // 3. AWP Sniper Scope Overlay
    this.scopeEl = document.createElement('div');
    this.scopeEl.className = 'hud-scope hidden';
    this.scopeEl.dataset.testid = 'hud-scope';
    this.scopeEl.style.background =
      'radial-gradient(circle at center, rgba(165, 220, 255, 0.03) 0%, rgba(10, 18, 28, 0.05) 37.5vmin, rgba(0, 0, 0, 0.72) 40.6vmin, #000000 41.3vmin, #000000 100%)';
    this.scopeEl.innerHTML = this.buildScopeSvgMarkup();

    // 3b. In-Smoke Fullscreen Fog Overlay (z-index 21: above scope, below core HUD)
    this.smokeOverlay = document.createElement('div');
    this.smokeOverlay.className = 'hud-smoke-overlay';
    this.smokeOverlay.dataset.testid = 'hud-smoke-overlay';

    // 4. Dynamic CS Crosshair
    this.crosshairEl = document.createElement('div');
    this.crosshairEl.className = 'hud-crosshair';
    this.crosshairEl.dataset.testid = 'hud-crosshair';
    this.crosshairEl.innerHTML = `
      <span class="xhair-bar xhair-top"></span>
      <span class="xhair-bar xhair-bottom"></span>
      <span class="xhair-bar xhair-left"></span>
      <span class="xhair-bar xhair-right"></span>
      <span class="xhair-dot"></span>
    `;

    // 5. Hitmarker
    this.hitmarkerEl = document.createElement('div');
    this.hitmarkerEl.className = 'hud-hitmarker';
    this.hitmarkerEl.dataset.testid = 'hud-hitmarker';
    this.hitmarkerEl.innerHTML = `
      <svg viewBox="0 0 32 32" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round">
        <line x1="6" y1="6" x2="12" y2="12" />
        <line x1="26" y1="6" x2="20" y2="12" />
        <line x1="6" y1="26" x2="12" y2="20" />
        <line x1="26" y1="26" x2="20" y2="20" />
      </svg>
    `;
    this.hitmarkerSvg = this.hitmarkerEl.querySelector('svg') as SVGSVGElement;

    // 6. Directional Damage Ring
    this.damageRingEl = document.createElement('div');
    this.damageRingEl.className = 'hud-damage-ring';

    // 7. Top Match Status Bar
    const topBar = document.createElement('div');
    topBar.className = 'hud-top-bar';
    topBar.dataset.testid = 'hud-top-bar';

    this.topLeftBox = document.createElement('div');
    this.topLeftBox.className = 'hud-score-box score-ct';
    this.topLeftLabel = document.createElement('div');
    this.topLeftLabel.className = 'hud-score-label';
    this.topLeftLabel.textContent = 'CT 蓝方';
    this.topLeftVal = document.createElement('div');
    this.topLeftVal.className = 'hud-score-value team-text-ct tabular';
    this.topLeftVal.textContent = '0';
    this.topLeftBox.append(this.topLeftLabel, this.topLeftVal);

    const centerClock = document.createElement('div');
    centerClock.className = 'hud-center-clock';
    this.timerEl = document.createElement('div');
    this.timerEl.className = 'hud-timer tabular';
    this.timerEl.textContent = '10:00';
    this.matchMetaEl = document.createElement('div');
    this.matchMetaEl.className = 'hud-match-meta';
    this.matchMetaEl.textContent = '迷你沙漠 · 目标 30';
    centerClock.append(this.timerEl, this.matchMetaEl);

    this.topRightBox = document.createElement('div');
    this.topRightBox.className = 'hud-score-box score-t';
    this.topRightLabel = document.createElement('div');
    this.topRightLabel.className = 'hud-score-label';
    this.topRightLabel.textContent = 'T 橙方';
    this.topRightVal = document.createElement('div');
    this.topRightVal.className = 'hud-score-value team-text-t tabular';
    this.topRightVal.textContent = '0';
    this.topRightBox.append(this.topRightLabel, this.topRightVal);

    topBar.append(this.topLeftBox, centerClock, this.topRightBox);

    // 8. Top-Left Tactical Radar
    const radarWrap = document.createElement('div');
    radarWrap.className = 'hud-radar-wrap';

    const radarFrame = document.createElement('div');
    radarFrame.className = 'hud-radar-frame';
    this.radarCanvas = document.createElement('canvas');
    this.radarCanvas.className = 'hud-radar-canvas';
    this.radarCanvas.dataset.testid = 'hud-radar';
    this.radarDpr = Math.min(window.devicePixelRatio || 1, 2);
    this.radarCanvas.width = RADAR_SIZE * this.radarDpr;
    this.radarCanvas.height = RADAR_SIZE * this.radarDpr;
    this.radarCtx = this.radarCanvas.getContext('2d');
    if (this.radarCtx) {
      this.radarCtx.scale(this.radarDpr, this.radarDpr);
      const half = RADAR_SIZE / 2;
      const fovGrad = this.radarCtx.createRadialGradient(half, half, 2, half, half, 56);
      fovGrad.addColorStop(0, 'rgba(78, 168, 222, 0.34)');
      fovGrad.addColorStop(1, 'rgba(78, 168, 222, 0.0)');
      this.radarFovGrad = fovGrad;
    }
    radarFrame.appendChild(this.radarCanvas);

    this.radarCaption = document.createElement('div');
    this.radarCaption.className = 'hud-radar-caption';
    this.radarCaption.textContent = '战术雷达';
    radarWrap.append(radarFrame, this.radarCaption);

    // 9. Top-Right Killfeed
    this.killfeedEl = document.createElement('div');
    this.killfeedEl.className = 'hud-killfeed';
    this.killfeedEl.dataset.testid = 'hud-killfeed';

    // 10. Bottom-Left Vitality + Armor + Money Panel
    this.vitalityEl = document.createElement('div');
    this.vitalityEl.className = 'hud-vitality';
    this.vitalityEl.dataset.testid = 'hud-vitality';

    const vitTop = document.createElement('div');
    vitTop.className = 'hud-vitality-top';

    const hpGroup = document.createElement('div');
    hpGroup.className = 'hud-hp-group';
    const hpLabel = document.createElement('span');
    hpLabel.className = 'hud-hp-label';
    hpLabel.textContent = 'HP';
    this.hpValueEl = document.createElement('span');
    this.hpValueEl.className = 'hud-hp-value tabular';
    this.hpValueEl.textContent = '100';
    hpGroup.append(hpLabel, this.hpValueEl);

    const badgeRight = document.createElement('div');
    badgeRight.style.display = 'flex';
    badgeRight.style.alignItems = 'center';
    badgeRight.style.gap = '6px';

    this.spawnProtEl = document.createElement('span');
    this.spawnProtEl.className = 'spawn-prot-pill hidden';
    this.spawnProtEl.textContent = '出生保护';

    this.teamBadgeEl = document.createElement('span');
    this.teamBadgeEl.className = 'mc-badge mc-badge-ct';
    this.teamBadgeEl.textContent = 'CT';

    badgeRight.append(this.spawnProtEl, this.teamBadgeEl);
    vitTop.append(hpGroup, badgeRight);

    const hpTrack = document.createElement('div');
    hpTrack.className = 'hud-hp-track';
    this.hpFillEl = document.createElement('div');
    this.hpFillEl.className = 'hud-hp-fill';
    hpTrack.appendChild(this.hpFillEl);

    const vitSubRow = document.createElement('div');
    vitSubRow.className = 'hud-vitality-sub';

    const armorChip = document.createElement('span');
    armorChip.className = 'hud-armor-chip tabular';
    armorChip.dataset.testid = 'hud-armor';
    this.armorValEl = document.createElement('span');
    this.armorValEl.textContent = '甲 100';
    this.helmetTagEl = document.createElement('span');
    this.helmetTagEl.className = 'hud-helmet-tag';
    this.helmetTagEl.textContent = '头盔';
    armorChip.append(this.armorValEl, this.helmetTagEl);

    this.moneyBadgeEl = document.createElement('span');
    this.moneyBadgeEl.className = 'hud-money-chip tabular hidden';
    this.moneyBadgeEl.dataset.testid = 'hud-money';
    this.moneyBadgeEl.textContent = '$800';

    vitSubRow.append(armorChip, this.moneyBadgeEl);

    this.vitalityEl.append(vitTop, hpTrack, vitSubRow);

    // 11. Bottom-Right Weapon & Slot Strip (Slots 1–7)
    this.weaponDockEl = document.createElement('div');
    this.weaponDockEl.className = 'hud-weapon-dock';
    this.weaponDockEl.dataset.testid = 'hud-weapon';

    const slotStrip = document.createElement('div');
    slotStrip.className = 'hud-slot-strip';
    const slotDefs: ReadonlyArray<{ slot: WeaponSlot; defaultLabel: string; hasCount: boolean }> = [
      { slot: 1, defaultLabel: 'AK-47', hasCount: false },
      { slot: 2, defaultLabel: 'Deagle', hasCount: false },
      { slot: 3, defaultLabel: '战术刀', hasCount: false },
      { slot: 4, defaultLabel: '高爆雷', hasCount: true },
      { slot: 5, defaultLabel: '闪光弹', hasCount: true },
      { slot: 6, defaultLabel: '烟雾弹', hasCount: true },
      { slot: 7, defaultLabel: 'C4', hasCount: false },
    ];
    for (const def of slotDefs) {
      const item = document.createElement('div');
      item.className = def.slot === 7 ? 'hud-slot-item hud-slot-c4 hidden' : 'hud-slot-item';
      item.dataset.slot = String(def.slot);
      item.dataset.testid = `hud-slot-${def.slot}`;

      const nameSpan = document.createElement('span');
      nameSpan.className = 'hud-slot-label';
      nameSpan.textContent = def.defaultLabel;
      this.slotNameElements.set(def.slot, nameSpan);

      const numSpan = document.createElement('span');
      numSpan.className = 'hud-slot-num';
      numSpan.textContent = String(def.slot);

      item.append(nameSpan);
      if (def.hasCount) {
        const countSpan = document.createElement('span');
        countSpan.className = 'hud-slot-count tabular';
        countSpan.textContent = '1';
        this.slotCountElements.set(def.slot, countSpan);
        item.appendChild(countSpan);
      }
      item.appendChild(numSpan);

      item.addEventListener(
        'touchstart',
        (e) => {
          if (!this.touchMode) return;
          if (e.cancelable) e.preventDefault();
          e.stopPropagation();
          this.lastSlotTouchMs = performance.now();
          this.callbacks.onSelectSlot?.(def.slot);
        },
        { passive: false },
      );
      item.addEventListener('click', (e) => {
        if (!this.touchMode) return;
        if (performance.now() - this.lastSlotTouchMs < 450) return;
        e.stopPropagation();
        this.callbacks.onSelectSlot?.(def.slot);
      });

      this.slotElements.set(def.slot, item);
      slotStrip.appendChild(item);
    }

    const ammoPanel = document.createElement('div');
    ammoPanel.className = 'hud-ammo-panel';

    this.weaponNameEl = document.createElement('div');
    this.weaponNameEl.className = 'hud-weapon-name';
    this.weaponNameEl.textContent = 'AK-47';

    const ammoNums = document.createElement('div');
    ammoNums.className = 'hud-ammo-numbers tabular';
    this.ammoMagEl = document.createElement('span');
    this.ammoMagEl.className = 'hud-ammo-mag';
    this.ammoMagEl.textContent = '30';
    this.ammoSepEl = document.createElement('span');
    this.ammoSepEl.className = 'hud-ammo-sep';
    this.ammoSepEl.textContent = '/';
    this.ammoReserveEl = document.createElement('span');
    this.ammoReserveEl.className = 'hud-ammo-reserve';
    this.ammoReserveEl.textContent = '90';
    ammoNums.append(this.ammoMagEl, this.ammoSepEl, this.ammoReserveEl);

    this.reloadWrapEl = document.createElement('div');
    this.reloadWrapEl.className = 'hud-reload-wrap';
    const reloadLabelRow = document.createElement('div');
    reloadLabelRow.className = 'hud-reload-label';
    const reloadTitle = document.createElement('span');
    reloadTitle.textContent = '换弹中';
    this.reloadTimeEl = document.createElement('span');
    this.reloadTimeEl.className = 'tabular';
    this.reloadTimeEl.textContent = '0.0s';
    reloadLabelRow.append(reloadTitle, this.reloadTimeEl);

    const reloadTrack = document.createElement('div');
    reloadTrack.className = 'hud-reload-track';
    this.reloadFillEl = document.createElement('div');
    this.reloadFillEl.className = 'hud-reload-fill';
    reloadTrack.appendChild(this.reloadFillEl);
    this.reloadWrapEl.append(reloadLabelRow, reloadTrack);

    ammoPanel.append(this.weaponNameEl, ammoNums, this.reloadWrapEl);
    this.weaponDockEl.append(slotStrip, ammoPanel);

    // 12. Death / Respawn Banner
    this.deathBannerEl = document.createElement('div');
    this.deathBannerEl.className = 'hud-death-banner hidden';
    this.deathBannerEl.dataset.testid = 'hud-death-banner';

    const deathTitle = document.createElement('div');
    deathTitle.className = 'death-title';
    deathTitle.textContent = '你已被击杀';

    const killerRow = document.createElement('div');
    killerRow.className = 'death-killer-row';
    const byLabel = document.createElement('span');
    byLabel.style.color = 'var(--text-secondary)';
    byLabel.style.fontSize = '13px';
    byLabel.textContent = '击杀者';
    this.deathKillerNameEl = document.createElement('span');
    this.deathWeaponEl = document.createElement('span');
    this.deathWeaponEl.className = 'kf-weapon';
    this.deathHsEl = document.createElement('span');
    this.deathHsEl.className = 'kf-hs hidden';
    this.deathHsEl.textContent = '爆头';
    killerRow.append(byLabel, this.deathKillerNameEl, this.deathWeaponEl, this.deathHsEl);

    const respawnRow = document.createElement('div');
    respawnRow.className = 'death-respawn-row';
    const rPrefix = document.createElement('span');
    rPrefix.textContent = '将于';
    this.deathTimerEl = document.createElement('span');
    this.deathTimerEl.className = 'death-respawn-time tabular';
    this.deathTimerEl.textContent = '2.5s';
    const rSuffix = document.createElement('span');
    rSuffix.textContent = '后自动复活';
    respawnRow.append(rPrefix, this.deathTimerEl, rSuffix);

    this.deathHintEl = document.createElement('div');
    this.deathHintEl.className = 'death-hint';
    this.deathHintEl.textContent = '按 B 切换武器配置';

    this.deathBannerEl.append(deathTitle, killerRow, respawnRow, this.deathHintEl);

    // 13. C4 Action Prompt & Progress Bar
    this.bombPromptEl = document.createElement('div');
    this.bombPromptEl.className = 'hud-bomb-prompt hidden';
    this.bombPromptEl.dataset.testid = 'hud-bomb-prompt';

    this.bombProgressEl = document.createElement('div');
    this.bombProgressEl.className = 'hud-bomb-progress hidden';
    this.bombProgressEl.dataset.testid = 'hud-bomb-progress';
    this.bombProgressLabelEl = document.createElement('div');
    this.bombProgressLabelEl.className = 'hud-bomb-progress-label';
    const bombProgTrack = document.createElement('div');
    bombProgTrack.className = 'hud-bomb-progress-track';
    this.bombProgressFillEl = document.createElement('div');
    this.bombProgressFillEl.className = 'hud-bomb-progress-fill';
    bombProgTrack.appendChild(this.bombProgressFillEl);
    this.bombProgressEl.append(this.bombProgressLabelEl, bombProgTrack);

    // 14. Round End Short Banner
    this.roundBannerEl = document.createElement('div');
    this.roundBannerEl.className = 'hud-round-banner hidden';
    this.roundBannerEl.dataset.testid = 'hud-round-banner';
    this.roundBannerTitleEl = document.createElement('div');
    this.roundBannerTitleEl.className = 'hud-round-banner-title';
    this.roundBannerSubEl = document.createElement('div');
    this.roundBannerSubEl.className = 'hud-round-banner-sub';
    this.roundBannerEl.append(this.roundBannerTitleEl, this.roundBannerSubEl);

    // 15. Multi-Kill Streak Banner
    this.multiKillEl = document.createElement('div');
    this.multiKillEl.className = 'hud-multikill hidden';
    this.multiKillEl.dataset.testid = 'hud-multikill';
    this.multiKillMainEl = document.createElement('div');
    this.multiKillMainEl.className = 'hud-multikill-main';
    this.multiKillSubEl = document.createElement('div');
    this.multiKillSubEl.className = 'hud-multikill-sub';
    this.multiKillEl.append(this.multiKillMainEl, this.multiKillSubEl);

    // 16. Spectator Banner
    this.spectatorBannerEl = document.createElement('div');
    this.spectatorBannerEl.className = 'hud-spectator-banner hidden';
    this.spectatorBannerEl.dataset.testid = 'spectator-banner';

    const specPrevBtn = document.createElement('button');
    specPrevBtn.type = 'button';
    specPrevBtn.className = 'mc-btn mc-btn-sm spec-nav-btn';
    specPrevBtn.dataset.testid = 'spec-prev-btn';
    specPrevBtn.textContent = '◀ 上一个';
    specPrevBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onSpectateTarget?.('prev');
    });

    const specCenter = document.createElement('div');
    specCenter.className = 'spec-center';
    const specTop = document.createElement('div');
    specTop.className = 'spec-top-line';
    const specTag = document.createElement('span');
    specTag.className = 'mc-badge mc-badge-spec';
    specTag.textContent = '观战视角';
    this.specTargetNameEl = document.createElement('span');
    this.specTargetNameEl.className = 'spec-target-name';
    this.specTargetNameEl.textContent = '等待存活目标';
    specTop.append(specTag, this.specTargetNameEl);

    this.specTargetMetaEl = document.createElement('div');
    this.specTargetMetaEl.className = 'spec-target-meta';
    this.specTargetMetaEl.textContent = '点击左/右键或按 Space 切换目标';
    specCenter.append(specTop, this.specTargetMetaEl);

    const specNextBtn = document.createElement('button');
    specNextBtn.type = 'button';
    specNextBtn.className = 'mc-btn mc-btn-sm spec-nav-btn';
    specNextBtn.dataset.testid = 'spec-next-btn';
    specNextBtn.textContent = '下一个 ▶';
    specNextBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onSpectateTarget?.('next');
    });

    this.spectatorBannerEl.append(specPrevBtn, specCenter, specNextBtn);

    // 17. Tactical Radio Panel (Z key or Touch Radio button)
    this.radioMenuEl = document.createElement('div');
    this.radioMenuEl.className = 'hud-radio-menu hidden';
    this.radioMenuEl.dataset.testid = 'radio-menu';

    const radioHeader = document.createElement('div');
    radioHeader.className = 'hud-radio-header';
    const radioTitle = document.createElement('span');
    radioTitle.textContent = '战术无线电 (1-7)';
    const radioClose = document.createElement('button');
    radioClose.type = 'button';
    radioClose.className = 'hud-radio-close';
    radioClose.textContent = '✕';
    radioClose.addEventListener('click', (e) => {
      e.stopPropagation();
      this.closeRadioMenu();
    });
    radioHeader.append(radioTitle, radioClose);

    const radioListEl = document.createElement('div');
    radioListEl.className = 'hud-radio-list';
    RADIO_LIST.forEach((def, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hud-radio-item';
      btn.dataset.testid = `radio-item-${def.code}`;
      const num = document.createElement('span');
      num.className = 'keycap';
      num.textContent = String(idx + 1);
      const lbl = document.createElement('span');
      lbl.textContent = def.label;
      btn.append(num, lbl);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.callbacks.onSendRadio?.(def.code);
        this.closeRadioMenu();
      });
      radioListEl.appendChild(btn);
    });
    this.radioMenuEl.append(radioHeader, radioListEl);

    // 18. In-Game Chat & Radio Feed Box
    this.chatContainerEl = document.createElement('div');
    this.chatContainerEl.className = 'hud-chat';
    this.chatContainerEl.dataset.testid = 'hud-chat';

    this.chatMessagesEl = document.createElement('div');
    this.chatMessagesEl.className = 'hud-chat-messages';

    this.chatInputRowEl = document.createElement('form');
    this.chatInputRowEl.className = 'hud-chat-input-row hidden';

    this.chatInputEl = document.createElement('input');
    this.chatInputEl.type = 'text';
    this.chatInputEl.className = 'hud-chat-input';
    this.chatInputEl.maxLength = 120;
    this.chatInputEl.placeholder = '输入聊天消息，按 Enter 发送，Esc 取消…';
    this.chatInputEl.dataset.testid = 'chat-input';

    const chatSendBtn = document.createElement('button');
    chatSendBtn.type = 'submit';
    chatSendBtn.className = 'mc-btn mc-btn-sm mc-btn-primary';
    chatSendBtn.textContent = '发送';

    this.chatInputRowEl.append(this.chatInputEl, chatSendBtn);
    this.chatContainerEl.append(this.chatMessagesEl, this.chatInputRowEl);

    this.chatInputRowEl.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.chatInputEl.value.trim();
      if (text) {
        this.callbacks.onSendChat?.(text);
      }
      this.closeChatInput();
    });

    this.chatInputEl.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        this.closeChatInput();
      }
    });
    this.chatInputEl.addEventListener('keyup', (e) => {
      e.stopPropagation();
    });

    // Assemble HUD Layer
    this.layer.append(
      this.hurtVignette,
      this.scopeEl,
      this.smokeOverlay,
      this.crosshairEl,
      this.damageRingEl,
      this.hitmarkerEl,
      topBar,
      radarWrap,
      this.killfeedEl,
      this.multiKillEl,
      this.roundBannerEl,
      this.bombPromptEl,
      this.bombProgressEl,
      this.radioMenuEl,
      this.chatContainerEl,
      this.vitalityEl,
      this.weaponDockEl,
      this.deathBannerEl,
      this.spectatorBannerEl,
      this.flashOverlay,
    );

    // 19. Click-to-Play / Pointer Lock Banner
    this.pointerLockBanner = document.createElement('div');
    this.pointerLockBanner.className = 'pointer-lock-banner hidden';
    this.pointerLockBanner.dataset.testid = 'pointer-lock-banner';

    const lockCard = document.createElement('div');
    lockCard.className = 'pointer-lock-card';
    const lockTitle = document.createElement('div');
    lockTitle.className = 'pointer-lock-title';
    lockTitle.textContent = '点击画面锁定鼠标开始对战 · ESC 打开菜单';
    const lockSub = document.createElement('div');
    lockSub.className = 'pointer-lock-sub';
    lockSub.textContent = 'B 买枪/换装 · Z 无线电 · F 检视 · Tab 记分板 · T 聊天';
    lockCard.append(lockTitle, lockSub);
    this.pointerLockBanner.appendChild(lockCard);

    this.pointerLockBanner.addEventListener('click', () => {
      this.callbacks.onRequestPointerLock?.();
    });

    // 20. Defuse Buy Menu Modal (B key / Touch Shop button)
    this.buyModalLayer = document.createElement('div');
    this.buyModalLayer.className = 'buy-modal-layer hidden';
    this.buyModalLayer.dataset.testid = 'buy-menu';
    this.buyModalLayer.addEventListener('click', (e) => {
      if (e.target === this.buyModalLayer) {
        this.closeBuyMenu();
      }
    });

    const buyCard = document.createElement('div');
    buyCard.className = 'buy-modal-card';

    const buyHeader = document.createElement('div');
    buyHeader.className = 'buy-modal-header';

    const buyTitleGroup = document.createElement('div');
    buyTitleGroup.className = 'buy-title-group';
    const buyTitle = document.createElement('h2');
    buyTitle.className = 'pause-title';
    buyTitle.textContent = '战术军械商店';
    this.buyMoneyEl = document.createElement('span');
    this.buyMoneyEl.className = 'buy-money-val tabular';
    this.buyMoneyEl.dataset.testid = 'buy-menu-money';
    this.buyMoneyEl.textContent = '$800';
    this.buyStatusEl = document.createElement('span');
    this.buyStatusEl.className = 'buy-status-hint';
    this.buyStatusEl.textContent = '购买期开放中';
    buyTitleGroup.append(buyTitle, this.buyMoneyEl, this.buyStatusEl);

    const buyCloseBtn = document.createElement('button');
    buyCloseBtn.type = 'button';
    buyCloseBtn.className = 'mc-btn mc-btn-sm mc-btn-primary';
    buyCloseBtn.dataset.testid = 'buy-menu-close';
    buyCloseBtn.textContent = '关闭 (B)';
    buyCloseBtn.addEventListener('click', () => this.closeBuyMenu());
    buyHeader.append(buyTitleGroup, buyCloseBtn);

    const buyBody = document.createElement('div');
    buyBody.className = 'buy-modal-body';

    for (const cat of BUY_CATEGORIES) {
      const catBox = document.createElement('div');
      catBox.className = 'buy-category';
      const catTitle = document.createElement('div');
      catTitle.className = 'buy-category-title';
      catTitle.textContent = cat.title;

      const list = document.createElement('div');
      list.className = 'buy-items-list';

      for (const def of cat.items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'buy-item-btn';
        btn.dataset.testid = `buy-item-${def.item}`;

        const topRow = document.createElement('div');
        topRow.className = 'buy-item-top';
        const nameSpan = document.createElement('span');
        nameSpan.className = 'buy-item-name';
        nameSpan.textContent = def.label;
        const priceSpan = document.createElement('span');
        priceSpan.className = 'buy-item-price tabular';
        priceSpan.textContent = `$${getBuyableItemPrice(def.item)}`;
        topRow.append(nameSpan, priceSpan);

        const bottomRow = document.createElement('div');
        bottomRow.className = 'buy-item-bottom';
        const subSpan = document.createElement('span');
        subSpan.className = 'buy-item-sub';
        subSpan.textContent = def.sub;
        const statusSpan = document.createElement('span');
        statusSpan.className = 'buy-item-owned';
        bottomRow.append(subSpan, statusSpan);

        btn.append(topRow, bottomRow);
        btn.addEventListener('click', () => {
          this.callbacks.onBuyItem?.(def.item);
        });

        this.buyItemButtons.set(def.item, { btn, priceEl: priceSpan, statusEl: statusSpan });
        list.appendChild(btn);
      }

      catBox.append(catTitle, list);
      buyBody.appendChild(catBox);
    }

    buyCard.append(buyHeader, buyBody);
    this.buyModalLayer.appendChild(buyCard);

    parent.append(this.layer, this.pointerLockBanner, this.buyModalLayer);
  }

  public show(): void {
    this.visible = true;
    this.appliedSpreadGap = -1;
    this.lastRadarRenderMs = 0;
    setClass(this.layer, 'hidden', false);
    this.updatePointerLockBanner();
    this.renderRadar(performance.now());
  }

  public hide(): void {
    this.visible = false;
    this.touchEditorOpen = false;
    this.spectating = false;
    this.roomLoadout = null;
    this.defuseOwnedPrimary = null;
    this.defuseOwnedSecondary = null;
    setClass(this.layer, 'hidden', true);
    setClass(this.pointerLockBanner, 'hidden', true);
    this.closeChatInput();
    this.closeBuyMenu();
    this.closeRadioMenu();
    this.resetMatchEffects();
  }

  public setLocalPlayerId(id: string | null): void {
    this.localPlayerId = id;
  }

  public setLoadout(loadout: Loadout): void {
    this.currentLoadout = { ...loadout };
    this.updateSlotLabels(this.lastMatch, this.lastLocalPlayer);
  }

  public setRoomLoadout(loadout: Loadout | null): void {
    this.roomLoadout = loadout ? { ...loadout } : null;
    if (!loadout) {
      this.defuseOwnedPrimary = null;
      this.defuseOwnedSecondary = null;
    } else if (this.lastMatch?.mode === 'defuse') {
      this.defuseOwnedPrimary = this.lastLocalPlayer?.hasPrimary === false ? null : loadout.primary;
      this.defuseOwnedSecondary = loadout.secondary;
    }
    this.updateSlotLabels(this.lastMatch, this.lastLocalPlayer);
    if (this.buyMenuOpen) {
      this.refreshBuyMenuStates();
    }
  }

  public setMap(mapId: MapId | null): void {
    const nextMap = mapId ? (MAPS[mapId] ?? null) : null;
    if (nextMap === this.currentMap && (nextMap === null || this.radarMapCanvas !== null)) {
      return;
    }
    this.currentMap = nextMap;
    setText(this.radarCaption, mapId ? getMapShortName(mapId) : '战术雷达');
    this.buildStaticRadarMap(nextMap);
    this.lastRadarRenderMs = 0;
  }

  public setPointerLocked(locked: boolean): void {
    this.pointerLocked = locked;
    this.updatePointerLockBanner();
  }

  public setTouchMode(enabled: boolean): void {
    this.touchMode = enabled;
    setText(
      this.deathHintEl,
      enabled ? '点击右上角「菜单」切换武器配置' : '按 B 切换武器配置',
    );
    this.updatePointerLockBanner();
  }

  public setPauseMenuOpen(open: boolean): void {
    this.pauseMenuOpen = open;
    if (open) {
      this.closeBuyMenu();
      this.closeRadioMenu();
    }
    this.updatePointerLockBanner();
  }

  public setTouchEditorOpen(open: boolean): void {
    this.touchEditorOpen = open;
    if (open) {
      this.closeBuyMenu();
      this.closeRadioMenu();
      this.closeChatInput();
    }
    this.updatePointerLockBanner();
  }

  public setSpectating(spectating: boolean): void {
    if (this.spectating === spectating) return;
    this.spectating = spectating;
    if (spectating) {
      this.closeRadioMenu();
    }
    this.updatePointerLockBanner();
  }

  public setMatchEnded(ended: boolean): void {
    this.matchEnded = ended;
    if (ended) {
      this.spectating = false;
      setClass(this.deathBannerEl, 'hidden', true);
      setClass(this.scopeEl, 'hidden', true);
      setStyleProp(this.smokeOverlay, 'opacity', '0');
      setClass(this.bombPromptEl, 'hidden', true);
      setClass(this.bombProgressEl, 'hidden', true);
      setClass(this.spectatorBannerEl, 'hidden', true);
      this.closeBuyMenu();
      this.closeRadioMenu();
    }
    this.updatePointerLockBanner();
  }

  public getBombTouchAction(): BombTouchAction {
    return this.currentBombTouchAction;
  }

  public isBuyAvailable(): boolean {
    return this.currentBuyAvailable;
  }

  public openBuyMenu(): void {
    if (!this.visible || this.matchEnded) return;
    this.closeRadioMenu();
    this.closeChatInput();
    this.buyMenuOpen = true;
    this.buyModalLayer.classList.remove('hidden');
    this.refreshBuyMenuStates();
    this.updatePointerLockBanner();
    this.callbacks.onBuyMenuStateChange?.(true);
  }

  public closeBuyMenu(): void {
    if (!this.buyMenuOpen) return;
    this.buyMenuOpen = false;
    this.buyModalLayer.classList.add('hidden');
    this.updatePointerLockBanner();
    this.callbacks.onBuyMenuStateChange?.(false);
  }

  public isBuyMenuOpen(): boolean {
    return this.buyMenuOpen;
  }

  public openRadioMenu(): void {
    if (
      !this.visible ||
      this.matchEnded ||
      this.pauseMenuOpen ||
      this.buyMenuOpen ||
      this.chatOpen ||
      this.touchEditorOpen ||
      this.spectating
    ) {
      return;
    }
    if (this.radioMenuOpen) return;
    this.radioMenuOpen = true;
    this.radioMenuEl.classList.remove('hidden');
    this.updatePointerLockBanner();
    this.callbacks.onRadioStateChange?.(true);
  }

  public closeRadioMenu(): void {
    if (!this.radioMenuOpen) return;
    this.radioMenuOpen = false;
    this.radioMenuEl.classList.add('hidden');
    this.updatePointerLockBanner();
    this.callbacks.onRadioStateChange?.(false);
  }

  public toggleRadioMenu(): void {
    if (this.radioMenuOpen) {
      this.closeRadioMenu();
    } else {
      this.openRadioMenu();
    }
  }

  public isRadioMenuOpen(): boolean {
    return this.radioMenuOpen;
  }

  public selectRadioByIndex(index: number): void {
    const def = RADIO_LIST[index];
    if (!def) return;
    this.callbacks.onSendRadio?.(def.code);
    this.closeRadioMenu();
  }

  public showMultiKill(streak: number): void {
    if (streak < 2) return;
    const now = performance.now();
    this.multiKillUntil = now + 2400;

    let mainText = '双杀';
    let subText = 'DOUBLE KILL';
    let tierClass = 'mk-2';
    if (streak === 3) {
      mainText = '三杀';
      subText = 'TRIPLE KILL';
      tierClass = 'mk-3';
    } else if (streak === 4) {
      mainText = '四杀';
      subText = 'QUAD KILL';
      tierClass = 'mk-4';
    } else if (streak >= 5) {
      mainText = streak === 5 ? '五杀 ACE!' : `${streak} 连杀 ACE!`;
      subText = 'UNSTOPPABLE ACE';
      tierClass = 'mk-5';
    }

    setText(this.multiKillMainEl, mainText);
    setText(this.multiKillSubEl, subText);
    setClassName(this.multiKillEl, `hud-multikill ${tierClass}`);
    setStyleProp(this.multiKillEl, 'opacity', '1');
  }

  public showRoundBanner(
    winner: 'ct' | 't' | 'draw',
    reason: RoundEndReason,
    roundNumber: number,
  ): void {
    this.roundBannerUntil = performance.now() + 3800;
    setClassName(this.roundBannerEl, `hud-round-banner round-win-${winner}`);
    if (winner === 'ct') {
      setText(this.roundBannerTitleEl, `CT 蓝方赢得第 ${roundNumber} 回合`);
    } else if (winner === 't') {
      setText(this.roundBannerTitleEl, `T 橙方赢得第 ${roundNumber} 回合`);
    } else {
      setText(this.roundBannerTitleEl, `第 ${roundNumber} 回合平局`);
    }
    setText(this.roundBannerSubEl, roundReasonText(reason));
    setStyleProp(this.roundBannerEl, 'opacity', '1');
  }

  public addRadarBeacon(pos: Vec3, team: Team = 'ct', label?: string): void {
    const color =
      team === 't' ? '#f4a261' : team === 'ffa' ? '#2ec4b6' : '#4ea8de';
    this.radarBeacons.push({
      x: pos.x,
      z: pos.z,
      color,
      label,
      createdAt: performance.now(),
      durationMs: RADAR_BEACON_DURATION_MS,
    });
    if (this.radarBeacons.length > 12) {
      this.radarBeacons.shift();
    }
  }

  public pushRadioMessage(event: RadioEventEntry): void {
    const def = RADIO_MESSAGES[event.code];
    const row = document.createElement('div');
    row.className = `chat-msg chat-radio chat-team-${event.senderTeam}`;

    const tag = document.createElement('span');
    tag.className = 'chat-radio-tag';
    tag.textContent = '[无线电]';

    const sender = document.createElement('span');
    sender.className = `chat-sender ${teamTextClass(event.senderTeam)}`;
    sender.textContent = event.callout
      ? `${event.senderName} (${event.callout}):`
      : `${event.senderName}:`;

    const text = document.createElement('span');
    text.className = 'chat-text';
    text.textContent = def ? def.text : event.code;

    row.append(tag, sender, text);
    this.chatMessagesEl.appendChild(row);
    this.chatMessagesEl.scrollTop = this.chatMessagesEl.scrollHeight;

    this.chatItems.push({ el: row, createdAt: performance.now() });
    while (this.chatItems.length > MAX_CHAT_ITEMS) {
      const oldest = this.chatItems.shift();
      oldest?.el.remove();
    }

    this.addRadarBeacon({ x: event.x, y: event.y, z: event.z }, event.senderTeam);
  }

  public resetMatchEffects(): void {
    this.spectating = false;
    this.flashStart = 0;
    this.flashDurationMs = 0;
    this.flashIntensity = 0;
    setStyleProp(this.flashOverlay, 'opacity', '0');
    setStyleProp(this.smokeOverlay, 'opacity', '0');
    this.defuseOwnedPrimary = null;
    this.defuseOwnedSecondary = null;
    this.hurtVignetteUntil = 0;
    setStyleProp(this.hurtVignette, 'opacity', '0');
    this.hitmarkerStart = 0;
    setStyleProp(this.hitmarkerEl, 'opacity', '0');
    this.multiKillUntil = 0;
    setClass(this.multiKillEl, 'hidden', true);
    this.roundBannerUntil = 0;
    setClass(this.roundBannerEl, 'hidden', true);
    setClass(this.bombPromptEl, 'hidden', true);
    setClass(this.bombProgressEl, 'hidden', true);
    setClass(this.reloadWrapEl, 'reload-active', false);
    setStyleProp(this.reloadFillEl, 'transform', 'scaleX(0)');
    this.currentBombTouchAction = null;
    this.currentBuyAvailable = false;
    this.lastRadarRenderMs = 0;
    for (const arc of this.damageArcs) {
      arc.el.remove();
    }
    this.damageArcs = [];
    this.radarPings = [];
    this.radarBeacons = [];
    this.deathContext = null;
    setClass(this.deathBannerEl, 'hidden', true);
    setClass(this.spectatorBannerEl, 'hidden', true);
    for (const item of this.killItems) {
      item.el.remove();
    }
    this.killItems = [];
  }

  public clearChat(): void {
    for (const item of this.chatItems) {
      item.el.remove();
    }
    this.chatItems = [];
  }

  public update(state: HudUpdateState): void {
    const { match, localPlayer, players } = state;
    this.lastMatch = match;
    this.lastLocalPlayer = localPlayer;
    this.lastPlayers = players;
    this.lastBomb = state.bomb ?? null;
    this.lastSmokes = state.smokes ?? EMPTY_SMOKES;

    if (
      state.loadout &&
      (state.loadout.primary !== this.currentLoadout.primary ||
        state.loadout.secondary !== this.currentLoadout.secondary)
    ) {
      this.currentLoadout.primary = state.loadout.primary;
      this.currentLoadout.secondary = state.loadout.secondary;
    }

    if (match) {
      this.lastMode = match.mode;
      if (!this.currentMap || this.currentMap.id !== match.mapId) {
        this.setMap(match.mapId);
      }
      this.updateTopBar(match, localPlayer, players, this.lastBomb);
    }

    if (localPlayer) {
      this.localPlayerId = localPlayer.id;
      this.lastLocalTeam = localPlayer.team;
      this.lastLocalScoped = localPlayer.scoped && localPlayer.alive;
      if (state.localPos) {
        this.lastLocalPos.x = state.localPos.x;
        this.lastLocalPos.y = state.localPos.y;
        this.lastLocalPos.z = state.localPos.z;
      } else {
        this.lastLocalPos.x = localPlayer.x;
        this.lastLocalPos.y = localPlayer.y;
        this.lastLocalPos.z = localPlayer.z;
      }
      this.lastLocalYaw = state.localYaw ?? localPlayer.yaw;

      const isSpectator = localPlayer.team === 'spec';
      const isDefuseDeadSpec =
        match?.mode === 'defuse' && !localPlayer.alive && match.phase === 'playing';
      const isSpectating =
        isSpectator ||
        isDefuseDeadSpec ||
        (!localPlayer.alive && localPlayer.spectatingTargetId !== null);
      if (this.spectating !== isSpectating) {
        this.spectating = isSpectating;
        if (isSpectating) {
          this.closeRadioMenu();
        }
        this.updatePointerLockBanner();
      }

      // Sync active primary/secondary slot label in non-gungame modes
      if (match?.mode === 'defuse') {
        if (localPlayer.hasPrimary === false) {
          this.defuseOwnedPrimary = null;
        } else if (localPlayer.activeSlot === 1 && isPrimaryWeapon(localPlayer.weaponId)) {
          this.defuseOwnedPrimary = localPlayer.weaponId;
        }
        if (localPlayer.activeSlot === 2 && isSecondaryWeapon(localPlayer.weaponId)) {
          this.defuseOwnedSecondary = localPlayer.weaponId;
        }
      } else if (match?.mode !== 'gungame') {
        if (localPlayer.activeSlot === 1 && localPlayer.weaponId !== this.currentLoadout.primary) {
          const w = WEAPONS[localPlayer.weaponId];
          if (w && w.slot === 1) {
            this.currentLoadout.primary = localPlayer.weaponId as Loadout['primary'];
          }
        } else if (
          localPlayer.activeSlot === 2 &&
          localPlayer.weaponId !== this.currentLoadout.secondary
        ) {
          const w = WEAPONS[localPlayer.weaponId];
          if (w && w.slot === 2) {
            this.currentLoadout.secondary = localPlayer.weaponId as Loadout['secondary'];
          }
        }
      }

      // Dynamic spread crosshair target
      const spread = state.spread ?? WEAPONS[localPlayer.weaponId]?.baseSpread ?? 0.01;
      this.targetSpreadGap = Math.max(4, Math.min(48, 4 + spread * 320));

      // Scope, smoke fog & crosshair visibility
      const showScope = !isSpectator && localPlayer.alive && localPlayer.scoped && !this.matchEnded;
      setClass(this.scopeEl, 'hidden', !showScope);
      const showCrosshair =
        !isSpectator && localPlayer.alive && !localPlayer.scoped && !this.matchEnded;
      setClass(this.crosshairEl, 'hidden', !showCrosshair);
      this.updateSmokeOverlay(localPlayer, players);

      // Snapshot flash fallback
      if (localPlayer.flashBlindSec > 0.05 && !isSpectator) {
        const now = performance.now();
        const remainingMs = this.flashStart + this.flashDurationMs - now;
        if (remainingMs < localPlayer.flashBlindSec * 600) {
          this.triggerFlash(Math.min(1, localPlayer.flashBlindSec / 2.2), localPlayer.flashBlindSec);
        }
      }

      setClass(this.vitalityEl, 'hidden', isSpectator);
      setClass(this.weaponDockEl, 'hidden', isSpectator);

      if (!isSpectator) {
        this.updateVitality(localPlayer, Boolean(state.spawnProtected), match);
        this.updateWeaponDock(localPlayer, match);
      }

      this.updateBombHud(localPlayer, match, this.lastBomb);
      this.updateBuyAvailability(localPlayer, match);
      this.updateDeathAndSpectatorBanner(localPlayer, match, players, isSpectator, isDefuseDeadSpec);

      if (this.buyMenuOpen) {
        this.refreshBuyMenuStates();
      }
    } else {
      if (this.spectating) {
        this.spectating = false;
        this.updatePointerLockBanner();
      }
      setClass(this.scopeEl, 'hidden', true);
      setStyleProp(this.smokeOverlay, 'opacity', '0');
      setClass(this.crosshairEl, 'hidden', true);
      setClass(this.deathBannerEl, 'hidden', true);
      setClass(this.spectatorBannerEl, 'hidden', true);
      setClass(this.bombPromptEl, 'hidden', true);
      setClass(this.bombProgressEl, 'hidden', true);
      this.currentBombTouchAction = null;
      this.currentBuyAvailable = false;
    }

    if (this.visible) {
      this.renderFrameEffects(performance.now(), state.dt ?? 1 / 60);
    }
  }

  public pushKill(event: KillFeedEntry): void {
    const now = performance.now();

    if (this.localPlayerId && event.victimId === this.localPlayerId) {
      this.deathContext = {
        killerName: event.killerName,
        killerTeam: event.killerTeam,
        weaponId: event.weaponId,
        headshot: event.headshot,
      };
    }

    const row = document.createElement('div');
    const involvesSelf =
      this.localPlayerId !== null &&
      (event.killerId === this.localPlayerId || event.victimId === this.localPlayerId);
    row.className = involvesSelf ? 'kf-entry kf-self' : 'kf-entry';

    const killerEl = document.createElement('span');
    killerEl.className = teamTextClass(event.killerTeam);
    killerEl.textContent = event.killerName;

    const wepEl = document.createElement('span');
    wepEl.className = 'kf-weapon';
    wepEl.textContent = getWeaponShortLabel(event.weaponId);

    row.append(killerEl, wepEl);

    if (event.headshot) {
      const hsEl = document.createElement('span');
      hsEl.className = 'kf-hs';
      hsEl.textContent = '爆头';
      row.appendChild(hsEl);
    }

    const victimEl = document.createElement('span');
    victimEl.className = teamTextClass(event.victimTeam);
    victimEl.textContent = event.victimName;
    row.appendChild(victimEl);

    this.killfeedEl.appendChild(row);
    this.killItems.push({ el: row, createdAt: now });

    while (this.killItems.length > MAX_KILLFEED_ITEMS) {
      const oldest = this.killItems.shift();
      oldest?.el.remove();
    }
  }

  public showHitmarker(headshot: boolean): void {
    this.hitmarkerStart = performance.now();
    this.hitmarkerHeadshot = headshot;
    this.hitmarkerDuration = headshot ? 210 : 140;
    this.hitmarkerSvg.setAttribute('stroke', headshot ? '#ff2e55' : '#ffffff');
    this.hitmarkerSvg.setAttribute('stroke-width', headshot ? '3.1' : '2.3');
    this.hitmarkerEl.style.filter = headshot
      ? 'drop-shadow(0 0 6px rgba(255, 46, 85, 0.85))'
      : 'drop-shadow(0 0 2px rgba(0, 0, 0, 0.9))';
  }

  public showDamage(attackerPos?: Vec3 | null, damage?: number): void {
    const now = performance.now();
    const intensityMs = damage && damage >= 40 ? 420 : 280;
    this.hurtVignetteUntil = Math.max(this.hurtVignetteUntil, now + intensityMs);

    if (!attackerPos) return;
    const dx = attackerPos.x - this.lastLocalPos.x;
    const dz = attackerPos.z - this.lastLocalPos.z;
    if (Math.hypot(dx, dz) < 0.05) return;

    const arcEl = document.createElement('div');
    arcEl.className = 'damage-arc';
    arcEl.innerHTML = `
      <svg viewBox="0 0 240 240" fill="none">
        <path d="M 78 24 A 104 104 0 0 1 162 24" stroke="#ef476f" stroke-width="10" stroke-linecap="round" stroke-opacity="0.92"/>
        <path d="M 92 20 A 108 108 0 0 1 148 20" stroke="#ffd1dc" stroke-width="3" stroke-linecap="round" stroke-opacity="0.75"/>
      </svg>
    `;
    this.damageRingEl.appendChild(arcEl);

    this.damageArcs.push({
      id: this.nextDamageId++,
      el: arcEl,
      attackerPos: { ...attackerPos },
      createdAt: now,
      durationMs: 920,
    });

    while (this.damageArcs.length > 4) {
      const oldest = this.damageArcs.shift();
      oldest?.el.remove();
    }
    this.updateDamageArcs(now);
  }

  public triggerFlash(intensity: number, durationSec: number): void {
    const clampedIntensity = Math.max(0, Math.min(1, intensity));
    const durationMs = Math.max(150, durationSec * 1000);
    if (clampedIntensity <= 0.01) return;

    const now = performance.now();
    const currentOpacity = this.computeFlashOpacity(now);
    if (clampedIntensity >= currentOpacity * 0.85) {
      this.flashStart = now;
      this.flashDurationMs = durationMs;
      this.flashIntensity = clampedIntensity;
    }
  }

  public addRadarPing(pos: Vec3, playerId?: string): void {
    const now = performance.now();
    if (playerId) {
      const existing = this.radarPings.find((p) => p.playerId === playerId);
      if (existing) {
        existing.x = pos.x;
        existing.z = pos.z;
        existing.createdAt = now;
        existing.durationMs = RADAR_PING_DURATION_MS;
        return;
      }
    }
    this.radarPings.push({
      playerId,
      x: pos.x,
      z: pos.z,
      createdAt: now,
      durationMs: RADAR_PING_DURATION_MS,
    });
    if (this.radarPings.length > 24) {
      this.radarPings.shift();
    }
  }

  public pushChat(msg: ChatDisplayMessage): void {
    const row = document.createElement('div');
    row.className = `chat-msg chat-team-${msg.team}`;

    const sender = document.createElement('span');
    sender.className = `chat-sender ${teamTextClass(msg.team)}`;
    sender.textContent = `${msg.senderName}:`;

    const text = document.createElement('span');
    text.className = 'chat-text';
    text.textContent = msg.text;

    row.append(sender, text);
    this.chatMessagesEl.appendChild(row);
    this.chatMessagesEl.scrollTop = this.chatMessagesEl.scrollHeight;

    this.chatItems.push({ el: row, createdAt: performance.now() });
    while (this.chatItems.length > MAX_CHAT_ITEMS) {
      const oldest = this.chatItems.shift();
      oldest?.el.remove();
    }
  }

  public openChatInput(): void {
    if (!this.visible || this.chatOpen) return;
    this.closeRadioMenu();
    this.chatOpen = true;
    this.chatContainerEl.classList.add('chat-open');
    this.chatInputRowEl.classList.remove('hidden');
    for (const item of this.chatItems) {
      setStyleProp(item.el, 'opacity', '1');
      setStyleProp(item.el, 'display', '');
    }
    this.chatMessagesEl.scrollTop = this.chatMessagesEl.scrollHeight;
    this.chatInputEl.value = '';
    this.chatInputEl.focus();
    this.updatePointerLockBanner();
    this.callbacks.onChatStateChange?.(true);
  }

  public closeChatInput(): void {
    if (!this.chatOpen) return;
    this.chatOpen = false;
    this.chatContainerEl.classList.remove('chat-open');
    this.chatInputRowEl.classList.add('hidden');
    this.chatInputEl.blur();
    this.chatInputEl.value = '';
    this.updatePointerLockBanner();
    this.callbacks.onChatStateChange?.(false);
  }

  public isChatInputOpen(): boolean {
    return this.chatOpen;
  }

  public dispose(): void {
    this.resetMatchEffects();
    this.clearChat();
    this.radarMapCanvas = null;
    this.radarFovGrad = null;
    this.layer.remove();
    this.pointerLockBanner.remove();
    this.buyModalLayer.remove();
  }

  private updatePointerLockBanner(): void {
    const shouldShow =
      this.visible &&
      !this.touchMode &&
      !this.pointerLocked &&
      !this.pauseMenuOpen &&
      !this.buyMenuOpen &&
      !this.chatOpen &&
      !this.radioMenuOpen &&
      !this.touchEditorOpen &&
      !this.spectating &&
      !this.matchEnded;
    setClass(this.pointerLockBanner, 'hidden', !shouldShow);
  }

  private updateSmokeOverlay(
    localPlayer: PlayerSnapshot,
    players: readonly PlayerSnapshot[],
  ): void {
    if (this.matchEnded || this.lastSmokes.length === 0) {
      setStyleProp(this.smokeOverlay, 'opacity', '0');
      return;
    }

    let crouched = false;
    if (localPlayer.alive) {
      crouched = localPlayer.crouched;
    } else if (localPlayer.spectatingTargetId) {
      const target = players.find((p) => p.id === localPlayer.spectatingTargetId);
      crouched = Boolean(target?.crouched);
    }

    const eyeX = this.lastLocalPos.x;
    const eyeY = this.lastLocalPos.y + (crouched ? EYE_CROUCH_HEIGHT : EYE_HEIGHT);
    const eyeZ = this.lastLocalPos.z;

    let maxDensity = 0;
    for (let i = 0; i < this.lastSmokes.length; i++) {
      const s = this.lastSmokes[i];
      if (s.remainingSec <= 0 || s.radius <= 0) continue;

      const maxDur = s.maxDurationSec > 0 ? s.maxDurationSec : 15;
      const elapsed = Math.max(0, maxDur - s.remainingSec);
      const bloomRaw = Math.min(1, elapsed / 1.2);
      const bloom = 1 - Math.pow(1 - bloomRaw, 3);
      const fadeOut = s.remainingSec < 2.5 ? Math.max(0, s.remainingSec / 2.5) : 1;
      const phaseWeight = Math.min(1, bloomRaw * 1.4) * fadeOut;
      if (phaseWeight <= 0.002) continue;

      const effRadius = s.radius * (0.35 + 0.65 * bloom);
      const outerR = effRadius * 1.05;
      const innerR = effRadius * 0.78;
      const dx = eyeX - s.x;
      const dy = eyeY - (s.y + s.radius * 0.45);
      const dz = eyeZ - s.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist >= outerR) continue;

      const t = Math.max(0, Math.min(1, (outerR - dist) / Math.max(1e-4, outerR - innerR)));
      const smooth = t * t * (3 - 2 * t);
      const density = smooth * 0.94 * phaseWeight;
      if (density > maxDensity) {
        maxDensity = density;
      }
    }

    setStyleProp(this.smokeOverlay, 'opacity', maxDensity > 0.002 ? maxDensity.toFixed(3) : '0');
  }

  private updateTopBar(
    match: MatchState,
    localPlayer: PlayerSnapshot | null,
    players: readonly PlayerSnapshot[],
    bomb: BombSnapshot | null,
  ): void {
    let timerUrgent = false;
    let timerC4Armed = false;

    if (match.mode === 'defuse') {
      setClassName(this.topLeftBox, 'hud-score-box score-ct');
      setText(this.topLeftLabel, 'CT 回合');
      setClassName(this.topLeftVal, 'hud-score-value team-text-ct tabular');
      setText(this.topLeftVal, String(match.scores.ct));

      setClassName(this.topRightBox, 'hud-score-box score-t');
      setText(this.topRightLabel, 'T 回合');
      setClassName(this.topRightVal, 'hud-score-value team-text-t tabular');
      setText(this.topRightVal, String(match.scores.t));

      if (bomb?.state === 'planted') {
        setText(this.timerEl, `C4 ${formatMatchTime(bomb.fuseRemainingSec)}`);
        timerUrgent = true;
        timerC4Armed = true;
        setText(
          this.matchMetaEl,
          `已安放于 ${bomb.site ?? ''} 点 · 第 ${match.roundNumber}/${match.maxRounds} 回合`,
        );
      } else if (match.roundPhase === 'buy') {
        setText(this.timerEl, formatMatchTime(match.roundTimerSec));
        setText(
          this.matchMetaEl,
          `第 ${match.roundNumber} 回合 · 购买期 ${Math.ceil(match.buyTimeRemainingSec)}s`,
        );
      } else if (match.roundPhase === 'round_end') {
        setText(this.timerEl, formatMatchTime(match.roundTimerSec));
        setText(
          this.matchMetaEl,
          `第 ${match.roundNumber} 回合结算 · 目标 ${match.scoreLimit} 胜`,
        );
      } else {
        setText(this.timerEl, formatMatchTime(match.roundTimerSec));
        timerUrgent = match.roundTimerSec > 0 && match.roundTimerSec <= 20;
        setText(
          this.matchMetaEl,
          `第 ${match.roundNumber}/${match.maxRounds} 回合 · ${getMapShortName(match.mapId)}`,
        );
      }
      setClass(this.timerEl, 'timer-urgent', timerUrgent);
      setClass(this.timerEl, 'timer-c4-armed', timerC4Armed);
      return;
    }

    if (match.mode === 'gungame') {
      const maxLv = GUN_GAME_LADDER.length;
      const levelNum = Math.max(1, Math.min(maxLv, localPlayer?.gunGameLevel || 1));
      const myLvIdx = levelNum - 1;
      const curWep = GUN_GAME_LADDER[myLvIdx];
      const nextWep = myLvIdx + 1 < maxLv ? GUN_GAME_LADDER[myLvIdx + 1] : null;
      let leader: PlayerSnapshot | null = null;
      for (let i = 0; i < players.length; i++) {
        const p = players[i];
        if (p.team === 'spec') continue;
        if (
          !leader ||
          p.gunGameLevel > leader.gunGameLevel ||
          (p.gunGameLevel === leader.gunGameLevel && p.kills > leader.kills)
        ) {
          leader = p;
        }
      }

      setText(this.timerEl, formatMatchTime(match.timeRemainingSec));
      timerUrgent = match.timeRemainingSec > 0 && match.timeRemainingSec <= 30;
      setClass(this.timerEl, 'timer-urgent', timerUrgent);
      setClass(this.timerEl, 'timer-c4-armed', false);

      setClassName(this.topLeftBox, 'hud-score-box score-ffa-left');
      setText(this.topLeftLabel, '武器进度');
      setClassName(this.topLeftVal, 'hud-score-value team-text-ffa tabular');
      setText(this.topLeftVal, `Lv${levelNum}/${maxLv}`);

      setClassName(this.topRightBox, 'hud-score-box score-ffa-right');
      setText(this.topRightLabel, '领跑进度');
      setClassName(this.topRightVal, 'hud-score-value team-text-t tabular');
      setText(
        this.topRightVal,
        leader ? `Lv${Math.max(1, Math.min(maxLv, leader.gunGameLevel || 1))}` : '-',
      );

      setText(
        this.matchMetaEl,
        nextWep
          ? `${getWeaponShortLabel(curWep)} → ${getWeaponShortLabel(nextWep)}`
          : `终极 ${getWeaponShortLabel(curWep)} 决胜！`,
      );
      return;
    }

    setText(this.timerEl, formatMatchTime(match.timeRemainingSec));
    timerUrgent = match.timeRemainingSec > 0 && match.timeRemainingSec <= 30;
    setClass(this.timerEl, 'timer-urgent', timerUrgent);
    setClass(this.timerEl, 'timer-c4-armed', false);

    if (match.mode === 'tdm') {
      setClassName(this.topLeftBox, 'hud-score-box score-ct');
      setText(this.topLeftLabel, 'CT 蓝方');
      setClassName(this.topLeftVal, 'hud-score-value team-text-ct tabular');
      setText(this.topLeftVal, String(match.scores.ct));

      setClassName(this.topRightBox, 'hud-score-box score-t');
      setText(this.topRightLabel, 'T 橙方');
      setClassName(this.topRightVal, 'hud-score-value team-text-t tabular');
      setText(this.topRightVal, String(match.scores.t));

      setText(
        this.matchMetaEl,
        `${getMapShortName(match.mapId)} · 目标 ${match.scoreLimit} 击杀`,
      );
    } else {
      let leader: PlayerSnapshot | null = null;
      let betterCount = 0;
      let selfFound = false;
      const selfId = localPlayer?.id ?? null;
      const selfKills = localPlayer ? localPlayer.kills : 0;
      const selfDeaths = localPlayer ? localPlayer.deaths : 0;

      for (let i = 0; i < players.length; i++) {
        const p = players[i];
        if (p.team === 'spec') continue;
        if (
          !leader ||
          p.kills > leader.kills ||
          (p.kills === leader.kills && p.deaths < leader.deaths)
        ) {
          leader = p;
        }
        if (selfId !== null) {
          if (p.id === selfId) {
            selfFound = true;
          } else if (
            p.kills > selfKills ||
            (p.kills === selfKills && p.deaths < selfDeaths)
          ) {
            betterCount++;
          }
        }
      }
      const selfRank = selfFound ? betterCount + 1 : 0;

      setClassName(this.topLeftBox, 'hud-score-box score-ffa-left');
      setText(this.topLeftLabel, '我的击杀');
      setClassName(this.topLeftVal, 'hud-score-value team-text-ffa tabular');
      setText(this.topLeftVal, `${selfKills}/${match.scoreLimit}`);

      setClassName(this.topRightBox, 'hud-score-box score-ffa-right');
      setText(this.topRightLabel, '当前排名');
      setClassName(this.topRightVal, 'hud-score-value team-text-ct tabular');
      setText(this.topRightVal, selfRank > 0 ? `#${selfRank}` : '-');

      setText(
        this.matchMetaEl,
        leader
          ? `领跑: ${leader.name} (${leader.kills})`
          : `${getMapShortName(match.mapId)} · 个人混战`,
      );
    }
  }

  private updateVitality(
    player: PlayerSnapshot,
    spawnProtected: boolean,
    match: MatchState | null,
  ): void {
    const hp = Math.max(0, Math.round(player.alive ? player.hp : 0));
    setText(this.hpValueEl, String(hp));
    const hpRatio = Math.max(0, Math.min(1, hp / 100));
    setStyleProp(this.hpFillEl, 'transform', `scaleX(${hpRatio.toFixed(3)})`);

    const isLow = player.alive && hp > 0 && hp < 30;
    setClass(this.vitalityEl, 'hp-low', isLow);

    setClassName(this.teamBadgeEl, teamBadgeClass(player.team));
    setText(this.teamBadgeEl, teamShortLabel(player.team));

    setClass(this.spawnProtEl, 'hidden', !(spawnProtected && player.alive));

    const armor = Math.max(0, Math.round(player.armor ?? 0));
    setText(this.armorValEl, `甲 ${armor}`);
    setStyleProp(this.armorValEl, 'color', armor > 0 ? 'var(--ct)' : 'var(--text-muted)');
    setClass(this.helmetTagEl, 'hidden', !(armor > 0 && player.hasHelmet));

    const showMoney = match?.mode === 'defuse';
    setClass(this.moneyBadgeEl, 'hidden', !showMoney);
    if (showMoney) {
      setText(this.moneyBadgeEl, `$${Math.max(0, Math.round(player.money ?? 0))}`);
    }
  }

  private resolveOwnedPrimary(
    player?: PlayerSnapshot | null,
    match?: MatchState | null,
  ): PrimaryWeaponId | null {
    if (match?.mode === 'defuse') {
      if (player && player.hasPrimary === false) return null;
      if (player && player.activeSlot === 1 && isPrimaryWeapon(player.weaponId)) {
        return player.weaponId;
      }
      return this.defuseOwnedPrimary ?? this.roomLoadout?.primary ?? this.currentLoadout.primary;
    }
    return this.currentLoadout.primary;
  }

  private resolveOwnedSecondary(
    player?: PlayerSnapshot | null,
    match?: MatchState | null,
  ): SecondaryWeaponId {
    if (match?.mode === 'defuse') {
      if (player && player.activeSlot === 2 && isSecondaryWeapon(player.weaponId)) {
        return player.weaponId;
      }
      return this.defuseOwnedSecondary ?? this.roomLoadout?.secondary ?? this.currentLoadout.secondary;
    }
    return this.currentLoadout.secondary;
  }

  private updateSlotLabels(match?: MatchState | null, player?: PlayerSnapshot | null): void {
    const slot1 = this.slotNameElements.get(1);
    if (slot1) {
      if (match?.mode === 'gungame' && player) {
        const levelNum = Math.max(1, Math.min(GUN_GAME_LADDER.length, player.gunGameLevel || 1));
        setText(slot1, getWeaponShortLabel(GUN_GAME_LADDER[levelNum - 1]));
      } else if (match?.mode === 'defuse' && player && player.hasPrimary === false) {
        setText(slot1, '无主武器');
      } else {
        const primaryId = this.resolveOwnedPrimary(player, match) ?? this.currentLoadout.primary;
        setText(slot1, getWeaponShortLabel(primaryId));
      }
    }
    const slot2 = this.slotNameElements.get(2);
    if (slot2) {
      setText(slot2, getWeaponShortLabel(this.resolveOwnedSecondary(player, match)));
    }
  }

  private updateWeaponDock(player: PlayerSnapshot, match: MatchState | null): void {
    this.updateSlotLabels(match, player);

    const wepDef = WEAPONS[player.weaponId];
    setText(this.weaponNameEl, getWeaponDisplayName(player.weaponId));

    let ammoLow = false;
    let ammoEmpty = false;
    if (wepDef.kind === 'melee') {
      setText(this.ammoMagEl, '∞');
      setClass(this.ammoSepEl, 'hidden', true);
      setClass(this.ammoReserveEl, 'hidden', true);
    } else if (wepDef.kind === 'c4') {
      setText(this.ammoMagEl, 'C4');
      setClass(this.ammoSepEl, 'hidden', true);
      setClass(this.ammoReserveEl, 'hidden', true);
    } else if (wepDef.kind === 'grenade') {
      const count =
        player.weaponId === 'he'
          ? player.hasHe
            ? 1
            : 0
          : player.weaponId === 'flash'
            ? player.hasFlash
              ? 1
              : 0
            : player.hasSmoke
              ? 1
              : 0;
      setText(this.ammoMagEl, String(count));
      ammoEmpty = count === 0;
      setClass(this.ammoSepEl, 'hidden', true);
      setClass(this.ammoReserveEl, 'hidden', true);
    } else {
      setText(this.ammoMagEl, String(player.ammoInMag));
      setClass(this.ammoSepEl, 'hidden', false);
      setClass(this.ammoReserveEl, 'hidden', false);
      setText(this.ammoReserveEl, String(player.ammoReserve));
      if (player.ammoInMag === 0) {
        ammoEmpty = true;
      } else if (wepDef.magSize > 0 && player.ammoInMag <= Math.ceil(wepDef.magSize * 0.25)) {
        ammoLow = true;
      }
    }
    setClass(this.ammoMagEl, 'ammo-low', ammoLow);
    setClass(this.ammoMagEl, 'ammo-empty', ammoEmpty);

    // Reload bar (fixed placeholder, GPU scaleX transform, zero layout reflow)
    if (player.reloading && wepDef.reloadTimeSec > 0) {
      setClass(this.reloadWrapEl, 'reload-active', true);
      const rem = Math.max(0, player.reloadRemainingSec);
      const ratio = Math.max(0, Math.min(1, 1 - rem / wepDef.reloadTimeSec));
      setText(this.reloadTimeEl, `${rem.toFixed(1)}s`);
      setStyleProp(this.reloadFillEl, 'transform', `scaleX(${ratio.toFixed(4)})`);
    } else {
      setClass(this.reloadWrapEl, 'reload-active', false);
      setStyleProp(this.reloadFillEl, 'transform', 'scaleX(0)');
    }

    // 1-7 Slot strip
    const heCountEl = this.slotCountElements.get(4);
    if (heCountEl) setText(heCountEl, player.hasHe ? '1' : '0');
    const flashCountEl = this.slotCountElements.get(5);
    if (flashCountEl) setText(flashCountEl, player.hasFlash ? '1' : '0');
    const smokeCountEl = this.slotCountElements.get(6);
    if (smokeCountEl) setText(smokeCountEl, player.hasSmoke ? '1' : '0');

    const preset = match?.weaponPreset ?? 'all';
    const isGunGame = match?.mode === 'gungame';
    const missingDefusePrimary = match?.mode === 'defuse' && player.hasPrimary === false;

    for (const [slot, el] of this.slotElements.entries()) {
      if (slot === 7) {
        setClass(el, 'hidden', !player.hasC4);
      } else if (isGunGame) {
        setClass(el, 'hidden', slot !== player.activeSlot && slot !== 3);
      } else {
        const allowed = isSlotAllowedByPreset(preset, slot);
        setClass(el, 'hidden', !allowed);
      }
      setClass(el, 'active', player.activeSlot === slot);
      const depleted =
        (slot === 1 && missingDefusePrimary) ||
        (slot === 4 && !player.hasHe) ||
        (slot === 5 && !player.hasFlash) ||
        (slot === 6 && !player.hasSmoke);
      setClass(el, 'depleted', depleted);
    }
  }

  private updateBombHud(
    player: PlayerSnapshot,
    match: MatchState | null,
    bomb: BombSnapshot | null,
  ): void {
    this.currentBombTouchAction = null;

    if (!match || match.mode !== 'defuse' || !player.alive || this.matchEnded) {
      setClass(this.bombPromptEl, 'hidden', true);
      setClass(this.bombProgressEl, 'hidden', true);
      return;
    }

    // Progress bar when local player is actively planting or defusing
    const isPlanting = bomb?.planterId === player.id && bomb.plantProgress > 0.005;
    const isDefusing = bomb?.defuserId === player.id && bomb.defuseProgress > 0.005;

    if (isPlanting && bomb) {
      setClass(this.bombProgressEl, 'hidden', false);
      setClass(this.bombProgressEl, 'prog-plant', true);
      setClass(this.bombProgressEl, 'prog-defuse', false);
      setText(this.bombProgressLabelEl, `正在安放 C4... ${Math.round(bomb.plantProgress * 100)}%`);
      const ratio = Math.max(0, Math.min(1, bomb.plantProgress));
      setStyleProp(this.bombProgressFillEl, 'transform', `scaleX(${ratio.toFixed(4)})`);
    } else if (isDefusing && bomb) {
      setClass(this.bombProgressEl, 'hidden', false);
      setClass(this.bombProgressEl, 'prog-plant', false);
      setClass(this.bombProgressEl, 'prog-defuse', true);
      setText(this.bombProgressLabelEl, `正在拆除 C4... ${Math.round(bomb.defuseProgress * 100)}%`);
      const ratio = Math.max(0, Math.min(1, bomb.defuseProgress));
      setStyleProp(this.bombProgressFillEl, 'transform', `scaleX(${ratio.toFixed(4)})`);
    } else {
      setClass(this.bombProgressEl, 'hidden', true);
    }

    // Action prompt & contextual mobile touch action
    if (
      player.team === 't' &&
      player.hasC4 &&
      (!bomb || bomb.state === 'carried') &&
      match.roundPhase !== 'round_end' &&
      this.currentMap
    ) {
      const site = getBombSiteAt(this.currentMap, this.lastLocalPos);
      if (site) {
        this.currentBombTouchAction = 'plant';
        setText(
          this.bombPromptEl,
          this.touchMode
            ? `已进入 ${site.name} · 按住「按住装包」安放 C4`
            : `已进入 ${site.name} · 按住 E 安放 C4`,
        );
        setClass(this.bombPromptEl, 'hidden', false);
        setClass(this.bombPromptEl, 'prompt-plant', true);
        setClass(this.bombPromptEl, 'prompt-defuse', false);
        return;
      }
    }

    if (player.team === 'ct' && bomb?.state === 'planted') {
      const dist = Math.hypot(
        this.lastLocalPos.x - bomb.x,
        this.lastLocalPos.y - bomb.y,
        this.lastLocalPos.z - bomb.z,
      );
      if (dist <= 2.4) {
        this.currentBombTouchAction = 'defuse';
        setText(
          this.bombPromptEl,
          this.touchMode
            ? `靠近 ${bomb.site ?? ''} 点 C4 · 按住「按住拆包」拆除`
            : `靠近 ${bomb.site ?? ''} 点 C4 · 按住 E 拆除`,
        );
        setClass(this.bombPromptEl, 'hidden', false);
        setClass(this.bombPromptEl, 'prompt-plant', false);
        setClass(this.bombPromptEl, 'prompt-defuse', true);
        return;
      }
    }

    setClass(this.bombPromptEl, 'hidden', true);
  }

  private updateBuyAvailability(player: PlayerSnapshot, match: MatchState | null): void {
    if (
      !match ||
      match.mode !== 'defuse' ||
      !player.alive ||
      (player.team !== 'ct' && player.team !== 't') ||
      match.roundPhase === 'round_end' ||
      match.buyTimeRemainingSec <= 0
    ) {
      this.currentBuyAvailable = false;
      return;
    }
    const inZone = this.currentMap
      ? isInBuyZone(this.currentMap, player.team, this.lastLocalPos)
      : true;
    this.currentBuyAvailable = inZone;
  }

  private refreshBuyMenuStates(): void {
    const lp = this.lastLocalPlayer;
    const match = this.lastMatch;
    const money = Math.max(0, Math.round(lp?.money ?? 0));
    setText(this.buyMoneyEl, `$${money}`);

    const isDefuse = match?.mode === 'defuse';
    const buyTimeLeft = Math.max(0, Math.ceil(match?.buyTimeRemainingSec ?? 0));
    const canBuyNow = this.currentBuyAvailable && isDefuse;

    if (!isDefuse) {
      setText(this.buyStatusEl, '仅经典爆破模式开放商店');
    } else if (!lp?.alive) {
      setText(this.buyStatusEl, '阵亡状态无法购买');
    } else if (buyTimeLeft <= 0) {
      setText(this.buyStatusEl, '本回合购买时间已结束');
    } else if (!canBuyNow) {
      setText(this.buyStatusEl, '需在己方出生点购买区内');
    } else {
      setText(this.buyStatusEl, `购买期剩余 ${buyTimeLeft}s · 一键购买`);
    }

    for (const [item, ui] of this.buyItemButtons.entries()) {
      let price = getBuyableItemPrice(item);
      let owned = false;
      let ownedLabel = '';

      if (lp) {
        if (item === 'kevlar') {
          owned = lp.armor >= 100;
          ownedLabel = owned ? '已满甲' : '';
        } else if (item === 'kevlar_helmet') {
          if (lp.armor >= 100 && lp.hasHelmet) {
            owned = true;
            ownedLabel = '已拥有';
          } else if (lp.armor >= 100 && !lp.hasHelmet) {
            price = HELMET_UPGRADE_PRICE;
            ownedLabel = '升级头盔';
          } else if (lp.hasHelmet && lp.armor < 100) {
            price = KEVLAR_PRICE;
            ownedLabel = '补充护甲';
          }
        } else if (item === 'he') {
          owned = lp.hasHe;
          ownedLabel = owned ? '已携带' : '';
        } else if (item === 'flash') {
          owned = lp.hasFlash;
          ownedLabel = owned ? '已携带' : '';
        } else if (item === 'smoke') {
          owned = lp.hasSmoke;
          ownedLabel = owned ? '已携带' : '';
        } else if (isPrimaryWeapon(item)) {
          const ownedPrimary = lp.hasPrimary ? this.resolveOwnedPrimary(lp, match) : null;
          owned = Boolean(lp.hasPrimary && ownedPrimary === item);
          ownedLabel = owned ? (lp.weaponId === item ? '已装备' : '已拥有') : '';
        } else if (isSecondaryWeapon(item)) {
          const ownedSecondary = this.resolveOwnedSecondary(lp, match);
          owned = ownedSecondary === item;
          ownedLabel = owned ? (lp.weaponId === item ? '已装备' : '已拥有') : '';
        } else if (lp.weaponId === item) {
          owned = true;
          ownedLabel = '已装备';
        }
      }

      setText(ui.priceEl, `$${price}`);
      setText(ui.statusEl, ownedLabel);
      const affordable = money >= price;
      const shouldDisable = !canBuyNow || owned || !affordable;
      if (ui.btn.disabled !== shouldDisable) {
        ui.btn.disabled = shouldDisable;
      }
      setClass(ui.btn, 'buy-owned', owned);
      setClass(ui.btn, 'buy-unaffordable', !owned && !affordable);
    }
  }

  private updateDeathAndSpectatorBanner(
    player: PlayerSnapshot,
    match: MatchState | null,
    players: readonly PlayerSnapshot[],
    isSpectator: boolean,
    isDefuseDeadSpec: boolean,
  ): void {
    if (this.matchEnded) {
      setClass(this.deathBannerEl, 'hidden', true);
      setClass(this.spectatorBannerEl, 'hidden', true);
      return;
    }

    if (isSpectator || isDefuseDeadSpec) {
      setClass(this.deathBannerEl, 'hidden', true);
      setClass(this.spectatorBannerEl, 'hidden', false);

      const target = player.spectatingTargetId
        ? players.find((p) => p.id === player.spectatingTargetId)
        : null;
      if (target) {
        setClassName(this.specTargetNameEl, `spec-target-name ${teamTextClass(target.team)}`);
        setText(this.specTargetNameEl, target.name);
        setText(
          this.specTargetMetaEl,
          `HP ${Math.round(target.hp)} · 甲 ${Math.round(target.armor)} · ${getWeaponDisplayName(target.weaponId)}${isDefuseDeadSpec ? ' · 等待下回合复活' : ''}`,
        );
      } else {
        setClassName(this.specTargetNameEl, 'spec-target-name');
        setText(
          this.specTargetNameEl,
          isDefuseDeadSpec ? '本回合已阵亡，等待回合结束' : '自由观战中（暂无存活目标）',
        );
        setText(
          this.specTargetMetaEl,
          this.touchMode
            ? '点击左右按钮切换观战视角'
            : '左键 / 右键 / Space 切换观战目标',
        );
      }
      return;
    }

    setClass(this.spectatorBannerEl, 'hidden', true);

    if (player.alive) {
      setClass(this.deathBannerEl, 'hidden', true);
      this.deathContext = null;
      return;
    }

    setClass(this.deathBannerEl, 'hidden', false);
    if (this.deathContext) {
      setClassName(this.deathKillerNameEl, teamTextClass(this.deathContext.killerTeam));
      setText(this.deathKillerNameEl, this.deathContext.killerName);
      setText(this.deathWeaponEl, getWeaponDisplayName(this.deathContext.weaponId));
      setClass(this.deathWeaponEl, 'hidden', false);
      setClass(this.deathHsEl, 'hidden', !this.deathContext.headshot);
    } else {
      setClassName(this.deathKillerNameEl, '');
      setText(this.deathKillerNameEl, '阵亡');
      setClass(this.deathWeaponEl, 'hidden', true);
      setClass(this.deathHsEl, 'hidden', true);
    }
    setText(this.deathTimerEl, `${Math.max(0, player.respawnTimerSec).toFixed(1)}s`);
    setText(
      this.deathHintEl,
      match?.mode === 'gungame'
        ? '军备竞赛模式：击杀对手自动升级武器'
        : this.touchMode
          ? '点击右上角「菜单」切换武器配置'
          : '按 B 切换武器配置',
    );
  }

  private renderFrameEffects(now: number, dt: number): void {
    // 1. Smooth crosshair spread gap (GPU translate3d CSS variable; skip write below 0.05px delta)
    const gapDiff = this.targetSpreadGap - this.currentSpreadGap;
    if (Math.abs(gapDiff) < 0.05) {
      this.currentSpreadGap = this.targetSpreadGap;
    } else {
      const alpha = dt > 0 ? 1 - Math.exp(-19.7 * Math.min(0.1, dt)) : 0.28;
      this.currentSpreadGap += gapDiff * alpha;
    }
    if (Math.abs(this.currentSpreadGap - this.appliedSpreadGap) >= 0.05) {
      this.appliedSpreadGap = this.currentSpreadGap;
      setStyleProp(this.crosshairEl, '--xhair-gap', `${this.currentSpreadGap.toFixed(1)}px`);
    }

    // 2. Hitmarker animation
    if (this.hitmarkerStart > 0) {
      const elapsed = now - this.hitmarkerStart;
      if (elapsed >= this.hitmarkerDuration) {
        this.hitmarkerStart = 0;
        setStyleProp(this.hitmarkerEl, 'opacity', '0');
      } else {
        const progress = elapsed / this.hitmarkerDuration;
        const opacity = Math.max(0, 1 - progress * progress);
        const startScale = this.hitmarkerHeadshot ? 1.48 : 1.12;
        const endScale = this.hitmarkerHeadshot ? 1.05 : 0.92;
        const scale = startScale + (endScale - startScale) * progress;
        setStyleProp(this.hitmarkerEl, 'opacity', opacity.toFixed(3));
        setStyleProp(this.hitmarkerEl, 'transform', `scale(${scale.toFixed(3)})`);
      }
    }

    // 3. Flashbang smooth whiteout decay
    const flashOp = this.computeFlashOpacity(now);
    setStyleProp(this.flashOverlay, 'opacity', flashOp > 0.002 ? flashOp.toFixed(3) : '0');

    // 4. Hurt vignette
    if (now < this.hurtVignetteUntil) {
      const rem = (this.hurtVignetteUntil - now) / 360;
      setStyleProp(this.hurtVignette, 'opacity', Math.min(0.85, rem).toFixed(3));
    } else {
      setStyleProp(this.hurtVignette, 'opacity', '0');
    }

    // 5. Multi-kill & Round banners smooth fade-out
    if (this.multiKillUntil > 0) {
      const rem = this.multiKillUntil - now;
      if (rem <= 0) {
        this.multiKillUntil = 0;
        setClass(this.multiKillEl, 'hidden', true);
      } else if (rem < 500) {
        setStyleProp(this.multiKillEl, 'opacity', Math.max(0, rem / 500).toFixed(2));
      }
    }
    if (this.roundBannerUntil > 0) {
      const rem = this.roundBannerUntil - now;
      if (rem <= 0) {
        this.roundBannerUntil = 0;
        setClass(this.roundBannerEl, 'hidden', true);
      } else if (rem < 550) {
        setStyleProp(this.roundBannerEl, 'opacity', Math.max(0, rem / 550).toFixed(2));
      }
    }

    // 6. Directional damage arcs
    if (this.damageArcs.length > 0) {
      this.updateDamageArcs(now);
    }

    // 7. Killfeed auto-fade (6s)
    for (let i = this.killItems.length - 1; i >= 0; i--) {
      const item = this.killItems[i];
      const age = now - item.createdAt;
      if (age >= KILLFEED_LIFETIME_MS + KILLFEED_FADE_MS) {
        item.el.remove();
        this.killItems.splice(i, 1);
      } else if (age >= KILLFEED_LIFETIME_MS) {
        const fade = 1 - (age - KILLFEED_LIFETIME_MS) / KILLFEED_FADE_MS;
        setStyleProp(item.el, 'opacity', Math.max(0, fade).toFixed(2));
      }
    }

    // 8. Chat/radio idle auto-fade
    if (!this.chatOpen && this.chatItems.length > 0) {
      for (const item of this.chatItems) {
        const age = now - item.createdAt;
        if (age > CHAT_VISIBLE_IDLE_MS + 1000) {
          setStyleProp(item.el, 'opacity', '0');
          setStyleProp(item.el, 'display', 'none');
        } else if (age > CHAT_VISIBLE_IDLE_MS) {
          setStyleProp(item.el, 'display', '');
          setStyleProp(
            item.el,
            'opacity',
            Math.max(0, 1 - (age - CHAT_VISIBLE_IDLE_MS) / 1000).toFixed(2),
          );
        } else {
          setStyleProp(item.el, 'display', '');
          setStyleProp(item.el, 'opacity', '1');
        }
      }
    }

    // 9. Tactical radar render (throttled to 30Hz using pre-rendered offscreen map canvas)
    if (now - this.lastRadarRenderMs >= RADAR_MIN_INTERVAL_MS) {
      this.lastRadarRenderMs = now;
      this.renderRadar(now);
    }
  }

  private computeFlashOpacity(now: number): number {
    if (this.flashStart <= 0 || this.flashDurationMs <= 0) return 0;
    const elapsed = now - this.flashStart;
    if (elapsed >= this.flashDurationMs) {
      this.flashStart = 0;
      return 0;
    }
    const progress = elapsed / this.flashDurationMs;
    const holdRatio = 0.35;
    if (progress <= holdRatio) {
      return this.flashIntensity;
    }
    const decayT = (progress - holdRatio) / (1 - holdRatio);
    return this.flashIntensity * Math.pow(1 - decayT, 1.65);
  }

  private updateDamageArcs(now: number): void {
    const px = this.lastLocalPos.x;
    const pz = this.lastLocalPos.z;
    const yaw = this.lastLocalYaw;
    const fwdX = -Math.sin(yaw);
    const fwdZ = -Math.cos(yaw);
    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);

    for (let i = this.damageArcs.length - 1; i >= 0; i--) {
      const arc = this.damageArcs[i];
      const elapsed = now - arc.createdAt;
      if (elapsed >= arc.durationMs) {
        arc.el.remove();
        this.damageArcs.splice(i, 1);
        continue;
      }
      const dx = arc.attackerPos.x - px;
      const dz = arc.attackerPos.z - pz;
      const dotFwd = dx * fwdX + dz * fwdZ;
      const dotRight = dx * rightX + dz * rightZ;
      const angleRad = Math.atan2(dotRight, dotFwd);
      const alpha = Math.pow(1 - elapsed / arc.durationMs, 1.2);
      arc.el.style.transform = `rotate(${angleRad.toFixed(4)}rad)`;
      arc.el.style.opacity = alpha.toFixed(3);
    }
  }

  private buildStaticRadarMap(map: MapDef | null): void {
    if (!map) {
      this.radarMapCanvas = null;
      return;
    }

    const b = map.bounds;
    const padM = 1;
    const originX = b.minX - padM;
    const originZ = b.minZ - padM;
    const worldW = b.maxX - b.minX + padM * 2;
    const worldD = b.maxZ - b.minZ + padM * 2;
    const pxPerMeter = RADAR_SCALE_PX_PER_M * this.radarDpr;

    const offscreen = document.createElement('canvas');
    offscreen.width = Math.max(1, Math.ceil(worldW * pxPerMeter));
    offscreen.height = Math.max(1, Math.ceil(worldD * pxPerMeter));
    const octx = offscreen.getContext('2d');
    if (!octx) {
      this.radarMapCanvas = null;
      return;
    }

    octx.scale(pxPerMeter, pxPerMeter);
    octx.translate(-originX, -originZ);

    octx.fillStyle = 'rgba(30, 44, 62, 0.42)';
    octx.fillRect(b.minX, b.minZ, b.maxX - b.minX, b.maxZ - b.minZ);

    for (const box of map.boxes) {
      if (box.id === 'ground' || box.max.y <= 0) continue;
      const w = box.max.x - box.min.x;
      const d = box.max.z - box.min.z;

      if (box.min.y >= 3.5) {
        octx.fillStyle = 'rgba(148, 163, 184, 0.1)';
        octx.fillRect(box.min.x, box.min.z, w, d);
        continue;
      }

      const isWalkableDeck =
        box.max.y <= 2.45 &&
        (box.material === 'concrete' ||
          box.material === 'floor_tile' ||
          box.material === 'site_floor' ||
          box.material === 'terracotta') &&
        (box.id.includes('platform') ||
          box.id.includes('step') ||
          box.id.includes('deck') ||
          box.id.includes('ramp') ||
          box.id.includes('pad'));

      if (isWalkableDeck) {
        octx.fillStyle =
          box.material === 'site_floor'
            ? 'rgba(239, 71, 111, 0.24)'
            : 'rgba(84, 114, 146, 0.45)';
        octx.fillRect(box.min.x, box.min.z, w, d);
        octx.strokeStyle = 'rgba(148, 178, 210, 0.25)';
        octx.lineWidth = 0.22;
        octx.strokeRect(box.min.x, box.min.z, w, d);
        continue;
      }

      if (box.material === 'accent_ct') {
        octx.fillStyle = 'rgba(78, 168, 222, 0.72)';
      } else if (box.material === 'accent_t') {
        octx.fillStyle = 'rgba(244, 162, 97, 0.72)';
      } else if (box.material === 'crate_wood') {
        octx.fillStyle = 'rgba(176, 142, 98, 0.78)';
      } else if (box.material === 'crate_metal') {
        octx.fillStyle = 'rgba(126, 148, 172, 0.8)';
      } else {
        octx.fillStyle = 'rgba(196, 210, 226, 0.78)';
      }

      octx.fillRect(box.min.x, box.min.z, w, d);
      octx.strokeStyle = 'rgba(8, 13, 20, 0.65)';
      octx.lineWidth = 0.25;
      octx.strokeRect(box.min.x, box.min.z, w, d);
    }

    // Subtle bomb site footprint tint baked into static map layer
    if (map.bombSites) {
      octx.fillStyle = 'rgba(244, 162, 97, 0.14)';
      octx.strokeStyle = 'rgba(244, 162, 97, 0.45)';
      octx.lineWidth = 0.28;
      for (const site of map.bombSites) {
        const sw = site.max.x - site.min.x;
        const sd = site.max.z - site.min.z;
        octx.fillRect(site.min.x, site.min.z, sw, sd);
        octx.strokeRect(site.min.x, site.min.z, sw, sd);
      }
    }

    this.radarMapCanvas = offscreen;
    this.radarMapOriginX = originX;
    this.radarMapOriginZ = originZ;
    this.radarMapWorldW = worldW;
    this.radarMapWorldD = worldD;
  }

  private renderRadar(now: number): void {
    const ctx = this.radarCtx;
    if (!ctx) return;

    const size = RADAR_SIZE;
    const cx = size / 2;
    const cy = size / 2;
    const px = this.lastLocalPos.x;
    const pz = this.lastLocalPos.z;
    const yaw = this.lastLocalYaw;
    const scale = RADAR_SCALE_PX_PER_M;

    ctx.fillStyle = '#0c131d';
    ctx.fillRect(0, 0, size, size);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, 34, 0, Math.PI * 2);
    ctx.arc(cx, cy, 66, 0, Math.PI * 2);
    ctx.moveTo(cx, 0);
    ctx.lineTo(cx, size);
    ctx.moveTo(0, cy);
    ctx.lineTo(size, cy);
    ctx.stroke();

    if (this.radarMapCanvas) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(yaw);
      ctx.scale(scale, scale);
      ctx.translate(-px, -pz);

      ctx.drawImage(
        this.radarMapCanvas,
        this.radarMapOriginX,
        this.radarMapOriginZ,
        this.radarMapWorldW,
        this.radarMapWorldD,
      );

      // Active smoke clouds on radar
      if (this.lastSmokes.length > 0) {
        ctx.fillStyle = 'rgba(190, 204, 218, 0.5)';
        for (let i = 0; i < this.lastSmokes.length; i++) {
          const sm = this.lastSmokes[i];
          ctx.beginPath();
          ctx.arc(sm.x, sm.z, sm.radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.restore();
    }

    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const maxRadius = size / 2 - 9;
    const proj = this.radarProjOut;
    const projectPoint = (wx: number, wz: number): { rx: number; ry: number; clamped: boolean } => {
      const dx = wx - px;
      const dz = wz - pz;
      let ox = (dx * cosY - dz * sinY) * scale;
      let oy = (dx * sinY + dz * cosY) * scale;
      const dist = Math.hypot(ox, oy);
      let clamped = false;
      if (dist > maxRadius) {
        ox = (ox / dist) * maxRadius;
        oy = (oy / dist) * maxRadius;
        clamped = true;
      }
      proj.rx = cx + ox;
      proj.ry = cy + oy;
      proj.clamped = clamped;
      return proj;
    };

    // Bomb site A / B markers on radar (defuse mode)
    if (this.lastMode === 'defuse' && this.currentMap?.bombSites) {
      ctx.font = 'bold 10px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const site of this.currentMap.bombSites) {
        const pt = projectPoint(site.center.x, site.center.z);
        ctx.fillStyle = 'rgba(244, 162, 97, 0.24)';
        ctx.beginPath();
        ctx.arc(pt.rx, pt.ry, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#f4a261';
        ctx.fillText(site.id, pt.rx, pt.ry + 0.5);
      }
    }

    // Local FOV wedge pointing UP (-PI/2) using pre-cached radial gradient
    if (this.radarFovGrad) {
      const halfFovRad = ((this.lastLocalScoped ? 25 : 75) * Math.PI) / 360;
      ctx.fillStyle = this.radarFovGrad;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, 56, -Math.PI / 2 - halfFovRad, -Math.PI / 2 + halfFovRad);
      ctx.closePath();
      ctx.fill();
    }

    // Teammates (TDM & Defuse)
    if (
      (this.lastMode === 'tdm' || this.lastMode === 'defuse') &&
      (this.lastLocalTeam === 'ct' || this.lastLocalTeam === 't')
    ) {
      const mateColor = this.lastLocalTeam === 'ct' ? '#4ea8de' : '#f4a261';
      for (const p of this.lastPlayers) {
        if (!p.alive || p.id === this.localPlayerId || p.team !== this.lastLocalTeam) continue;
        const pt = projectPoint(p.x, p.z);
        ctx.fillStyle = mateColor;
        ctx.strokeStyle = '#091018';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(pt.rx, pt.ry, pt.clamped ? 3.2 : 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    // Bomb indicator on radar (planted for all, dropped for T)
    if (
      this.lastBomb &&
      (this.lastBomb.state === 'planted' ||
        (this.lastBomb.state === 'dropped' && this.lastLocalTeam === 't'))
    ) {
      const pt = projectPoint(this.lastBomb.x, this.lastBomb.z);
      const pulse = 0.5 + 0.5 * Math.sin(now * 0.012);
      ctx.strokeStyle = `rgba(239, 71, 111, ${(0.5 + pulse * 0.5).toFixed(2)})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(pt.rx, pt.ry, 5 + pulse * 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = this.lastBomb.state === 'planted' ? '#ef476f' : '#f4a261';
      ctx.fillRect(pt.rx - 3, pt.ry - 3, 6, 6);
    }

    // Tactical Radio Beacons (pulsing cyan/gold rings)
    for (let i = this.radarBeacons.length - 1; i >= 0; i--) {
      const beacon = this.radarBeacons[i];
      const age = now - beacon.createdAt;
      if (age >= beacon.durationMs) {
        this.radarBeacons.splice(i, 1);
        continue;
      }
      const alpha = Math.max(0, 1 - age / beacon.durationMs);
      const pt = projectPoint(beacon.x, beacon.z);
      const radius = 4 + ((age % 900) / 900) * 12;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = beacon.color;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(pt.rx, pt.ry, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = beacon.color;
      ctx.beginPath();
      ctx.arc(pt.rx, pt.ry, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Enemy recent-fire pings
    for (let i = this.radarPings.length - 1; i >= 0; i--) {
      const ping = this.radarPings[i];
      const age = now - ping.createdAt;
      if (age >= ping.durationMs) {
        this.radarPings.splice(i, 1);
        continue;
      }
      const alpha = Math.max(0, 1 - age / ping.durationMs);
      const pt = projectPoint(ping.x, ping.z);

      const ringRadius = 4 + ((age % 700) / 700) * 8;
      ctx.strokeStyle = `rgba(239, 71, 111, ${(alpha * 0.7).toFixed(2)})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(pt.rx, pt.ry, ringRadius, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = `rgba(239, 71, 111, ${alpha.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(pt.rx, pt.ry, 3.8, 0, Math.PI * 2);
      ctx.fill();
    }

    // Local player directional chevron at center
    ctx.save();
    ctx.translate(cx, cy);
    ctx.fillStyle = '#42ff95';
    ctx.strokeStyle = '#091018';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, -6.5);
    ctx.lineTo(4.8, 4.8);
    ctx.lineTo(0, 2.2);
    ctx.lineTo(-4.8, 4.8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // Rotating North "N" compass indicator
    const nRadius = size / 2 - 11;
    const nx = cx + Math.sin(yaw) * nRadius;
    const ny = cy - Math.cos(yaw) * nRadius;
    ctx.fillStyle = 'rgba(10, 15, 22, 0.85)';
    ctx.beginPath();
    ctx.arc(nx, ny, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#f4a261';
    ctx.font = 'bold 9px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', nx, ny + 0.5);
  }

  private buildScopeSvgMarkup(): string {
    const ticks: string[] = [];
    for (let i = -4; i <= 4; i++) {
      if (i === 0) continue;
      const pos = i * 58;
      const half = Math.abs(i) % 2 === 0 ? 11 : 6;
      ticks.push(`<line x1="${pos}" y1="${-half}" x2="${pos}" y2="${half}" stroke="#06080b" stroke-width="2"/>`);
      ticks.push(`<line x1="${-half}" y1="${pos}" x2="${half}" y2="${pos}" stroke="#06080b" stroke-width="2"/>`);
    }
    return `
      <svg style="width:84vmin;height:84vmin;display:block;overflow:visible;" viewBox="-500 -500 1000 1000" fill="none">
        <circle cx="0" cy="0" r="488" stroke="#0b1016" stroke-width="18"/>
        <circle cx="0" cy="0" r="478" stroke="rgba(148,163,184,0.22)" stroke-width="1.5"/>
        <line x1="-485" y1="0" x2="-270" y2="0" stroke="#05070a" stroke-width="5.5"/>
        <line x1="270" y1="0" x2="485" y2="0" stroke="#05070a" stroke-width="5.5"/>
        <line x1="0" y1="270" x2="0" y2="485" stroke="#05070a" stroke-width="5.5"/>
        <line x1="-485" y1="0" x2="485" y2="0" stroke="#05070a" stroke-width="1.5"/>
        <line x1="0" y1="-485" x2="0" y2="485" stroke="#05070a" stroke-width="1.5"/>
        ${ticks.join('')}
        <circle cx="0" cy="0" r="2.2" fill="#ef476f"/>
      </svg>
    `;
  }
}
