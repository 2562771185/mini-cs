import { getEffectiveWeapon, resetWeaponDebugOverrides, setWeaponDebugOverride } from '../../shared/config';
import type { WeaponDebugOverride } from '../../shared/config';
import type { WeaponId } from '../../shared/weapons';

export interface DebugPanelCallbacks {
  onApply?: (weaponId: WeaponId, patch: WeaponDebugOverride) => void;
  onClose?: () => void;
}

interface DebugRow {
  weaponId: WeaponId;
  label: string;
  damage: HTMLInputElement;
  rpm: HTMLInputElement;
  headMult: HTMLInputElement;
  reload: HTMLInputElement;
}

const DEBUG_WEAPONS: Array<{ id: WeaponId; label: string }> = [
  { id: 'ak47', label: 'AK-47' },
  { id: 'm4a1', label: 'M4A1' },
  { id: 'awp', label: 'AWP' },
];

/** In-game debug panel (F3): live tune weapon damage / fire rate. */
export class DebugPanelView {
  private readonly callbacks: DebugPanelCallbacks;
  private readonly layer: HTMLDivElement;
  private readonly rows: DebugRow[] = [];
  private mode: 'bomb' | 'tdm' | 'ffa' = 'bomb';

  constructor(parent: HTMLElement, callbacks: DebugPanelCallbacks) {
    this.callbacks = callbacks;
    this.layer = document.createElement('div');
    this.layer.className = 'debug-panel-layer hidden';
    this.layer.dataset.testid = 'debug-panel';

    const card = document.createElement('div');
    card.className = 'debug-card';

    const head = document.createElement('div');
    head.className = 'debug-head';
    const title = document.createElement('h3');
    title.className = 'debug-title';
    title.textContent = 'Debug 面板 · 武器数值实时调整 (F3)';
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'mc-btn mc-btn-sm';
    resetBtn.textContent = '恢复默认';
    resetBtn.addEventListener('click', () => {
      resetWeaponDebugOverrides();
      this.syncFromConfig();
      for (const row of this.rows) {
        const def = getEffectiveWeapon(row.weaponId, this.mode);
        this.callbacks.onApply?.(row.weaponId, {
          damage: def.damage,
          fireRateRpm: def.fireRateRpm,
          headshotMultiplier: def.headshotMultiplier,
          reloadTimeSec: def.reloadTimeSec,
        });
      }
    });
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'mc-btn mc-btn-sm';
    closeBtn.textContent = '关闭';
    closeBtn.addEventListener('click', () => this.callbacks.onClose?.());
    head.append(title, resetBtn, closeBtn);

    const table = document.createElement('div');
    table.className = 'debug-table';
    const header = document.createElement('div');
    header.className = 'debug-row debug-row-head';
    for (const label of ['武器', '伤害', '射速 RPM', '爆头倍率', '换弹(s)']) {
      const cell = document.createElement('span');
      cell.textContent = label;
      header.appendChild(cell);
    }
    table.appendChild(header);

    for (const def of DEBUG_WEAPONS) {
      const rowEl = document.createElement('div');
      rowEl.className = 'debug-row';
      const nameEl = document.createElement('span');
      nameEl.textContent = def.label;

      const makeInput = (step: string, min: string, max: string, onCommit: (v: number) => void): HTMLInputElement => {
        const input = document.createElement('input');
        input.type = 'number';
        input.className = 'mc-input debug-input';
        input.step = step;
        input.min = min;
        input.max = max;
        input.addEventListener('change', () => {
          const v = Number(input.value);
          if (Number.isFinite(v)) onCommit(v);
        });
        return input;
      };

      const apply = (patch: WeaponDebugOverride): void => {
        setWeaponDebugOverride(def.id, patch);
        this.callbacks.onApply?.(def.id, patch);
      };

      const damage = makeInput('1', '1', '1000', (v) => apply({ damage: v }));
      const rpm = makeInput('1', '10', '3000', (v) => apply({ fireRateRpm: v }));
      const headMult = makeInput('0.1', '1', '10', (v) => apply({ headshotMultiplier: v }));
      const reload = makeInput('0.1', '0.1', '10', (v) => apply({ reloadTimeSec: v }));

      rowEl.append(nameEl, damage, rpm, headMult, reload);
      table.appendChild(rowEl);
      this.rows.push({ weaponId: def.id, label: def.label, damage, rpm, headMult, reload });
    }

    const hint = document.createElement('div');
    hint.className = 'debug-hint';
    hint.textContent = '修改即时生效（服务端权威数值 + 本地预测同步）。打开面板时鼠标已解锁。';

    card.append(head, table, hint);
    this.layer.appendChild(card);
    parent.appendChild(this.layer);
  }

  public isOpen(): boolean {
    return !this.layer.classList.contains('hidden');
  }

  public setMode(mode: 'bomb' | 'tdm' | 'ffa'): void {
    this.mode = mode;
    if (this.isOpen()) this.syncFromConfig();
  }

  public show(): void {
    this.layer.classList.remove('hidden');
    this.syncFromConfig();
  }

  public hide(): void {
    this.layer.classList.add('hidden');
  }

  public dispose(): void {
    this.layer.remove();
  }

  private syncFromConfig(): void {
    for (const row of this.rows) {
      const def = getEffectiveWeapon(row.weaponId, this.mode);
      row.damage.value = String(def.damage);
      row.rpm.value = String(def.fireRateRpm);
      row.headMult.value = String(def.headshotMultiplier);
      row.reload.value = String(def.reloadTimeSec);
    }
  }
}
