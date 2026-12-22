import { BUY_CATEGORY_ORDER, BUY_ITEMS } from '../../shared/config';
import type { BuyItemDef, BuyItemId } from '../../shared/config';
import type { BombMatchInfo, PlayerSnapshot, Team } from '../../shared/protocol';

export interface BuyMenuCallbacks {
  onBuy?: (item: BuyItemId) => void;
  onClose?: () => void;
}

/** Bomb-mode buy menu (B key during warmup / buy phase). */
export class BuyMenuView {
  private readonly callbacks: BuyMenuCallbacks;
  private readonly layer: HTMLDivElement;
  private readonly moneyEl: HTMLSpanElement;
  private readonly phaseEl: HTMLSpanElement;
  private readonly gridEl: HTMLDivElement;
  private readonly hintEl: HTMLDivElement;

  private money = 0;
  private team: Team = 'ct';
  private bomb: BombMatchInfo | null = null;
  private localPlayer: PlayerSnapshot | null = null;

  constructor(parent: HTMLElement, callbacks: BuyMenuCallbacks) {
    this.callbacks = callbacks;

    this.layer = document.createElement('div');
    this.layer.className = 'buy-menu-layer hidden';
    this.layer.dataset.testid = 'buy-menu';

    const card = document.createElement('div');
    card.className = 'buy-card';

    const header = document.createElement('div');
    header.className = 'buy-header';
    const title = document.createElement('h2');
    title.className = 'buy-title';
    title.textContent = '购买菜单 · 武器 / 道具 / 刀皮';
    const meta = document.createElement('div');
    meta.className = 'buy-meta';
    this.moneyEl = document.createElement('span');
    this.moneyEl.className = 'buy-money tabular';
    this.phaseEl = document.createElement('span');
    this.phaseEl.className = 'buy-phase';
    meta.append(this.moneyEl, this.phaseEl);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'mc-btn mc-btn-sm';
    closeBtn.dataset.testid = 'buy-close-btn';
    closeBtn.textContent = '关闭 (B)';
    closeBtn.addEventListener('click', () => this.callbacks.onClose?.());

    header.append(title, meta, closeBtn);

    this.gridEl = document.createElement('div');
    this.gridEl.className = 'buy-grid';

    this.hintEl = document.createElement('div');
    this.hintEl.className = 'buy-hint';
    this.hintEl.textContent =
      '仅在热身 / 购买阶段可购买；按 B 或 Esc 关闭。阵亡后装备丢失，存活可保留；数字键 1-8 切换武器/刀/投掷物。';

    card.append(header, this.gridEl, this.hintEl);
    this.layer.appendChild(card);
    this.layer.addEventListener('click', (e) => {
      if (e.target === this.layer) this.callbacks.onClose?.();
    });
    parent.appendChild(this.layer);
  }

  public isOpen(): boolean {
    return !this.layer.classList.contains('hidden');
  }

  public show(): void {
    this.layer.classList.remove('hidden');
    this.render();
  }

  public hide(): void {
    this.layer.classList.add('hidden');
  }

  public update(
    money: number,
    team: Team,
    bomb: BombMatchInfo | null,
    localPlayer: PlayerSnapshot | null,
  ): void {
    this.money = money;
    this.team = team;
    this.bomb = bomb;
    this.localPlayer = localPlayer;
    if (this.isOpen()) this.render();
  }

  public dispose(): void {
    this.layer.remove();
  }

  private isBuyOpen(): boolean {
    return Boolean(this.bomb && (this.bomb.roundPhase === 'warmup' || this.bomb.roundPhase === 'buy'));
  }

  private isOwned(def: BuyItemDef): boolean {
    const lp = this.localPlayer;
    if (!lp) return false;
    switch (def.kind) {
      case 'primary':
        return Boolean(lp.hasPrimary && lp.primaryWeaponId === def.weaponId);
      case 'secondary':
        return lp.secondaryWeaponId === def.weaponId;
      case 'armor':
        return (lp.armor ?? 0) >= 100;
      case 'defuse':
        return Boolean(lp.hasDefuseKit);
      case 'grenade':
        return this.hasGrenade(def.grenadeType);
      case 'knifeSkin':
        return Boolean(def.knifeSkin && lp.knifeSkin === def.knifeSkin);
      default:
        return false;
    }
  }

  private hasGrenade(kind: string | undefined): boolean {
    const lp = this.localPlayer;
    if (!lp) return false;
    switch (kind) {
      case 'he':
        return lp.hasHe;
      case 'flash':
        return lp.hasFlash;
      case 'smoke':
        return Boolean(lp.hasSmoke);
      case 'molotov':
        return Boolean(lp.hasMolotov);
      case 'incendiary':
        return Boolean(lp.hasIncendiary);
      case 'decoy':
        return Boolean(lp.hasDecoy);
      default:
        return false;
    }
  }

  private render(): void {
    const open = this.isBuyOpen();
    this.moneyEl.textContent = `$${this.money}`;
    this.phaseEl.textContent = open
      ? `购买剩余 ${Math.ceil(this.bomb?.phaseRemainingSec ?? 0)}s`
      : '购买阶段已结束';

    this.gridEl.innerHTML = '';

    const items = Object.values(BUY_ITEMS).filter(
      (def) => !def.teamOnly || def.teamOnly === this.team,
    );
    const categories = BUY_CATEGORY_ORDER.filter((cat) => items.some((d) => d.category === cat));

    for (const category of categories) {
      const section = document.createElement('section');
      section.className = 'buy-section';
      section.dataset.category = category;

      const head = document.createElement('div');
      head.className = 'buy-section-title';
      head.textContent = category;
      section.appendChild(head);

      const grid = document.createElement('div');
      grid.className = 'buy-section-grid';

      for (const def of items) {
        if (def.category !== category) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `buy-item buy-kind-${def.kind}`;
        btn.dataset.testid = `buy-${def.id}`;
        btn.title = `${def.label} · $${def.price}`;

        const owned = this.isOwned(def);
        const affordable = this.money >= def.price;
        const disabled = !open || !affordable || owned;
        btn.disabled = disabled;
        if (owned) btn.classList.add('owned');
        if (!affordable) btn.classList.add('unaffordable');
        if (def.kind === 'knifeSkin') btn.classList.add('knife-skin');

        const nameEl = document.createElement('span');
        nameEl.className = 'buy-item-name';
        nameEl.textContent = def.label;
        const priceEl = document.createElement('span');
        priceEl.className = 'buy-item-price tabular';
        priceEl.textContent = owned
          ? def.kind === 'knifeSkin'
            ? '使用中'
            : '已拥有'
          : `$${def.price}`;
        btn.append(nameEl, priceEl);

        btn.addEventListener('click', () => {
          if (btn.disabled) return;
          this.callbacks.onBuy?.(def.id);
        });
        grid.appendChild(btn);
      }

      section.appendChild(grid);
      this.gridEl.appendChild(section);
    }
  }
}
