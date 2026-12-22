import { MAPS } from '../../shared/maps';
import type { MapDef, MapId, Vec3 } from '../../shared/maps';
import type {
  BombMatchInfo,
  GameEvent,
  GameMode,
  Loadout,
  MatchState,
  PlayerSnapshot,
  ServerMessage,
  Team,
} from '../../shared/protocol';
import { DEFAULT_LOADOUT, WEAPONS, getWeaponBySlot } from '../../shared/weapons';
import { getEffectiveWeapon } from '../../shared/config';
import type { WeaponId, WeaponSlot } from '../../shared/weapons';
import {
  formatMatchTime,
  getMapShortName,
  getWeaponDisplayName,
  getWeaponShortLabel,
} from './lobby';

export type KillFeedEntry = Extract<GameEvent, { kind: 'kill' }>;
export type ChatDisplayMessage = Extract<ServerMessage, { type: 'chat' }>;

export interface HudUpdateState {
  match: MatchState | null;
  localPlayer: PlayerSnapshot | null;
  players: readonly PlayerSnapshot[];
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

const MAX_KILLFEED_ITEMS = 5;
const KILLFEED_LIFETIME_MS = 6000;
const KILLFEED_FADE_MS = 500;
const MAX_CHAT_ITEMS = 12;
const CHAT_VISIBLE_IDLE_MS = 10000;
const RADAR_SIZE = 160;
const RADAR_SCALE_PX_PER_M = 3.1;
const RADAR_PING_DURATION_MS = 2400;

function teamTextClass(team: Team): string {
  if (team === 'ct') return 'team-text-ct';
  if (team === 't') return 'team-text-t';
  return 'team-text-ffa';
}

function teamBadgeClass(team: Team): string {
  if (team === 'ct') return 'mc-badge mc-badge-ct';
  if (team === 't') return 'mc-badge mc-badge-t';
  return 'mc-badge mc-badge-ffa';
}

function teamShortLabel(team: Team): string {
  if (team === 'ct') return 'CT';
  if (team === 't') return 'T';
  return 'FFA';
}

export class HudView {
  private readonly layer: HTMLDivElement;
  private readonly pointerLockBanner: HTMLDivElement;
  private readonly callbacks: HudCallbacks;

  private visible = false;
  private pointerLocked = false;
  private pauseMenuOpen = false;
  private matchEnded = false;
  private chatOpen = false;
  private touchMode = false;
  private lastSlotTouchMs = 0;

  private localPlayerId: string | null = null;
  private currentLoadout: Loadout = { ...DEFAULT_LOADOUT };
  private currentMap: MapDef | null = null;
  private lastLocalPos: Vec3 = { x: 0, y: 0, z: 0 };
  private lastLocalYaw = 0;
  private lastLocalScoped = false;
  private lastLocalTeam: Team = 'ffa';
  private lastMode: GameMode = 'tdm';
  private lastPlayers: readonly PlayerSnapshot[] = [];

  // Animation states
  private rafId: number | null = null;
  private currentSpreadGap = 6;
  private targetSpreadGap = 6;
  private hitmarkerStart = 0;
  private hitmarkerDuration = 140;
  private hitmarkerHeadshot = false;
  private flashStart = 0;
  private flashDurationMs = 0;
  private flashIntensity = 0;
  private hurtVignetteUntil = 0;
  private nextDamageId = 1;
  private damageArcs: ActiveDamageArc[] = [];
  private radarPings: RadarPing[] = [];
  private killItems: KillFeedItemState[] = [];
  private chatItems: ChatItemState[] = [];
  private deathContext: DeathContext | null = null;

  // DOM refs
  private readonly flashOverlay: HTMLDivElement;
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
  private readonly moneyEl: HTMLDivElement;
  private readonly bombStatusEl: HTMLDivElement;
  private readonly actionBarEl: HTMLDivElement;
  private readonly actionFillEl: HTMLDivElement;
  private readonly actionLabelEl: HTMLSpanElement;
  private readonly spectateBadgeEl: HTMLDivElement;
  private customCrosshairGap = 4;

  // Radar refs
  private readonly radarCanvas: HTMLCanvasElement;
  private readonly radarCtx: CanvasRenderingContext2D | null;
  private readonly radarCaption: HTMLDivElement;

  // Killfeed
  private readonly killfeedEl: HTMLDivElement;

  // Vitality refs
  private readonly vitalityEl: HTMLDivElement;
  private readonly teamBadgeEl: HTMLSpanElement;
  private readonly spawnProtEl: HTMLSpanElement;
  private readonly hpValueEl: HTMLSpanElement;
  private readonly hpFillEl: HTMLDivElement;
  private readonly armorGroupEl: HTMLDivElement;
  private readonly armorValueEl: HTMLSpanElement;

  // Weapon & slot strip refs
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

    // 2. Hurt / low-HP vignette
    this.hurtVignette = document.createElement('div');
    this.hurtVignette.className = 'hud-hurt-vignette';

    // 3. AWP Sniper Scope Overlay
    this.scopeEl = document.createElement('div');
    this.scopeEl.className = 'hud-scope hidden';
    this.scopeEl.dataset.testid = 'hud-scope';
    this.scopeEl.style.background =
      'radial-gradient(circle at center, rgba(165, 220, 255, 0.03) 0%, rgba(10, 18, 28, 0.05) 37.5vmin, rgba(0, 0, 0, 0.72) 40.6vmin, #000000 41.3vmin, #000000 100%)';
    this.scopeEl.innerHTML = this.buildScopeSvgMarkup();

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
    this.moneyEl = document.createElement('div');
    this.moneyEl.className = 'hud-money tabular hidden';
    this.moneyEl.dataset.testid = 'hud-money';
    this.moneyEl.textContent = '$800';
    centerClock.append(this.timerEl, this.matchMetaEl, this.moneyEl);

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
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.radarCanvas.width = RADAR_SIZE * dpr;
    this.radarCanvas.height = RADAR_SIZE * dpr;
    this.radarCtx = this.radarCanvas.getContext('2d');
    if (this.radarCtx) {
      this.radarCtx.scale(dpr, dpr);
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

    // 10. Bottom-Left Vitality Panel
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

    this.armorGroupEl = document.createElement('div');
    this.armorGroupEl.className = 'hud-hp-group hud-armor-group hidden';
    const armorLabel = document.createElement('span');
    armorLabel.className = 'hud-hp-label';
    armorLabel.textContent = '护甲';
    this.armorValueEl = document.createElement('span');
    this.armorValueEl.className = 'hud-armor-value tabular';
    this.armorValueEl.textContent = '0';
    this.armorGroupEl.append(armorLabel, this.armorValueEl);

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
    vitTop.append(hpGroup, this.armorGroupEl, badgeRight);

    const hpTrack = document.createElement('div');
    hpTrack.className = 'hud-hp-track';
    this.hpFillEl = document.createElement('div');
    this.hpFillEl.className = 'hud-hp-fill';
    hpTrack.appendChild(this.hpFillEl);

    this.vitalityEl.append(vitTop, hpTrack);

    // 11. Bottom-Right Weapon & Slot Strip
    const weaponDock = document.createElement('div');
    weaponDock.className = 'hud-weapon-dock';
    weaponDock.dataset.testid = 'hud-weapon';

    const slotStrip = document.createElement('div');
    slotStrip.className = 'hud-slot-strip';
    const slotDefs: ReadonlyArray<{ slot: WeaponSlot; defaultLabel: string; hasCount: boolean }> = [
      { slot: 1, defaultLabel: 'AK-47', hasCount: false },
      { slot: 2, defaultLabel: 'Deagle', hasCount: false },
      { slot: 3, defaultLabel: '战术刀', hasCount: false },
      { slot: 4, defaultLabel: '高爆雷', hasCount: true },
      { slot: 5, defaultLabel: '闪光弹', hasCount: true },
      { slot: 6, defaultLabel: '烟雾弹', hasCount: true },
      { slot: 7, defaultLabel: '燃烧瓶', hasCount: true },
      { slot: 8, defaultLabel: '诱饵弹', hasCount: true },
    ];
    for (const def of slotDefs) {
      const item = document.createElement('div');
      item.className = 'hud-slot-item';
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
    this.reloadWrapEl.className = 'hud-reload-wrap hidden';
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
    weaponDock.append(slotStrip, ammoPanel);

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

    // 13. In-Game Chat Box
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

    // Bomb / spectate overlays
    this.bombStatusEl = document.createElement('div');
    this.bombStatusEl.className = 'hud-bomb-status hidden';
    this.bombStatusEl.dataset.testid = 'hud-bomb-status';

    this.actionBarEl = document.createElement('div');
    this.actionBarEl.className = 'hud-action-bar hidden';
    this.actionLabelEl = document.createElement('span');
    this.actionLabelEl.className = 'hud-action-label';
    const actionTrack = document.createElement('div');
    actionTrack.className = 'hud-action-track';
    this.actionFillEl = document.createElement('div');
    this.actionFillEl.className = 'hud-action-fill';
    actionTrack.appendChild(this.actionFillEl);
    this.actionBarEl.append(this.actionLabelEl, actionTrack);

    this.spectateBadgeEl = document.createElement('div');
    this.spectateBadgeEl.className = 'hud-spectate-badge hidden';
    this.spectateBadgeEl.dataset.testid = 'hud-spectate-badge';

    // Assemble HUD Layer
    this.layer.append(
      this.bombStatusEl,
      this.actionBarEl,
      this.spectateBadgeEl,
      this.hurtVignette,
      this.scopeEl,
      this.crosshairEl,
      this.damageRingEl,
      this.hitmarkerEl,
      topBar,
      radarWrap,
      this.killfeedEl,
      this.chatContainerEl,
      this.vitalityEl,
      weaponDock,
      this.deathBannerEl,
      this.flashOverlay,
    );

    // 14. Click-to-Play / Pointer Lock Banner (sibling layer with pointer-events: auto)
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
    lockSub.textContent = 'B 切换装备 · Tab 查看记分板 · T 打开聊天';
    lockCard.append(lockTitle, lockSub);
    this.pointerLockBanner.appendChild(lockCard);

    this.pointerLockBanner.addEventListener('click', () => {
      this.callbacks.onRequestPointerLock?.();
    });

    parent.append(this.layer, this.pointerLockBanner);
  }

  public show(): void {
    this.visible = true;
    this.layer.classList.remove('hidden');
    this.updatePointerLockBanner();
    this.startAnimLoop();
  }

  public hide(): void {
    this.visible = false;
    this.layer.classList.add('hidden');
    this.pointerLockBanner.classList.add('hidden');
    this.closeChatInput();
    this.stopAnimLoop();
    this.resetMatchEffects();
  }

  public setLocalPlayerId(id: string | null): void {
    this.localPlayerId = id;
  }

  public setLoadout(loadout: Loadout): void {
    this.currentLoadout = { ...loadout };
    this.updateSlotLabels();
  }

  public setMap(mapId: MapId | null): void {
    this.currentMap = mapId ? (MAPS[mapId] ?? null) : null;
    this.radarCaption.textContent = mapId ? getMapShortName(mapId) : '战术雷达';
  }

  public setPointerLocked(locked: boolean): void {
    this.pointerLocked = locked;
    this.updatePointerLockBanner();
  }

  public setTouchMode(enabled: boolean): void {
    this.touchMode = enabled;
    this.deathHintEl.textContent = enabled
      ? '点击右上角「菜单」切换武器配置'
      : '按 B 切换武器配置';
    this.updatePointerLockBanner();
  }

  public setPauseMenuOpen(open: boolean): void {
    this.pauseMenuOpen = open;
    this.updatePointerLockBanner();
  }

  /** Apply HUD customization: crosshair size/color/gap, HUD scale & opacity (Prompt 5). */
  public applyAppearance(appearance: {
    crosshairColor: string;
    crosshairSize: number;
    crosshairGap: number;
    hudScale: number;
    hudOpacity: number;
  }): void {
    this.customCrosshairGap = Math.max(0, appearance.crosshairGap);
    const st = this.layer.style;
    st.setProperty('--xhair-color', appearance.crosshairColor);
    st.setProperty('--xhair-size', `${appearance.crosshairSize}px`);
    st.setProperty('--xhair-thickness', `${Math.max(1, Math.round(appearance.crosshairSize / 5))}px`);
    st.setProperty('--hud-scale', String(appearance.hudScale));
    st.setProperty('--hud-opacity', String(appearance.hudOpacity));
  }

  public setSpectateBadge(text: string | null): void {
    if (text) {
      this.spectateBadgeEl.textContent = text;
      this.spectateBadgeEl.classList.remove('hidden');
    } else {
      this.spectateBadgeEl.classList.add('hidden');
    }
  }

  public setMatchEnded(ended: boolean): void {
    this.matchEnded = ended;
    if (ended) {
      this.deathBannerEl.classList.add('hidden');
      this.scopeEl.classList.add('hidden');
    }
    this.updatePointerLockBanner();
  }

  public resetMatchEffects(): void {
    this.flashStart = 0;
    this.flashDurationMs = 0;
    this.flashIntensity = 0;
    this.flashOverlay.style.opacity = '0';
    this.hurtVignetteUntil = 0;
    this.hurtVignette.style.opacity = '0';
    this.hitmarkerStart = 0;
    this.hitmarkerEl.style.opacity = '0';
    for (const arc of this.damageArcs) {
      arc.el.remove();
    }
    this.damageArcs = [];
    this.radarPings = [];
    this.deathContext = null;
    this.deathBannerEl.classList.add('hidden');
    for (const item of this.killItems) {
      item.el.remove();
    }
    this.killItems = [];
    this.bombStatusEl.classList.add('hidden');
    this.actionBarEl.classList.add('hidden');
    this.spectateBadgeEl.classList.add('hidden');
    this.moneyEl.classList.add('hidden');
  }

  public clearChat(): void {
    for (const item of this.chatItems) {
      item.el.remove();
    }
    this.chatItems = [];
  }

  public update(state: HudUpdateState): void {
    const { match, localPlayer, players } = state;
    this.lastPlayers = players;

    if (state.loadout) {
      this.currentLoadout = { ...state.loadout };
    }

    if (match) {
      this.lastMode = match.mode;
      if (!this.currentMap || this.currentMap.id !== match.mapId) {
        this.setMap(match.mapId);
      }
      this.updateTopBar(match, localPlayer, players);
    }

    if (localPlayer) {
      this.localPlayerId = localPlayer.id;
      this.lastLocalTeam = localPlayer.team;
      this.lastLocalScoped = localPlayer.scoped && localPlayer.alive;
      this.lastLocalPos = state.localPos
        ? { ...state.localPos }
        : { x: localPlayer.x, y: localPlayer.y, z: localPlayer.z };
      this.lastLocalYaw = state.localYaw ?? localPlayer.yaw;

      // Sync active primary/secondary name into slot strip if server loadout differs
      if (localPlayer.activeSlot === 1 && localPlayer.weaponId !== this.currentLoadout.primary) {
        const w = WEAPONS[localPlayer.weaponId];
        if (w && w.slot === 1) {
          this.currentLoadout = {
            ...this.currentLoadout,
            primary: localPlayer.weaponId as Loadout['primary'],
          };
        }
      } else if (
        localPlayer.activeSlot === 2 &&
        localPlayer.weaponId !== this.currentLoadout.secondary
      ) {
        const w = WEAPONS[localPlayer.weaponId];
        if (w && w.slot === 2) {
          this.currentLoadout = {
            ...this.currentLoadout,
            secondary: localPlayer.weaponId as Loadout['secondary'],
          };
        }
      }

      // Dynamic spread crosshair target
      const spread =
        state.spread ?? getEffectiveWeapon(localPlayer.weaponId, this.lastMode).baseSpread ?? 0.01;
      this.targetSpreadGap = Math.max(
        0,
        Math.min(48, this.customCrosshairGap + spread * 320),
      );

      // Scope & crosshair visibility
      const showScope = localPlayer.alive && localPlayer.scoped && !this.matchEnded;
      this.scopeEl.classList.toggle('hidden', !showScope);
      const showCrosshair = localPlayer.alive && !localPlayer.scoped && !this.matchEnded;
      this.crosshairEl.classList.toggle('hidden', !showCrosshair);

      // Sync snapshot flashBlindSec as fallback if flash overlay isn't already running stronger
      if (localPlayer.flashBlindSec > 0.05) {
        const now = performance.now();
        const remainingMs = this.flashStart + this.flashDurationMs - now;
        if (remainingMs < localPlayer.flashBlindSec * 600) {
          this.triggerFlash(Math.min(1, localPlayer.flashBlindSec / 2.2), localPlayer.flashBlindSec);
        }
      }

      this.updateVitality(localPlayer, Boolean(state.spawnProtected));
      this.updateWeaponDock(localPlayer);
      this.updateDeathBanner(localPlayer);
    } else {
      this.scopeEl.classList.add('hidden');
      this.crosshairEl.classList.add('hidden');
      this.deathBannerEl.classList.add('hidden');
    }

    this.updateBombHud(match, localPlayer);
  }

  private updateBombHud(match: MatchState | null, localPlayer: PlayerSnapshot | null): void {
    const bomb: BombMatchInfo | undefined = match?.mode === 'bomb' ? match.bomb : undefined;
    if (!bomb) {
      this.moneyEl.classList.add('hidden');
      this.bombStatusEl.classList.add('hidden');
      this.actionBarEl.classList.add('hidden');
      this.armorGroupEl.classList.add('hidden');
      return;
    }
    const money = localPlayer?.money ?? 0;
    this.moneyEl.classList.remove('hidden');
    this.moneyEl.textContent = `$ ${money}`;

    if (bomb.bombState === 'planted') {
      this.bombStatusEl.classList.remove('hidden');
      this.bombStatusEl.textContent = `炸弹已安放 · ${bomb.bombSite ?? ''} 点 · ${formatMatchTime(bomb.bombTimerSec)}`;
    } else if (bomb.bombState === 'dropped') {
      this.bombStatusEl.classList.remove('hidden');
      this.bombStatusEl.textContent = '炸弹已掉落';
    } else if (bomb.roundPhase === 'round_end' && bomb.roundWinner) {
      this.bombStatusEl.classList.remove('hidden');
      this.bombStatusEl.textContent = `${bomb.roundWinner === 'ct' ? 'CT' : 'T'} 赢得回合`;
    } else {
      this.bombStatusEl.classList.add('hidden');
    }

    if (localPlayer?.actionKind && (localPlayer.actionProgress ?? 0) > 0) {
      this.actionBarEl.classList.remove('hidden');
      this.actionLabelEl.textContent =
        localPlayer.actionKind === 'plant' ? '安放炸弹中…' : '拆弹中…';
      this.actionFillEl.style.width = `${Math.round((localPlayer.actionProgress ?? 0) * 100)}%`;
    } else {
      this.actionBarEl.classList.add('hidden');
    }
  }

  public pushKill(event: KillFeedEntry): void {
    const now = performance.now();

    // Capture death context if local player was killed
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
    // Arc drawn cleanly at 12 o'clock (top center of 240x240 ring)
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
    this.chatOpen = true;
    this.chatContainerEl.classList.add('chat-open');
    this.chatInputRowEl.classList.remove('hidden');
    for (const item of this.chatItems) {
      item.el.style.opacity = '1';
      item.el.style.display = '';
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
    this.stopAnimLoop();
    this.resetMatchEffects();
    this.clearChat();
    this.layer.remove();
    this.pointerLockBanner.remove();
  }

  private updatePointerLockBanner(): void {
    const shouldShow =
      this.visible &&
      !this.touchMode &&
      !this.pointerLocked &&
      !this.pauseMenuOpen &&
      !this.chatOpen &&
      !this.matchEnded;
    this.pointerLockBanner.classList.toggle('hidden', !shouldShow);
  }

  private updateTopBar(
    match: MatchState,
    localPlayer: PlayerSnapshot | null,
    players: readonly PlayerSnapshot[],
  ): void {
    this.timerEl.textContent = formatMatchTime(match.timeRemainingSec);
    this.timerEl.classList.toggle('timer-urgent', match.timeRemainingSec > 0 && match.timeRemainingSec <= 30);

    if (match.mode === 'bomb' && match.bomb) {
      const b = match.bomb;
      this.topLeftBox.className = 'hud-score-box score-ct';
      this.topLeftLabel.textContent = 'CT 回合';
      this.topLeftVal.className = 'hud-score-value team-text-ct tabular';
      this.topLeftVal.textContent = String(match.scores.ct);

      this.topRightBox.className = 'hud-score-box score-t';
      this.topRightLabel.textContent = 'T 回合';
      this.topRightVal.className = 'hud-score-value team-text-t tabular';
      this.topRightVal.textContent = String(match.scores.t);

      const phaseTimer = b.roundPhase === 'planted' ? b.bombTimerSec : b.phaseRemainingSec;
      this.timerEl.textContent = formatMatchTime(phaseTimer);
      this.timerEl.classList.toggle(
        'timer-urgent',
        b.roundPhase === 'planted' || (phaseTimer > 0 && phaseTimer <= 10),
      );
      const phaseNames: Record<string, string> = {
        warmup: '热身',
        buy: '购买阶段',
        live: '回合进行中',
        planted: '炸弹倒计时',
        round_end: '回合结束',
      };
      this.matchMetaEl.textContent = `第 ${b.roundNumber} 回合 · ${phaseNames[b.roundPhase] ?? ''} · ${b.roundsToWin} 胜`;
      return;
    }
    if (match.mode === 'tdm') {
      this.topLeftBox.className = 'hud-score-box score-ct';
      this.topLeftLabel.textContent = 'CT 蓝方';
      this.topLeftVal.className = 'hud-score-value team-text-ct tabular';
      this.topLeftVal.textContent = String(match.scores.ct);

      this.topRightBox.className = 'hud-score-box score-t';
      this.topRightLabel.textContent = 'T 橙方';
      this.topRightVal.className = 'hud-score-value team-text-t tabular';
      this.topRightVal.textContent = String(match.scores.t);

      this.matchMetaEl.textContent = `${getMapShortName(match.mapId)} · 目标 ${match.scoreLimit} 击杀`;
    } else {
      const sorted = [...players].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
      const leader = sorted[0];
      const selfRank = localPlayer
        ? sorted.findIndex((p) => p.id === localPlayer.id) + 1
        : 0;
      const selfKills = localPlayer ? localPlayer.kills : 0;

      this.topLeftBox.className = 'hud-score-box score-ffa-left';
      this.topLeftLabel.textContent = '我的击杀';
      this.topLeftVal.className = 'hud-score-value team-text-ffa tabular';
      this.topLeftVal.textContent = `${selfKills}/${match.scoreLimit}`;

      this.topRightBox.className = 'hud-score-box score-ffa-right';
      this.topRightLabel.textContent = '当前排名';
      this.topRightVal.className = 'hud-score-value team-text-ct tabular';
      this.topRightVal.textContent = selfRank > 0 ? `#${selfRank}` : '-';

      this.matchMetaEl.textContent = leader
        ? `领跑: ${leader.name} (${leader.kills})`
        : `${getMapShortName(match.mapId)} · 个人混战`;
    }
  }

  private updateVitality(player: PlayerSnapshot, spawnProtected: boolean): void {
    const hp = Math.max(0, Math.round(player.alive ? player.hp : 0));
    this.hpValueEl.textContent = String(hp);
    this.hpFillEl.style.width = `${Math.min(100, hp)}%`;

    const isLow = player.alive && hp > 0 && hp < 30;
    this.vitalityEl.classList.toggle('hp-low', isLow);

    this.teamBadgeEl.className = teamBadgeClass(player.team);
    this.teamBadgeEl.textContent = teamShortLabel(player.team);

    this.spawnProtEl.classList.toggle('hidden', !(spawnProtected && player.alive));

    if (typeof player.armor === 'number') {
      this.armorGroupEl.classList.remove('hidden');
      this.armorValueEl.textContent = String(Math.round(player.armor));
    } else {
      this.armorGroupEl.classList.add('hidden');
    }
  }

  private updateSlotLabels(player?: PlayerSnapshot): void {
    const slot1 = this.slotNameElements.get(1);
    if (slot1) {
      if (this.lastMode === 'bomb' && player && !player.hasPrimary) {
        slot1.textContent = '主武器';
      } else {
        const primary = (this.lastMode === 'bomb' ? player?.primaryWeaponId : undefined) ?? this.currentLoadout.primary;
        slot1.textContent = getWeaponShortLabel(primary);
      }
    }
    const slot2 = this.slotNameElements.get(2);
    if (slot2) {
      const secondary =
        (this.lastMode === 'bomb' ? player?.secondaryWeaponId : undefined) ?? this.currentLoadout.secondary;
      slot2.textContent = getWeaponShortLabel(secondary);
    }
    const slot7 = this.slotNameElements.get(7);
    if (slot7) {
      const team = player?.team ?? 't';
      slot7.textContent = getWeaponShortLabel(getWeaponBySlot(this.currentLoadout, 7, team));
    }
  }

  private updateWeaponDock(player: PlayerSnapshot): void {
    this.updateSlotLabels(player);

    const wepDef = getEffectiveWeapon(player.weaponId, this.lastMode);
    this.weaponNameEl.textContent = getWeaponDisplayName(player.weaponId);

    this.ammoMagEl.classList.remove('ammo-low', 'ammo-empty');
    if (wepDef.kind === 'melee') {
      this.ammoMagEl.textContent = '∞';
      this.ammoSepEl.classList.add('hidden');
      this.ammoReserveEl.classList.add('hidden');
    } else if (wepDef.kind === 'grenade') {
      const count = this.grenadeCountFor(player, player.weaponId) ? 1 : 0;
      this.ammoMagEl.textContent = String(count);
      if (count === 0) this.ammoMagEl.classList.add('ammo-empty');
      this.ammoSepEl.classList.add('hidden');
      this.ammoReserveEl.classList.add('hidden');
    } else {
      this.ammoMagEl.textContent = String(player.ammoInMag);
      this.ammoSepEl.classList.remove('hidden');
      this.ammoReserveEl.classList.remove('hidden');
      this.ammoReserveEl.textContent = String(player.ammoReserve);
      if (player.ammoInMag === 0) {
        this.ammoMagEl.classList.add('ammo-empty');
      } else if (wepDef.magSize > 0 && player.ammoInMag <= Math.ceil(wepDef.magSize * 0.25)) {
        this.ammoMagEl.classList.add('ammo-low');
      }
    }

    // Reload bar
    if (player.reloading && wepDef.reloadTimeSec > 0) {
      this.reloadWrapEl.classList.remove('hidden');
      const rem = Math.max(0, player.reloadRemainingSec);
      const pct = Math.max(0, Math.min(100, (1 - rem / wepDef.reloadTimeSec) * 100));
      this.reloadTimeEl.textContent = `${rem.toFixed(1)}s`;
      this.reloadFillEl.style.width = `${pct.toFixed(1)}%`;
    } else {
      this.reloadWrapEl.classList.add('hidden');
    }

    // 1-8 Slot strip
    const slotGrenadeIds: Record<number, WeaponId> = {
      4: 'he',
      5: 'flash',
      6: 'smoke',
      7: player.team === 'ct' ? 'incendiary' : 'molotov',
      8: 'decoy',
    };
    for (const slot of [4, 5, 6, 7, 8] as const) {
      const countEl = this.slotCountElements.get(slot);
      if (countEl) countEl.textContent = this.grenadeCountFor(player, slotGrenadeIds[slot]) ? '1' : '0';
    }

    for (const [slot, el] of this.slotElements.entries()) {
      el.classList.toggle('active', player.activeSlot === slot);
      const depleted = slot >= 4 && slot <= 8 ? !this.grenadeCountFor(player, slotGrenadeIds[slot]) : false;
      el.classList.toggle('depleted', depleted);
    }
  }

  private grenadeCountFor(player: PlayerSnapshot, weaponId: WeaponId): boolean {
    switch (weaponId) {
      case 'he':
        return player.hasHe;
      case 'flash':
        return player.hasFlash;
      case 'smoke':
        return Boolean(player.hasSmoke);
      case 'molotov':
        return Boolean(player.hasMolotov);
      case 'incendiary':
        return Boolean(player.hasIncendiary);
      case 'decoy':
        return Boolean(player.hasDecoy);
      default:
        return false;
    }
  }

  private updateDeathBanner(player: PlayerSnapshot): void {
    if (player.alive || this.matchEnded) {
      this.deathBannerEl.classList.add('hidden');
      if (player.alive) {
        this.deathContext = null;
      }
      return;
    }

    this.deathBannerEl.classList.remove('hidden');
    if (this.deathContext) {
      this.deathKillerNameEl.className = teamTextClass(this.deathContext.killerTeam);
      this.deathKillerNameEl.textContent = this.deathContext.killerName;
      this.deathWeaponEl.textContent = getWeaponDisplayName(this.deathContext.weaponId);
      this.deathWeaponEl.classList.remove('hidden');
      this.deathHsEl.classList.toggle('hidden', !this.deathContext.headshot);
    } else {
      this.deathKillerNameEl.className = '';
      this.deathKillerNameEl.textContent = '阵亡';
      this.deathWeaponEl.classList.add('hidden');
      this.deathHsEl.classList.add('hidden');
    }
    this.deathTimerEl.textContent = `${Math.max(0, player.respawnTimerSec).toFixed(1)}s`;
  }

  private startAnimLoop(): void {
    if (this.rafId !== null) return;
    const tick = (now: number): void => {
      if (!this.visible) {
        this.rafId = null;
        return;
      }
      this.renderFrameEffects(now);
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private stopAnimLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private renderFrameEffects(now: number): void {
    // 1. Smooth crosshair spread gap
    this.currentSpreadGap += (this.targetSpreadGap - this.currentSpreadGap) * 0.28;
    this.crosshairEl.style.setProperty('--xhair-gap', `${this.currentSpreadGap.toFixed(1)}px`);

    // 2. Hitmarker animation
    if (this.hitmarkerStart > 0) {
      const elapsed = now - this.hitmarkerStart;
      if (elapsed >= this.hitmarkerDuration) {
        this.hitmarkerStart = 0;
        this.hitmarkerEl.style.opacity = '0';
      } else {
        const progress = elapsed / this.hitmarkerDuration;
        const opacity = Math.max(0, 1 - progress * progress);
        const startScale = this.hitmarkerHeadshot ? 1.48 : 1.12;
        const endScale = this.hitmarkerHeadshot ? 1.05 : 0.92;
        const scale = startScale + (endScale - startScale) * progress;
        this.hitmarkerEl.style.opacity = opacity.toFixed(3);
        this.hitmarkerEl.style.transform = `scale(${scale.toFixed(3)})`;
      }
    }

    // 3. Flashbang smooth whiteout decay
    const flashOp = this.computeFlashOpacity(now);
    this.flashOverlay.style.opacity = flashOp > 0.002 ? flashOp.toFixed(3) : '0';

    // 4. Hurt vignette
    if (now < this.hurtVignetteUntil) {
      const rem = (this.hurtVignetteUntil - now) / 360;
      this.hurtVignette.style.opacity = Math.min(0.85, rem).toFixed(3);
    } else {
      this.hurtVignette.style.opacity = '0';
    }

    // 5. Directional damage arcs
    this.updateDamageArcs(now);

    // 6. Killfeed auto-fade (6s)
    for (let i = this.killItems.length - 1; i >= 0; i--) {
      const item = this.killItems[i];
      const age = now - item.createdAt;
      if (age >= KILLFEED_LIFETIME_MS + KILLFEED_FADE_MS) {
        item.el.remove();
        this.killItems.splice(i, 1);
      } else if (age >= KILLFEED_LIFETIME_MS) {
        const fade = 1 - (age - KILLFEED_LIFETIME_MS) / KILLFEED_FADE_MS;
        item.el.style.opacity = Math.max(0, fade).toFixed(2);
      }
    }

    // 7. Chat idle auto-fade
    if (!this.chatOpen) {
      for (const item of this.chatItems) {
        const age = now - item.createdAt;
        if (age > CHAT_VISIBLE_IDLE_MS + 1000) {
          item.el.style.opacity = '0';
          item.el.style.display = 'none';
        } else if (age > CHAT_VISIBLE_IDLE_MS) {
          item.el.style.display = '';
          item.el.style.opacity = Math.max(0, 1 - (age - CHAT_VISIBLE_IDLE_MS) / 1000).toFixed(2);
        } else {
          item.el.style.display = '';
          item.el.style.opacity = '1';
        }
      }
    }

    // 8. Tactical radar render
    this.renderRadar(now);
  }

  private computeFlashOpacity(now: number): number {
    if (this.flashStart <= 0 || this.flashDurationMs <= 0) return 0;
    const elapsed = now - this.flashStart;
    if (elapsed >= this.flashDurationMs) {
      this.flashStart = 0;
      return 0;
    }
    const progress = elapsed / this.flashDurationMs;
    // Hold peak blind for first 35% of duration, then smooth power ease-out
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

    ctx.clearRect(0, 0, size, size);

    // Radar background
    ctx.fillStyle = '#0c131d';
    ctx.fillRect(0, 0, size, size);

    // Subtle range circles & tactical cross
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

    // Rotate & translate world space: yaw=0 -> -Z North is UP on radar
    if (this.currentMap) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(yaw);
      ctx.scale(scale, scale);
      ctx.translate(-px, -pz);

      // Playable floor outline
      const b = this.currentMap.bounds;
      ctx.fillStyle = 'rgba(30, 44, 62, 0.42)';
      ctx.fillRect(b.minX, b.minZ, b.maxX - b.minX, b.maxZ - b.minZ);

      // Map boxes from MapDef.boxes
      for (const box of this.currentMap.boxes) {
        if (box.id === 'ground' || box.max.y <= 0) continue;
        const w = box.max.x - box.min.x;
        const d = box.max.z - box.min.z;

        // Overhead roofs / lintels: keep corridors readable
        if (box.min.y >= 3.5) {
          ctx.fillStyle = 'rgba(148, 163, 184, 0.1)';
          ctx.fillRect(box.min.x, box.min.z, w, d);
          continue;
        }

        // Walkable elevated platforms / stairs
        const isWalkableDeck =
          box.max.y <= 2.05 &&
          (box.material === 'concrete' || box.material === 'floor_tile') &&
          (box.id.includes('platform') ||
            box.id.includes('step') ||
            box.id.includes('deck') ||
            box.id.includes('ramp'));

        if (isWalkableDeck) {
          ctx.fillStyle = 'rgba(84, 114, 146, 0.45)';
          ctx.fillRect(box.min.x, box.min.z, w, d);
          ctx.strokeStyle = 'rgba(148, 178, 210, 0.25)';
          ctx.lineWidth = 0.22;
          ctx.strokeRect(box.min.x, box.min.z, w, d);
          continue;
        }

        if (box.material === 'accent_ct') {
          ctx.fillStyle = 'rgba(78, 168, 222, 0.72)';
        } else if (box.material === 'accent_t') {
          ctx.fillStyle = 'rgba(244, 162, 97, 0.72)';
        } else if (box.material === 'crate_wood') {
          ctx.fillStyle = 'rgba(176, 142, 98, 0.78)';
        } else if (box.material === 'crate_metal') {
          ctx.fillStyle = 'rgba(126, 148, 172, 0.8)';
        } else {
          ctx.fillStyle = 'rgba(196, 210, 226, 0.78)';
        }

        ctx.fillRect(box.min.x, box.min.z, w, d);
        ctx.strokeStyle = 'rgba(8, 13, 20, 0.65)';
        ctx.lineWidth = 0.25;
        ctx.strokeRect(box.min.x, box.min.z, w, d);
      }
      ctx.restore();
    }

    // Helper to project world (wx, wz) into rotated radar canvas coordinates
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const maxRadius = size / 2 - 9;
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
      return { rx: cx + ox, ry: cy + oy, clamped };
    };

    // Local FOV wedge pointing UP (-PI/2)
    const halfFovRad = ((this.lastLocalScoped ? 25 : 75) * Math.PI) / 360;
    const fovGrad = ctx.createRadialGradient(cx, cy, 2, cx, cy, 56);
    fovGrad.addColorStop(0, 'rgba(78, 168, 222, 0.34)');
    fovGrad.addColorStop(1, 'rgba(78, 168, 222, 0.0)');
    ctx.fillStyle = fovGrad;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, 56, -Math.PI / 2 - halfFovRad, -Math.PI / 2 + halfFovRad);
    ctx.closePath();
    ctx.fill();

    // Teammates (TDM only)
    if ((this.lastMode === 'tdm' || this.lastMode === 'bomb') && (this.lastLocalTeam === 'ct' || this.lastLocalTeam === 't')) {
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

    // Enemy recent-fire pings (red pulsing dot)
    for (let i = this.radarPings.length - 1; i >= 0; i--) {
      const ping = this.radarPings[i];
      const age = now - ping.createdAt;
      if (age >= ping.durationMs) {
        this.radarPings.splice(i, 1);
        continue;
      }
      const alpha = Math.max(0, 1 - age / ping.durationMs);
      const pt = projectPoint(ping.x, ping.z);

      // Expanding pulse ring
      const ringRadius = 4 + ((age % 700) / 700) * 8;
      ctx.strokeStyle = `rgba(239, 71, 111, ${(alpha * 0.7).toFixed(2)})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(pt.rx, pt.ry, ringRadius, 0, Math.PI * 2);
      ctx.stroke();

      // Solid core dot
      ctx.fillStyle = `rgba(239, 71, 111, ${alpha.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(pt.rx, pt.ry, 3.8, 0, Math.PI * 2);
      ctx.fill();
    }

    // Local player directional chevron at center (pointing UP)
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

    // Rotating North "N" compass indicator on rim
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
      // Horizontal axis ticks
      ticks.push(`<line x1="${pos}" y1="${-half}" x2="${pos}" y2="${half}" stroke="#06080b" stroke-width="2"/>`);
      // Vertical axis ticks
      ticks.push(`<line x1="${-half}" y1="${pos}" x2="${half}" y2="${pos}" stroke="#06080b" stroke-width="2"/>`);
    }
    return `
      <svg style="width:84vmin;height:84vmin;display:block;overflow:visible;" viewBox="-500 -500 1000 1000" fill="none">
        <circle cx="0" cy="0" r="488" stroke="#0b1016" stroke-width="18"/>
        <circle cx="0" cy="0" r="478" stroke="rgba(148,163,184,0.22)" stroke-width="1.5"/>
        <!-- Outer heavy sniper posts -->
        <line x1="-485" y1="0" x2="-270" y2="0" stroke="#05070a" stroke-width="5.5"/>
        <line x1="270" y1="0" x2="485" y2="0" stroke="#05070a" stroke-width="5.5"/>
        <line x1="0" y1="270" x2="0" y2="485" stroke="#05070a" stroke-width="5.5"/>
        <!-- Ultra-crisp hairlines -->
        <line x1="-485" y1="0" x2="485" y2="0" stroke="#05070a" stroke-width="1.5"/>
        <line x1="0" y1="-485" x2="0" y2="485" stroke="#05070a" stroke-width="1.5"/>
        ${ticks.join('')}
        <!-- Subtle center red precision dot -->
        <circle cx="0" cy="0" r="2.2" fill="#ef476f"/>
      </svg>
    `;
  }
}
