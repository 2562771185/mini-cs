/**
 * Customizable Mobile Touch Controls Layout Store & Visual Drag Editor.
 * Persists per-button { dx, dy, scale, opacity } offsets in localStorage and provides
 * a compact full-viewport drag editor designed for 844x390 landscape phones.
 */

export type TouchButtonId =
  | 'joystick'
  | 'fireRight'
  | 'fireLeft'
  | 'scope'
  | 'reload'
  | 'jump'
  | 'crouch'
  | 'use'
  | 'radio';

export interface TouchButtonLayoutItem {
  /** Horizontal offset in CSS pixels from default layout position. */
  dx: number;
  /** Vertical offset in CSS pixels from default layout position. */
  dy: number;
  /** Scale factor in [0.75, 1.35]. */
  scale: number;
  /** Opacity in [0.35, 1.0]. */
  opacity: number;
}

export type TouchLayoutConfig = Record<TouchButtonId, TouchButtonLayoutItem>;

export const TOUCH_BUTTON_IDS: readonly TouchButtonId[] = [
  'joystick',
  'fireRight',
  'fireLeft',
  'scope',
  'reload',
  'jump',
  'crouch',
  'use',
  'radio',
];

export const TOUCH_SCALE_MIN = 0.75;
export const TOUCH_SCALE_MAX = 1.35;
export const TOUCH_OPACITY_MIN = 0.35;
export const TOUCH_OPACITY_MAX = 1.0;
const TOUCH_OFFSET_MAX = 420;

interface TouchButtonPreviewMeta {
  label: string;
  shortLabel: string;
  width: number;
  height: number;
  shape: 'circle' | 'pill';
  anchor: {
    left?: string;
    right?: string;
    top?: string;
    bottom?: string;
  };
  accentBg: string;
  accentBorder: string;
}

const TOUCH_BUTTON_META: Record<TouchButtonId, TouchButtonPreviewMeta> = {
  joystick: {
    label: '虚拟摇杆',
    shortLabel: '摇杆',
    width: 110,
    height: 110,
    shape: 'circle',
    anchor: { left: '26px', bottom: '18px' },
    accentBg: 'rgba(16, 24, 34, 0.56)',
    accentBorder: 'rgba(78, 168, 222, 0.65)',
  },
  fireRight: {
    label: '主开火键',
    shortLabel: '射击',
    width: 70,
    height: 70,
    shape: 'circle',
    anchor: { right: '78px', bottom: '58px' },
    accentBg: 'rgba(239, 71, 111, 0.36)',
    accentBorder: 'rgba(239, 71, 111, 0.85)',
  },
  fireLeft: {
    label: '左副开火',
    shortLabel: '副射',
    width: 48,
    height: 48,
    shape: 'circle',
    anchor: { left: '14px', top: '112px' },
    accentBg: 'rgba(239, 71, 111, 0.26)',
    accentBorder: 'rgba(239, 71, 111, 0.7)',
  },
  scope: {
    label: '开镜键',
    shortLabel: '开镜',
    width: 50,
    height: 50,
    shape: 'circle',
    anchor: { right: '92px', bottom: '140px' },
    accentBg: 'rgba(78, 168, 222, 0.26)',
    accentBorder: 'rgba(78, 168, 222, 0.75)',
  },
  reload: {
    label: '换弹键',
    shortLabel: '换弹',
    width: 48,
    height: 48,
    shape: 'circle',
    anchor: { right: '158px', bottom: '58px' },
    accentBg: 'rgba(14, 20, 29, 0.65)',
    accentBorder: 'rgba(203, 213, 225, 0.48)',
  },
  jump: {
    label: '跳跃键',
    shortLabel: '跳跃',
    width: 48,
    height: 48,
    shape: 'circle',
    anchor: { right: '16px', bottom: '124px' },
    accentBg: 'rgba(14, 20, 29, 0.65)',
    accentBorder: 'rgba(203, 213, 225, 0.48)',
  },
  crouch: {
    label: '蹲下键',
    shortLabel: '蹲下',
    width: 48,
    height: 48,
    shape: 'circle',
    anchor: { right: '16px', bottom: '64px' },
    accentBg: 'rgba(46, 196, 182, 0.24)',
    accentBorder: 'rgba(46, 196, 182, 0.65)',
  },
  use: {
    label: '装/拆包 (E)',
    shortLabel: 'E 拆装',
    width: 56,
    height: 42,
    shape: 'pill',
    anchor: { right: '154px', bottom: '124px' },
    accentBg: 'rgba(244, 162, 97, 0.26)',
    accentBorder: 'rgba(244, 162, 97, 0.78)',
  },
  radio: {
    label: '无线电 (Z)',
    shortLabel: '无线电',
    width: 56,
    height: 36,
    shape: 'pill',
    anchor: { left: '72px', top: '116px' },
    accentBg: 'rgba(78, 168, 222, 0.22)',
    accentBorder: 'rgba(78, 168, 222, 0.62)',
  },
};

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function createDefaultTouchLayout(): TouchLayoutConfig {
  return {
    joystick: { dx: 0, dy: 0, scale: 1, opacity: 1 },
    fireRight: { dx: 0, dy: 0, scale: 1, opacity: 1 },
    fireLeft: { dx: 0, dy: 0, scale: 1, opacity: 1 },
    scope: { dx: 0, dy: 0, scale: 1, opacity: 1 },
    reload: { dx: 0, dy: 0, scale: 1, opacity: 1 },
    jump: { dx: 0, dy: 0, scale: 1, opacity: 1 },
    crouch: { dx: 0, dy: 0, scale: 1, opacity: 1 },
    use: { dx: 0, dy: 0, scale: 1, opacity: 1 },
    radio: { dx: 0, dy: 0, scale: 1, opacity: 1 },
  };
}

function sanitizeItem(raw: unknown): TouchButtonLayoutItem {
  if (!raw || typeof raw !== 'object') {
    return { dx: 0, dy: 0, scale: 1, opacity: 1 };
  }
  const obj = raw as Partial<TouchButtonLayoutItem>;
  const dx = Number.isFinite(obj.dx)
    ? Math.round(clamp(Number(obj.dx), -TOUCH_OFFSET_MAX, TOUCH_OFFSET_MAX))
    : 0;
  const dy = Number.isFinite(obj.dy)
    ? Math.round(clamp(Number(obj.dy), -TOUCH_OFFSET_MAX, TOUCH_OFFSET_MAX))
    : 0;
  const scale = Number.isFinite(obj.scale)
    ? Number(clamp(Number(obj.scale), TOUCH_SCALE_MIN, TOUCH_SCALE_MAX).toFixed(2))
    : 1;
  const opacity = Number.isFinite(obj.opacity)
    ? Number(clamp(Number(obj.opacity), TOUCH_OPACITY_MIN, TOUCH_OPACITY_MAX).toFixed(2))
    : 1;
  return { dx, dy, scale, opacity };
}

function sanitizeConfig(raw: unknown): TouchLayoutConfig {
  const result = createDefaultTouchLayout();
  if (!raw || typeof raw !== 'object') return result;
  const obj = raw as Partial<Record<TouchButtonId, unknown>>;
  for (const id of TOUCH_BUTTON_IDS) {
    result[id] = sanitizeItem(obj[id]);
  }
  return result;
}

function cloneConfig(config: TouchLayoutConfig): TouchLayoutConfig {
  return sanitizeConfig(config);
}

const DEFAULT_STORAGE_KEY = 'minics_touch_layout_v1';

export class TouchLayoutStore {
  private readonly storageKey: string;

  constructor(storageKey = DEFAULT_STORAGE_KEY) {
    this.storageKey = storageKey;
  }

  public load(): TouchLayoutConfig {
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (!raw) return createDefaultTouchLayout();
      return sanitizeConfig(JSON.parse(raw));
    } catch {
      return createDefaultTouchLayout();
    }
  }

  public save(config: TouchLayoutConfig): TouchLayoutConfig {
    const clean = sanitizeConfig(config);
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(clean));
    } catch {
      // Ignore storage quota/privacy mode errors
    }
    return clean;
  }

  public reset(): TouchLayoutConfig {
    try {
      localStorage.removeItem(this.storageKey);
    } catch {
      // Ignore storage errors
    }
    return createDefaultTouchLayout();
  }

  public applyToElements(
    map: Partial<Record<TouchButtonId, HTMLElement | null>>,
    config?: TouchLayoutConfig,
  ): void {
    const active = config ? sanitizeConfig(config) : this.load();
    for (const id of TOUCH_BUTTON_IDS) {
      const el = map[id];
      if (!el) continue;
      const item = active[id];
      const isDefault =
        item.dx === 0 && item.dy === 0 && item.scale === 1 && item.opacity === 1;

      el.style.setProperty('--touch-dx', `${item.dx}px`);
      el.style.setProperty('--touch-dy', `${item.dy}px`);
      el.style.setProperty('--touch-scale', String(item.scale));
      el.style.setProperty('--touch-opacity', String(item.opacity));

      if (isDefault) {
        el.style.translate = '';
        el.style.scale = '';
        el.style.opacity = '';
      } else {
        el.style.translate = `${item.dx}px ${item.dy}px`;
        el.style.scale = String(item.scale);
        el.style.opacity = String(item.opacity);
      }
    }
  }
}

export interface TouchLayoutEditorCallbacks {
  onSave?: (config: TouchLayoutConfig) => void;
  onCancel?: () => void;
}

export class TouchLayoutEditorModal {
  private readonly store: TouchLayoutStore;
  private readonly callbacks: TouchLayoutEditorCallbacks;

  private readonly overlay: HTMLDivElement;
  private readonly stageEl: HTMLDivElement;
  private readonly selectedNameEl: HTMLSpanElement;
  private readonly scaleSlider: HTMLInputElement;
  private readonly scaleValEl: HTMLSpanElement;
  private readonly opacitySlider: HTMLInputElement;
  private readonly opacityValEl: HTMLSpanElement;

  private readonly mockButtons: Map<TouchButtonId, HTMLDivElement> = new Map();
  private draft: TouchLayoutConfig = createDefaultTouchLayout();
  private selectedId: TouchButtonId = 'fireRight';
  private openState = false;

  // Active drag state
  private dragId: TouchButtonId | null = null;
  private dragTouchId: number | null = null;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragOriginDx = 0;
  private dragOriginDy = 0;

  private readonly onMouseMove = (e: MouseEvent): void => {
    if (!this.dragId || this.dragTouchId !== null) return;
    this.updateDrag(e.clientX, e.clientY);
  };

  private readonly onMouseUp = (): void => {
    if (!this.dragId || this.dragTouchId !== null) return;
    this.dragId = null;
  };

  constructor(
    parent: HTMLElement,
    callbacks: TouchLayoutEditorCallbacks = {},
    store?: TouchLayoutStore,
  ) {
    this.callbacks = callbacks;
    this.store = store ?? new TouchLayoutStore();

    this.overlay = document.createElement('div');
    this.overlay.className = 'touch-editor-overlay hidden';
    this.overlay.dataset.testid = 'touch-layout-editor';
    Object.assign(this.overlay.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '45',
      background: 'rgba(8, 12, 18, 0.72)',
      backdropFilter: 'blur(4px)',
      pointerEvents: 'auto',
      touchAction: 'none',
      userSelect: 'none',
      webkitUserSelect: 'none',
    });

    // Subtle top instruction banner
    const topHint = document.createElement('div');
    topHint.className = 'touch-editor-hint';
    topHint.textContent = '直接拖动按键调整位置 · 点选按键可在底部调节大小与透明度';
    Object.assign(topHint.style, {
      position: 'absolute',
      top: 'calc(8px + env(safe-area-inset-top, 0px))',
      left: '50%',
      transform: 'translateX(-50%)',
      padding: '5px 12px',
      borderRadius: '999px',
      background: 'rgba(13, 19, 28, 0.88)',
      border: '1px solid rgba(78, 168, 222, 0.4)',
      color: '#dce8f5',
      fontSize: '11px',
      fontWeight: '600',
      whiteSpace: 'nowrap',
      pointerEvents: 'none',
      zIndex: '2',
    });

    // Draggable stage mirroring the real viewport
    this.stageEl = document.createElement('div');
    this.stageEl.className = 'touch-editor-stage';
    Object.assign(this.stageEl.style, {
      position: 'absolute',
      inset: '0',
      overflow: 'hidden',
      touchAction: 'none',
    });

    for (const id of TOUCH_BUTTON_IDS) {
      const btn = this.createMockButton(id);
      this.mockButtons.set(id, btn);
      this.stageEl.appendChild(btn);
    }

    // Compact bottom toolbar (fits cleanly in 844x390 landscape)
    const toolbar = document.createElement('div');
    toolbar.className = 'touch-editor-toolbar';
    toolbar.dataset.testid = 'touch-editor-toolbar';
    Object.assign(toolbar.style, {
      position: 'absolute',
      left: '50%',
      bottom: 'calc(6px + env(safe-area-inset-bottom, 0px))',
      transform: 'translateX(-50%)',
      maxWidth: 'calc(100vw - 16px)',
      display: 'flex',
      alignItems: 'center',
      flexWrap: 'wrap',
      justifyContent: 'center',
      gap: '8px 10px',
      padding: '6px 12px',
      borderRadius: '8px',
      background: 'rgba(13, 19, 28, 0.94)',
      border: '1px solid rgba(148, 163, 184, 0.34)',
      boxShadow: '0 10px 28px rgba(0, 0, 0, 0.6)',
      zIndex: '3',
    });

    this.selectedNameEl = document.createElement('span');
    this.selectedNameEl.dataset.testid = 'touch-editor-selected';
    Object.assign(this.selectedNameEl.style, {
      padding: '2px 8px',
      borderRadius: '4px',
      background: 'rgba(78, 168, 222, 0.2)',
      border: '1px solid rgba(78, 168, 222, 0.55)',
      color: '#eaf6ff',
      fontSize: '11px',
      fontWeight: '700',
      whiteSpace: 'nowrap',
    });

    // Scale slider
    const scaleWrap = document.createElement('label');
    Object.assign(scaleWrap.style, {
      display: 'inline-flex',
      alignItems: 'center',
      gap: '5px',
      fontSize: '11px',
      color: '#b4c4d6',
      whiteSpace: 'nowrap',
    });
    const scaleLbl = document.createElement('span');
    scaleLbl.textContent = '大小';
    this.scaleSlider = document.createElement('input');
    this.scaleSlider.type = 'range';
    this.scaleSlider.min = String(TOUCH_SCALE_MIN);
    this.scaleSlider.max = String(TOUCH_SCALE_MAX);
    this.scaleSlider.step = '0.05';
    this.scaleSlider.dataset.testid = 'touch-editor-scale';
    this.scaleSlider.style.width = '76px';
    this.scaleSlider.style.accentColor = '#4ea8de';
    this.scaleValEl = document.createElement('span');
    this.scaleValEl.className = 'tabular';
    this.scaleValEl.style.minWidth = '34px';
    this.scaleValEl.style.fontFamily = 'monospace';
    scaleWrap.append(scaleLbl, this.scaleSlider, this.scaleValEl);

    this.scaleSlider.addEventListener('input', () => {
      const val = clamp(Number(this.scaleSlider.value) || 1, TOUCH_SCALE_MIN, TOUCH_SCALE_MAX);
      this.draft[this.selectedId] = {
        ...this.draft[this.selectedId],
        scale: Number(val.toFixed(2)),
      };
      this.syncMockButton(this.selectedId);
      this.syncToolbar();
    });

    // Opacity slider
    const opacityWrap = document.createElement('label');
    Object.assign(opacityWrap.style, {
      display: 'inline-flex',
      alignItems: 'center',
      gap: '5px',
      fontSize: '11px',
      color: '#b4c4d6',
      whiteSpace: 'nowrap',
    });
    const opLbl = document.createElement('span');
    opLbl.textContent = '透明';
    this.opacitySlider = document.createElement('input');
    this.opacitySlider.type = 'range';
    this.opacitySlider.min = String(TOUCH_OPACITY_MIN);
    this.opacitySlider.max = String(TOUCH_OPACITY_MAX);
    this.opacitySlider.step = '0.05';
    this.opacitySlider.dataset.testid = 'touch-editor-opacity';
    this.opacitySlider.style.width = '76px';
    this.opacitySlider.style.accentColor = '#4ea8de';
    this.opacityValEl = document.createElement('span');
    this.opacityValEl.className = 'tabular';
    this.opacityValEl.style.minWidth = '34px';
    this.opacityValEl.style.fontFamily = 'monospace';
    opacityWrap.append(opLbl, this.opacitySlider, this.opacityValEl);

    this.opacitySlider.addEventListener('input', () => {
      const val = clamp(
        Number(this.opacitySlider.value) || 1,
        TOUCH_OPACITY_MIN,
        TOUCH_OPACITY_MAX,
      );
      this.draft[this.selectedId] = {
        ...this.draft[this.selectedId],
        opacity: Number(val.toFixed(2)),
      };
      this.syncMockButton(this.selectedId);
      this.syncToolbar();
    });

    // Action buttons
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'mc-btn mc-btn-sm';
    resetBtn.dataset.testid = 'touch-editor-reset';
    resetBtn.textContent = '恢复默认';
    resetBtn.addEventListener('click', () => {
      this.draft = createDefaultTouchLayout();
      this.syncAllMockButtons();
      this.syncToolbar();
    });

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'mc-btn mc-btn-sm';
    cancelBtn.dataset.testid = 'touch-editor-cancel';
    cancelBtn.textContent = '取消';
    cancelBtn.addEventListener('click', () => {
      this.close();
      this.callbacks.onCancel?.();
    });

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'mc-btn mc-btn-sm mc-btn-primary';
    saveBtn.dataset.testid = 'touch-editor-save';
    saveBtn.textContent = '保存';
    saveBtn.addEventListener('click', () => {
      const saved = this.store.save(this.draft);
      this.close();
      this.callbacks.onSave?.(saved);
    });

    toolbar.append(
      this.selectedNameEl,
      scaleWrap,
      opacityWrap,
      resetBtn,
      cancelBtn,
      saveBtn,
    );

    this.overlay.append(this.stageEl, topHint, toolbar);
    parent.appendChild(this.overlay);

    window.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('mouseup', this.onMouseUp);
  }

  public open(initialConfig?: TouchLayoutConfig): void {
    this.draft = initialConfig ? cloneConfig(initialConfig) : this.store.load();
    this.openState = true;
    this.overlay.classList.remove('hidden');
    this.selectButton(this.selectedId);
    this.syncAllMockButtons();
  }

  public close(): void {
    this.openState = false;
    this.dragId = null;
    this.dragTouchId = null;
    this.overlay.classList.add('hidden');
  }

  public isOpen(): boolean {
    return this.openState;
  }

  public getStore(): TouchLayoutStore {
    return this.store;
  }

  public dispose(): void {
    window.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('mouseup', this.onMouseUp);
    this.overlay.remove();
  }

  private createMockButton(id: TouchButtonId): HTMLDivElement {
    const meta = TOUCH_BUTTON_META[id];
    const el = document.createElement('div');
    el.className = 'touch-editor-mock';
    el.dataset.testid = `touch-editor-btn-${id}`;
    el.dataset.buttonId = id;
    el.textContent = meta.shortLabel;

    Object.assign(el.style, {
      position: 'absolute',
      width: `${meta.width}px`,
      height: `${meta.height}px`,
      borderRadius: meta.shape === 'circle' ? '50%' : '10px',
      background: meta.accentBg,
      border: `2px solid ${meta.accentBorder}`,
      color: '#f0f6fc',
      fontSize: '11px',
      fontWeight: '700',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      cursor: 'grab',
      touchAction: 'none',
      userSelect: 'none',
      webkitUserSelect: 'none',
      boxSizing: 'border-box',
    });

    if (meta.anchor.left) el.style.left = `calc(${meta.anchor.left} + env(safe-area-inset-left, 0px))`;
    if (meta.anchor.right) el.style.right = `calc(${meta.anchor.right} + env(safe-area-inset-right, 0px))`;
    if (meta.anchor.top) el.style.top = `calc(${meta.anchor.top} + env(safe-area-inset-top, 0px))`;
    if (meta.anchor.bottom) el.style.bottom = `calc(${meta.anchor.bottom} + env(safe-area-inset-bottom, 0px))`;

    // Touch drag
    el.addEventListener(
      'touchstart',
      (e) => {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        const touch = e.changedTouches[0];
        if (!touch) return;
        this.selectButton(id);
        this.dragId = id;
        this.dragTouchId = touch.identifier;
        this.dragStartX = touch.clientX;
        this.dragStartY = touch.clientY;
        this.dragOriginDx = this.draft[id].dx;
        this.dragOriginDy = this.draft[id].dy;
      },
      { passive: false },
    );

    el.addEventListener(
      'touchmove',
      (e) => {
        if (e.cancelable) e.preventDefault();
        if (this.dragId !== id || this.dragTouchId === null) return;
        for (let i = 0; i < e.touches.length; i++) {
          const t = e.touches[i];
          if (t && t.identifier === this.dragTouchId) {
            this.updateDrag(t.clientX, t.clientY);
            break;
          }
        }
      },
      { passive: false },
    );

    const endTouch = (e: TouchEvent): void => {
      if (e.cancelable) e.preventDefault();
      if (this.dragTouchId === null) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i]?.identifier === this.dragTouchId) {
          this.dragId = null;
          this.dragTouchId = null;
          break;
        }
      }
    };
    el.addEventListener('touchend', endTouch, { passive: false });
    el.addEventListener('touchcancel', endTouch, { passive: false });

    // Mouse drag (desktop preview & testing)
    el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.selectButton(id);
      this.dragId = id;
      this.dragTouchId = null;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.dragOriginDx = this.draft[id].dx;
      this.dragOriginDy = this.draft[id].dy;
    });

    return el;
  }

  private updateDrag(clientX: number, clientY: number): void {
    if (!this.dragId) return;
    const rawDx = this.dragOriginDx + (clientX - this.dragStartX);
    const rawDy = this.dragOriginDy + (clientY - this.dragStartY);
    const maxX = Math.min(TOUCH_OFFSET_MAX, Math.max(120, Math.round(window.innerWidth * 0.45)));
    const maxY = Math.min(TOUCH_OFFSET_MAX, Math.max(100, Math.round(window.innerHeight * 0.45)));

    this.draft[this.dragId] = {
      ...this.draft[this.dragId],
      dx: Math.round(clamp(rawDx, -maxX, maxX)),
      dy: Math.round(clamp(rawDy, -maxY, maxY)),
    };
    this.syncMockButton(this.dragId);
  }

  private selectButton(id: TouchButtonId): void {
    this.selectedId = id;
    for (const [btnId, el] of this.mockButtons.entries()) {
      const selected = btnId === id;
      el.style.outline = selected ? '2px solid #42ff95' : 'none';
      el.style.outlineOffset = selected ? '3px' : '0px';
      el.style.boxShadow = selected
        ? '0 0 18px rgba(66, 255, 149, 0.55)'
        : '0 4px 12px rgba(0, 0, 0, 0.45)';
      el.style.zIndex = selected ? '2' : '1';
    }
    this.syncToolbar();
  }

  private syncMockButton(id: TouchButtonId): void {
    const el = this.mockButtons.get(id);
    if (!el) return;
    const item = this.draft[id];
    el.style.translate = `${item.dx}px ${item.dy}px`;
    el.style.scale = String(item.scale);
    el.style.opacity = String(item.opacity);
  }

  private syncAllMockButtons(): void {
    for (const id of TOUCH_BUTTON_IDS) {
      this.syncMockButton(id);
    }
  }

  private syncToolbar(): void {
    const item = this.draft[this.selectedId];
    this.selectedNameEl.textContent = TOUCH_BUTTON_META[this.selectedId].label;
    this.scaleSlider.value = String(item.scale);
    this.scaleValEl.textContent = `${Math.round(item.scale * 100)}%`;
    this.opacitySlider.value = String(item.opacity);
    this.opacityValEl.textContent = `${Math.round(item.opacity * 100)}%`;
  }
}
