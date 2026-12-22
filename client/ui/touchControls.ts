import { TouchLayoutStore } from './touchEditor';
import type { TouchButtonId, TouchLayoutConfig } from './touchEditor';

export type BombTouchAction = 'plant' | 'defuse' | null;

export interface TouchControlsCallbacks {
  onMove?: (forward: number, right: number, walk: boolean) => void;
  onLookDelta?: (dx: number, dy: number) => void;
  onFireChange?: (firing: boolean) => void;
  onJumpChange?: (jumping: boolean) => void;
  onCrouchToggle?: () => void;
  onReload?: () => void;
  onScopeToggle?: () => void;
  onUseChange?: (using: boolean) => void;
  onInspect?: () => void;
  onToggleRadio?: () => void;
  onOpenBuyMenu?: () => void;
  onOpenMenu?: () => void;
  onToggleScoreboard?: (visible: boolean) => void;
  onOpenChat?: () => void;
}

const JOYSTICK_MAX_RADIUS = 46;
const JOYSTICK_DEADZONE = 0.12;
const JOYSTICK_WALK_THRESHOLD = 0.45;
const TOUCH_CLICK_GUARD_MS = 500;

function findTouchById(list: TouchList, id: number): Touch | null {
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    if (t && t.identifier === id) return t;
  }
  return null;
}

export class TouchControlsOverlay {
  private readonly callbacks: TouchControlsCallbacks;
  private readonly layoutStore: TouchLayoutStore;

  private readonly layer: HTMLDivElement;
  private readonly combatWrap: HTMLDivElement;
  private readonly joystickZone: HTMLDivElement;
  private readonly joystickBase: HTMLDivElement;
  private readonly joystickKnob: HTMLDivElement;
  private readonly leftFireBtn: HTMLButtonElement;
  private readonly lookZone: HTMLDivElement;
  private readonly rightFireBtn: HTMLButtonElement;
  private readonly scopeBtn: HTMLButtonElement;
  private readonly reloadBtn: HTMLButtonElement;
  private readonly jumpBtn: HTMLButtonElement;
  private readonly crouchBtn: HTMLButtonElement;
  private readonly useBtn: HTMLButtonElement;
  private readonly radioBtn: HTMLButtonElement;
  private readonly topActionsEl: HTMLDivElement;
  private readonly buyBtn: HTMLButtonElement;
  private readonly inspectBtn: HTMLButtonElement;
  private readonly scoreboardBtn: HTMLButtonElement;
  private readonly fullscreenBtn: HTMLButtonElement;
  private readonly portraitHintEl: HTMLDivElement;

  private inGame = false;
  private touchModeEnabled = false;
  private overlayBlocked = false;
  private alive = true;
  private scoreboardActive = false;
  private portraitDismissed = false;
  private bombAction: BombTouchAction = null;

  // Active multi-touch identifiers
  private joystickTouchId: number | null = null;
  private joystickOriginX = 0;
  private joystickOriginY = 0;

  private lookTouchId: number | null = null;
  private lookLastX = 0;
  private lookLastY = 0;

  private rightFireTouchId: number | null = null;
  private rightFireLastX = 0;
  private rightFireLastY = 0;
  private leftFireTouchId: number | null = null;
  private jumpTouchId: number | null = null;
  private useTouchId: number | null = null;

  // Mouse fallback states for ?touch=1 testing on desktop
  private mouseFireHeld = false;
  private mouseJumpHeld = false;
  private mouseUseHeld = false;
  private lastTouchEventMs = 0;

  private currentlyFiring = false;
  private currentlyJumping = false;
  private currentlyUsing = false;
  private moveActive = false;
  private crouchActive = false;

  private readonly onWindowResizeOrOrient = (): void => {
    this.updatePortraitHint();
  };

  private readonly onWindowBlur = (): void => {
    this.resetInputs();
  };

  private readonly onVisibilityChange = (): void => {
    if (document.hidden) {
      this.resetInputs();
    }
  };

  private readonly onFullscreenChange = (): void => {
    this.syncFullscreenLabel();
  };

  constructor(
    parent: HTMLElement,
    callbacks: TouchControlsCallbacks,
    layoutStore?: TouchLayoutStore,
  ) {
    this.callbacks = callbacks;
    this.layoutStore = layoutStore ?? new TouchLayoutStore();

    this.layer = document.createElement('div');
    this.layer.className = 'touch-controls-layer hidden';
    this.layer.dataset.testid = 'touch-controls';

    // Top compact touch quick actions (always reachable in game)
    this.topActionsEl = document.createElement('div');
    this.topActionsEl.className = 'touch-top-actions';
    this.topActionsEl.dataset.testid = 'touch-top-actions';

    this.buyBtn = this.makeQuickBtn('商店', 'touch-buy-btn', () => {
      this.resetInputs();
      this.callbacks.onOpenBuyMenu?.();
    });
    this.buyBtn.classList.add('touch-quick-buy', 'hidden');

    this.inspectBtn = this.makeQuickBtn('检视', 'touch-inspect-btn', () => {
      this.callbacks.onInspect?.();
    });

    const menuBtn = this.makeQuickBtn('菜单', 'touch-menu-btn', () => {
      this.resetInputs();
      this.callbacks.onOpenMenu?.();
    });

    this.scoreboardBtn = this.makeQuickBtn('战绩', 'touch-scoreboard-btn', () => {
      const next = !this.scoreboardActive;
      this.setScoreboardActive(next);
      this.callbacks.onToggleScoreboard?.(next);
    });

    const chatBtn = this.makeQuickBtn('聊天', 'touch-chat-btn', () => {
      this.resetInputs();
      this.callbacks.onOpenChat?.();
    });

    this.fullscreenBtn = this.makeQuickBtn('全屏', 'touch-fullscreen-btn', () => {
      void this.toggleFullscreen();
    });

    this.topActionsEl.append(
      this.buyBtn,
      this.inspectBtn,
      menuBtn,
      this.scoreboardBtn,
      chatBtn,
      this.fullscreenBtn,
    );

    // Combat touch layer (hidden while dead or modal open)
    this.combatWrap = document.createElement('div');
    this.combatWrap.className = 'touch-combat-wrap';

    // 1. Floating Virtual Joystick (bottom-left)
    this.joystickZone = document.createElement('div');
    this.joystickZone.className = 'touch-joystick-zone';
    this.joystickZone.dataset.testid = 'touch-joystick-zone';

    this.joystickBase = document.createElement('div');
    this.joystickBase.className = 'touch-joystick-base';

    const deadzoneRing = document.createElement('div');
    deadzoneRing.className = 'touch-joystick-walk-ring';

    this.joystickKnob = document.createElement('div');
    this.joystickKnob.className = 'touch-joystick-knob';

    this.joystickBase.append(deadzoneRing, this.joystickKnob);
    this.joystickZone.appendChild(this.joystickBase);

    // 2. Left Secondary Fire Button (3/4-finger claw index)
    this.leftFireBtn = document.createElement('button');
    this.leftFireBtn.type = 'button';
    this.leftFireBtn.className = 'touch-btn touch-fire-left';
    this.leftFireBtn.dataset.testid = 'touch-fire-left';
    this.leftFireBtn.setAttribute('aria-label', '左侧开火');
    this.leftFireBtn.innerHTML = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/></svg>`;

    // 2b. Tactical Radio Button (beside left secondary fire)
    this.radioBtn = document.createElement('button');
    this.radioBtn.type = 'button';
    this.radioBtn.className = 'touch-btn touch-pill-btn touch-radio-btn';
    this.radioBtn.dataset.testid = 'touch-radio-btn';
    this.radioBtn.textContent = '无线电';

    // 3. Right Half-Screen Look Zone
    this.lookZone = document.createElement('div');
    this.lookZone.className = 'touch-look-zone';
    this.lookZone.dataset.testid = 'touch-look-zone';

    // 4. Right Primary Fire Button (hold + drag to simultaneously fire and aim!)
    this.rightFireBtn = document.createElement('button');
    this.rightFireBtn.type = 'button';
    this.rightFireBtn.className = 'touch-btn touch-fire-right';
    this.rightFireBtn.dataset.testid = 'touch-fire-right';
    this.rightFireBtn.setAttribute('aria-label', '主开火键（拖动可瞄准）');
    this.rightFireBtn.innerHTML = `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><circle cx="12" cy="12" r="6"/><line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/></svg><span class="touch-btn-sub">射击</span>`;

    // 5. Right-Thumb Arc Function Buttons
    this.scopeBtn = document.createElement('button');
    this.scopeBtn.type = 'button';
    this.scopeBtn.className = 'touch-btn touch-action-btn touch-scope-btn';
    this.scopeBtn.dataset.testid = 'touch-scope-btn';
    this.scopeBtn.textContent = '开镜';

    this.reloadBtn = document.createElement('button');
    this.reloadBtn.type = 'button';
    this.reloadBtn.className = 'touch-btn touch-action-btn touch-reload-btn';
    this.reloadBtn.dataset.testid = 'touch-reload-btn';
    this.reloadBtn.textContent = '换弹';

    this.jumpBtn = document.createElement('button');
    this.jumpBtn.type = 'button';
    this.jumpBtn.className = 'touch-btn touch-action-btn touch-jump-btn';
    this.jumpBtn.dataset.testid = 'touch-jump-btn';
    this.jumpBtn.textContent = '跳跃';

    this.crouchBtn = document.createElement('button');
    this.crouchBtn.type = 'button';
    this.crouchBtn.className = 'touch-btn touch-action-btn touch-crouch-btn';
    this.crouchBtn.dataset.testid = 'touch-crouch-btn';
    this.crouchBtn.textContent = '蹲下';

    // 5b. Contextual C4 Plant / Defuse Hold Button (hidden unless actionable!)
    this.useBtn = document.createElement('button');
    this.useBtn.type = 'button';
    this.useBtn.className = 'touch-btn touch-pill-btn touch-use-btn hidden';
    this.useBtn.dataset.testid = 'touch-use-btn';
    this.useBtn.textContent = '装包';

    this.combatWrap.append(
      this.lookZone,
      this.joystickZone,
      this.leftFireBtn,
      this.radioBtn,
      this.rightFireBtn,
      this.scopeBtn,
      this.reloadBtn,
      this.jumpBtn,
      this.crouchBtn,
      this.useBtn,
    );

    this.layer.append(this.combatWrap, this.topActionsEl);

    // 6. Portrait-to-Landscape Orientation Hint Overlay
    this.portraitHintEl = document.createElement('div');
    this.portraitHintEl.className = 'portrait-hint-overlay hidden';
    this.portraitHintEl.dataset.testid = 'portrait-hint';

    const hintCard = document.createElement('div');
    hintCard.className = 'portrait-hint-card';

    const hintIcon = document.createElement('div');
    hintIcon.className = 'portrait-hint-icon';
    hintIcon.innerHTML = `<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#4ea8de" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="18" cy="12" r="1" fill="#4ea8de"/><path d="M9 3l3-1.5L15 3" stroke="#f4a261"/></svg>`;

    const hintTitle = document.createElement('div');
    hintTitle.className = 'portrait-hint-title';
    hintTitle.textContent = '建议横屏游玩获得最佳双指/多指 FPS 手感';

    const hintSub = document.createElement('div');
    hintSub.className = 'portrait-hint-sub';
    hintSub.textContent = '横屏可提供完整战术视野、虚拟摇杆与边射边瞄控制区';

    const hintActions = document.createElement('div');
    hintActions.className = 'portrait-hint-actions';

    const landscapeBtn = document.createElement('button');
    landscapeBtn.type = 'button';
    landscapeBtn.className = 'mc-btn mc-btn-primary';
    landscapeBtn.dataset.testid = 'portrait-landscape-btn';
    landscapeBtn.textContent = '尝试全屏横屏';
    landscapeBtn.addEventListener('click', () => {
      void this.tryFullscreenLandscape();
    });

    const continueBtn = document.createElement('button');
    continueBtn.type = 'button';
    continueBtn.className = 'mc-btn';
    continueBtn.dataset.testid = 'portrait-continue-btn';
    continueBtn.textContent = '继续竖屏';
    continueBtn.addEventListener('click', () => {
      this.portraitDismissed = true;
      this.updatePortraitHint();
    });

    hintActions.append(landscapeBtn, continueBtn);
    hintCard.append(hintIcon, hintTitle, hintSub, hintActions);
    this.portraitHintEl.appendChild(hintCard);

    parent.append(this.layer, this.portraitHintEl);

    this.applyLayout();
    this.bindTouchHandlers();
    window.addEventListener('resize', this.onWindowResizeOrOrient);
    window.addEventListener('orientationchange', this.onWindowResizeOrOrient);
    window.addEventListener('blur', this.onWindowBlur);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    document.addEventListener('fullscreenchange', this.onFullscreenChange);
  }

  public getLayoutStore(): TouchLayoutStore {
    return this.layoutStore;
  }

  public applyLayout(config?: TouchLayoutConfig): void {
    const map: Partial<Record<TouchButtonId, HTMLElement | null>> = {
      joystick: this.joystickZone,
      fireRight: this.rightFireBtn,
      fireLeft: this.leftFireBtn,
      scope: this.scopeBtn,
      reload: this.reloadBtn,
      jump: this.jumpBtn,
      crouch: this.crouchBtn,
      use: this.useBtn,
      radio: this.radioBtn,
    };
    this.layoutStore.applyToElements(map, config);
  }

  public setTouchMode(enabled: boolean): void {
    this.touchModeEnabled = enabled;
    if (!enabled) {
      this.resetInputs();
    }
    this.syncVisibility();
  }

  public setInGame(inGame: boolean): void {
    this.inGame = inGame;
    if (!inGame) {
      this.portraitDismissed = false;
      this.scoreboardActive = false;
      this.scoreboardBtn.classList.remove('active');
      this.setBombActionContext(null);
      this.setBuyAvailable(false);
      this.resetInputs();
    }
    this.syncVisibility();
  }

  public setOverlayBlocked(blocked: boolean): void {
    this.overlayBlocked = blocked;
    if (blocked) {
      this.resetInputs();
    }
    this.syncVisibility();
  }

  public setAlive(alive: boolean): void {
    if (this.alive && !alive) {
      this.resetInputs();
      this.setCrouchActive(false);
      this.setBombActionContext(null);
    }
    this.alive = alive;
    this.combatWrap.classList.toggle('hidden', !alive);
    this.inspectBtn.classList.toggle('hidden', !alive);
  }

  public setWeaponScopeState(canScope: boolean, scoped: boolean): void {
    this.scopeBtn.classList.toggle('scope-ready', canScope);
    this.scopeBtn.classList.toggle('active', scoped);
  }

  public setBombActionContext(action: BombTouchAction): void {
    if (this.bombAction === action) return;
    this.bombAction = action;
    if (!action) {
      this.useBtn.classList.add('hidden');
      this.useBtn.classList.remove('use-plant', 'use-defuse', 'pressed');
      if (this.useTouchId !== null || this.mouseUseHeld) {
        this.useTouchId = null;
        this.mouseUseHeld = false;
        this.syncUsingState();
      }
      return;
    }
    this.useBtn.classList.remove('hidden');
    this.useBtn.classList.toggle('use-plant', action === 'plant');
    this.useBtn.classList.toggle('use-defuse', action === 'defuse');
    this.useBtn.textContent = action === 'plant' ? '按住装包' : '按住拆包';
  }

  public setBuyAvailable(available: boolean): void {
    this.buyBtn.classList.toggle('hidden', !available);
  }

  public setCrouchActive(crouched: boolean): void {
    this.crouchActive = crouched;
    this.crouchBtn.classList.toggle('active', crouched);
  }

  public setScoreboardActive(active: boolean): void {
    this.scoreboardActive = active;
    this.scoreboardBtn.classList.toggle('active', active);
  }

  public resetInputs(): void {
    const wasMoving = this.moveActive;
    const wasFiring = this.currentlyFiring;
    const wasJumping = this.currentlyJumping;
    const wasUsing = this.currentlyUsing;

    this.joystickTouchId = null;
    this.lookTouchId = null;
    this.rightFireTouchId = null;
    this.leftFireTouchId = null;
    this.jumpTouchId = null;
    this.useTouchId = null;
    this.mouseFireHeld = false;
    this.mouseJumpHeld = false;
    this.mouseUseHeld = false;

    this.moveActive = false;
    this.currentlyFiring = false;
    this.currentlyJumping = false;
    this.currentlyUsing = false;

    this.resetJoystickVisual();
    this.leftFireBtn.classList.remove('pressed');
    this.rightFireBtn.classList.remove('pressed');
    this.jumpBtn.classList.remove('pressed');
    this.useBtn.classList.remove('pressed');

    if (wasMoving) {
      this.callbacks.onMove?.(0, 0, false);
    }
    if (wasFiring) {
      this.callbacks.onFireChange?.(false);
    }
    if (wasJumping) {
      this.callbacks.onJumpChange?.(false);
    }
    if (wasUsing) {
      this.callbacks.onUseChange?.(false);
    }
  }

  public dispose(): void {
    this.resetInputs();
    window.removeEventListener('resize', this.onWindowResizeOrOrient);
    window.removeEventListener('orientationchange', this.onWindowResizeOrOrient);
    window.removeEventListener('blur', this.onWindowBlur);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
    this.layer.remove();
    this.portraitHintEl.remove();
  }

  private syncVisibility(): void {
    const showLayer = this.inGame && this.touchModeEnabled && !this.overlayBlocked;
    this.layer.classList.toggle('hidden', !showLayer);
    this.combatWrap.classList.toggle('hidden', !this.alive);
    this.updatePortraitHint();
  }

  private updatePortraitHint(): void {
    const isPortrait = window.innerHeight > window.innerWidth;
    if (!isPortrait) {
      this.portraitHintEl.classList.add('hidden');
      return;
    }
    const shouldShow =
      this.inGame &&
      this.touchModeEnabled &&
      !this.overlayBlocked &&
      !this.portraitDismissed;
    this.portraitHintEl.classList.toggle('hidden', !shouldShow);
  }

  private makeQuickBtn(
    label: string,
    testId: string,
    onActivate: () => void,
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'touch-quick-btn';
    btn.dataset.testid = testId;
    btn.textContent = label;
    this.bindTapButton(btn, onActivate);
    return btn;
  }

  private bindTapButton(btn: HTMLButtonElement, onActivate: () => void): void {
    btn.addEventListener(
      'touchstart',
      (e) => {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        this.lastTouchEventMs = performance.now();
        btn.classList.add('pressed');
        onActivate();
      },
      { passive: false },
    );
    btn.addEventListener(
      'touchend',
      (e) => {
        if (e.cancelable) e.preventDefault();
        btn.classList.remove('pressed');
      },
      { passive: false },
    );
    btn.addEventListener(
      'touchcancel',
      () => {
        btn.classList.remove('pressed');
      },
      { passive: true },
    );
    btn.addEventListener('click', (e) => {
      if (performance.now() - this.lastTouchEventMs < TOUCH_CLICK_GUARD_MS) {
        return;
      }
      e.stopPropagation();
      onActivate();
    });
  }

  private bindTouchHandlers(): void {
    // --- 1. Floating Virtual Joystick ---
    this.joystickZone.addEventListener(
      'touchstart',
      (e) => {
        if (e.cancelable) e.preventDefault();
        this.lastTouchEventMs = performance.now();
        if (this.joystickTouchId !== null) return;
        const touch = e.changedTouches[0];
        if (!touch) return;

        this.joystickTouchId = touch.identifier;
        const rect = this.joystickZone.getBoundingClientRect();
        const pad = JOYSTICK_MAX_RADIUS + 10;
        const localX = Math.max(pad, Math.min(rect.width - pad, touch.clientX - rect.left));
        const localY = Math.max(pad, Math.min(rect.height - pad, touch.clientY - rect.top));

        this.joystickOriginX = rect.left + localX;
        this.joystickOriginY = rect.top + localY;

        this.joystickBase.classList.add('active');
        this.joystickBase.style.left = `${localX.toFixed(1)}px`;
        this.joystickBase.style.top = `${localY.toFixed(1)}px`;
        this.joystickBase.style.bottom = 'auto';
        this.joystickBase.style.transform = 'translate(-50%, -50%)';
        this.updateJoystickFromPoint(touch.clientX, touch.clientY);
      },
      { passive: false },
    );

    this.joystickZone.addEventListener(
      'touchmove',
      (e) => {
        if (e.cancelable) e.preventDefault();
        if (this.joystickTouchId === null) return;
        const touch = findTouchById(e.touches, this.joystickTouchId);
        if (!touch) return;
        this.updateJoystickFromPoint(touch.clientX, touch.clientY);
      },
      { passive: false },
    );

    const endJoystick = (e: TouchEvent): void => {
      if (e.cancelable) e.preventDefault();
      if (this.joystickTouchId === null) return;
      const ended = findTouchById(e.changedTouches, this.joystickTouchId);
      if (!ended) return;
      this.joystickTouchId = null;
      this.moveActive = false;
      this.resetJoystickVisual();
      this.callbacks.onMove?.(0, 0, false);
    };
    this.joystickZone.addEventListener('touchend', endJoystick, { passive: false });
    this.joystickZone.addEventListener('touchcancel', endJoystick, { passive: false });

    // --- 2. Right Half-Screen Look Zone ---
    this.lookZone.addEventListener(
      'touchstart',
      (e) => {
        if (e.cancelable) e.preventDefault();
        this.lastTouchEventMs = performance.now();
        if (this.lookTouchId !== null) return;
        const touch = e.changedTouches[0];
        if (!touch) return;
        this.lookTouchId = touch.identifier;
        this.lookLastX = touch.clientX;
        this.lookLastY = touch.clientY;
      },
      { passive: false },
    );

    this.lookZone.addEventListener(
      'touchmove',
      (e) => {
        if (e.cancelable) e.preventDefault();
        if (this.lookTouchId === null) return;
        const touch = findTouchById(e.touches, this.lookTouchId);
        if (!touch) return;
        const dx = touch.clientX - this.lookLastX;
        const dy = touch.clientY - this.lookLastY;
        this.lookLastX = touch.clientX;
        this.lookLastY = touch.clientY;
        if (dx !== 0 || dy !== 0) {
          this.callbacks.onLookDelta?.(dx, dy);
        }
      },
      { passive: false },
    );

    const endLook = (e: TouchEvent): void => {
      if (e.cancelable) e.preventDefault();
      if (this.lookTouchId === null) return;
      if (findTouchById(e.changedTouches, this.lookTouchId)) {
        this.lookTouchId = null;
      }
    };
    this.lookZone.addEventListener('touchend', endLook, { passive: false });
    this.lookZone.addEventListener('touchcancel', endLook, { passive: false });

    // --- 3. Right Primary Fire Button (simultaneous fire + drag aim!) ---
    this.rightFireBtn.addEventListener(
      'touchstart',
      (e) => {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        this.lastTouchEventMs = performance.now();
        if (this.rightFireTouchId !== null) return;
        const touch = e.changedTouches[0];
        if (!touch) return;
        this.rightFireTouchId = touch.identifier;
        this.rightFireLastX = touch.clientX;
        this.rightFireLastY = touch.clientY;
        this.rightFireBtn.classList.add('pressed');
        this.syncFiringState();
      },
      { passive: false },
    );

    this.rightFireBtn.addEventListener(
      'touchmove',
      (e) => {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        if (this.rightFireTouchId === null) return;
        const touch = findTouchById(e.touches, this.rightFireTouchId);
        if (!touch) return;
        const dx = touch.clientX - this.rightFireLastX;
        const dy = touch.clientY - this.rightFireLastY;
        this.rightFireLastX = touch.clientX;
        this.rightFireLastY = touch.clientY;
        if (dx !== 0 || dy !== 0) {
          this.callbacks.onLookDelta?.(dx, dy);
        }
      },
      { passive: false },
    );

    const endRightFire = (e: TouchEvent): void => {
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      if (this.rightFireTouchId === null) return;
      if (findTouchById(e.changedTouches, this.rightFireTouchId)) {
        this.rightFireTouchId = null;
        this.rightFireBtn.classList.remove('pressed');
        this.syncFiringState();
      }
    };
    this.rightFireBtn.addEventListener('touchend', endRightFire, { passive: false });
    this.rightFireBtn.addEventListener('touchcancel', endRightFire, { passive: false });

    this.rightFireBtn.addEventListener('mousedown', (e) => {
      if (performance.now() - this.lastTouchEventMs < TOUCH_CLICK_GUARD_MS) return;
      e.stopPropagation();
      this.mouseFireHeld = true;
      this.rightFireBtn.classList.add('pressed');
      this.syncFiringState();
    });
    const endMouseFire = (): void => {
      if (!this.mouseFireHeld) return;
      this.mouseFireHeld = false;
      this.rightFireBtn.classList.remove('pressed');
      this.leftFireBtn.classList.remove('pressed');
      this.syncFiringState();
    };
    this.rightFireBtn.addEventListener('mouseup', endMouseFire);
    this.rightFireBtn.addEventListener('mouseleave', endMouseFire);

    // --- 4. Left Secondary Fire Button ---
    this.leftFireBtn.addEventListener(
      'touchstart',
      (e) => {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        this.lastTouchEventMs = performance.now();
        if (this.leftFireTouchId !== null) return;
        const touch = e.changedTouches[0];
        if (!touch) return;
        this.leftFireTouchId = touch.identifier;
        this.leftFireBtn.classList.add('pressed');
        this.syncFiringState();
      },
      { passive: false },
    );
    const endLeftFire = (e: TouchEvent): void => {
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      if (this.leftFireTouchId === null) return;
      if (findTouchById(e.changedTouches, this.leftFireTouchId)) {
        this.leftFireTouchId = null;
        this.leftFireBtn.classList.remove('pressed');
        this.syncFiringState();
      }
    };
    this.leftFireBtn.addEventListener('touchend', endLeftFire, { passive: false });
    this.leftFireBtn.addEventListener('touchcancel', endLeftFire, { passive: false });
    this.leftFireBtn.addEventListener('mousedown', (e) => {
      if (performance.now() - this.lastTouchEventMs < TOUCH_CLICK_GUARD_MS) return;
      e.stopPropagation();
      this.mouseFireHeld = true;
      this.leftFireBtn.classList.add('pressed');
      this.syncFiringState();
    });
    this.leftFireBtn.addEventListener('mouseup', endMouseFire);
    this.leftFireBtn.addEventListener('mouseleave', endMouseFire);

    // --- 5. Jump Button (hold) ---
    this.jumpBtn.addEventListener(
      'touchstart',
      (e) => {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        this.lastTouchEventMs = performance.now();
        if (this.jumpTouchId !== null) return;
        const touch = e.changedTouches[0];
        if (!touch) return;
        this.jumpTouchId = touch.identifier;
        this.jumpBtn.classList.add('pressed');
        this.syncJumpingState();
      },
      { passive: false },
    );
    const endJump = (e: TouchEvent): void => {
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      if (this.jumpTouchId === null) return;
      if (findTouchById(e.changedTouches, this.jumpTouchId)) {
        this.jumpTouchId = null;
        this.jumpBtn.classList.remove('pressed');
        this.syncJumpingState();
      }
    };
    this.jumpBtn.addEventListener('touchend', endJump, { passive: false });
    this.jumpBtn.addEventListener('touchcancel', endJump, { passive: false });
    this.jumpBtn.addEventListener('mousedown', (e) => {
      if (performance.now() - this.lastTouchEventMs < TOUCH_CLICK_GUARD_MS) return;
      e.stopPropagation();
      this.mouseJumpHeld = true;
      this.jumpBtn.classList.add('pressed');
      this.syncJumpingState();
    });
    const endMouseJump = (): void => {
      if (!this.mouseJumpHeld) return;
      this.mouseJumpHeld = false;
      this.jumpBtn.classList.remove('pressed');
      this.syncJumpingState();
    };
    this.jumpBtn.addEventListener('mouseup', endMouseJump);
    this.jumpBtn.addEventListener('mouseleave', endMouseJump);

    // --- 6. C4 Plant / Defuse Hold Button ---
    this.useBtn.addEventListener(
      'touchstart',
      (e) => {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        this.lastTouchEventMs = performance.now();
        if (this.useTouchId !== null) return;
        const touch = e.changedTouches[0];
        if (!touch) return;
        this.useTouchId = touch.identifier;
        this.useBtn.classList.add('pressed');
        this.syncUsingState();
      },
      { passive: false },
    );
    const endUse = (e: TouchEvent): void => {
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      if (this.useTouchId === null) return;
      if (findTouchById(e.changedTouches, this.useTouchId)) {
        this.useTouchId = null;
        this.useBtn.classList.remove('pressed');
        this.syncUsingState();
      }
    };
    this.useBtn.addEventListener('touchend', endUse, { passive: false });
    this.useBtn.addEventListener('touchcancel', endUse, { passive: false });
    this.useBtn.addEventListener('mousedown', (e) => {
      if (performance.now() - this.lastTouchEventMs < TOUCH_CLICK_GUARD_MS) return;
      e.stopPropagation();
      this.mouseUseHeld = true;
      this.useBtn.classList.add('pressed');
      this.syncUsingState();
    });
    const endMouseUse = (): void => {
      if (!this.mouseUseHeld) return;
      this.mouseUseHeld = false;
      this.useBtn.classList.remove('pressed');
      this.syncUsingState();
    };
    this.useBtn.addEventListener('mouseup', endMouseUse);
    this.useBtn.addEventListener('mouseleave', endMouseUse);

    // --- 7. Discrete Action Buttons ---
    this.bindTapButton(this.scopeBtn, () => {
      this.callbacks.onScopeToggle?.();
    });
    this.bindTapButton(this.reloadBtn, () => {
      this.callbacks.onReload?.();
    });
    this.bindTapButton(this.crouchBtn, () => {
      this.setCrouchActive(!this.crouchActive);
      this.callbacks.onCrouchToggle?.();
    });
    this.bindTapButton(this.radioBtn, () => {
      this.callbacks.onToggleRadio?.();
    });
  }

  private updateJoystickFromPoint(clientX: number, clientY: number): void {
    const dx = clientX - this.joystickOriginX;
    const dy = clientY - this.joystickOriginY;
    const dist = Math.hypot(dx, dy);
    const clampedDist = Math.min(JOYSTICK_MAX_RADIUS, dist);
    const normDist = clampedDist / JOYSTICK_MAX_RADIUS;

    const visualX = dist > 1e-4 ? (dx / dist) * clampedDist : 0;
    const visualY = dist > 1e-4 ? (dy / dist) * clampedDist : 0;
    this.joystickKnob.style.transform = `translate(${visualX.toFixed(1)}px, ${visualY.toFixed(1)}px)`;

    if (normDist < JOYSTICK_DEADZONE) {
      this.joystickBase.classList.remove('walking', 'running');
      if (this.moveActive) {
        this.moveActive = false;
        this.callbacks.onMove?.(0, 0, false);
      }
      return;
    }

    const effective = (normDist - JOYSTICK_DEADZONE) / (1 - JOYSTICK_DEADZONE);
    const ux = dx / dist;
    const uy = dy / dist;
    const right = Math.max(-1, Math.min(1, ux * effective));
    const forward = Math.max(-1, Math.min(1, -uy * effective));
    const walk = normDist < JOYSTICK_WALK_THRESHOLD;

    this.joystickBase.classList.toggle('walking', walk);
    this.joystickBase.classList.toggle('running', !walk);
    this.moveActive = true;
    this.callbacks.onMove?.(forward, right, walk);
  }

  private resetJoystickVisual(): void {
    this.joystickBase.classList.remove('active', 'walking', 'running');
    this.joystickBase.style.left = '';
    this.joystickBase.style.top = '';
    this.joystickBase.style.bottom = '';
    this.joystickBase.style.transform = '';
    this.joystickKnob.style.transform = 'translate(0px, 0px)';
  }

  private syncFiringState(): void {
    const nextFiring =
      this.rightFireTouchId !== null || this.leftFireTouchId !== null || this.mouseFireHeld;
    if (nextFiring !== this.currentlyFiring) {
      this.currentlyFiring = nextFiring;
      this.callbacks.onFireChange?.(nextFiring);
    }
  }

  private syncJumpingState(): void {
    const nextJumping = this.jumpTouchId !== null || this.mouseJumpHeld;
    if (nextJumping !== this.currentlyJumping) {
      this.currentlyJumping = nextJumping;
      this.callbacks.onJumpChange?.(nextJumping);
    }
  }

  private syncUsingState(): void {
    const nextUsing = this.useTouchId !== null || this.mouseUseHeld;
    if (nextUsing !== this.currentlyUsing) {
      this.currentlyUsing = nextUsing;
      this.callbacks.onUseChange?.(nextUsing);
    }
  }

  private async toggleFullscreen(): Promise<void> {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen?.();
      } else {
        await document.documentElement.requestFullscreen?.();
      }
    } catch {
      // Gracefully degrade on iOS Safari / browsers disallowing fullscreen
    }
    this.syncFullscreenLabel();
  }

  private async tryFullscreenLandscape(): Promise<void> {
    try {
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      // Ignore fullscreen denial
    }
    try {
      const orient = screen.orientation as ScreenOrientation & {
        lock?: (orientation: string) => Promise<void>;
      };
      if (orient && typeof orient.lock === 'function') {
        await orient.lock('landscape');
      }
    } catch {
      // Ignore unsupported orientation lock (e.g. iOS Safari)
    }
    this.updatePortraitHint();
  }

  private syncFullscreenLabel(): void {
    this.fullscreenBtn.textContent = document.fullscreenElement ? '退出全屏' : '全屏';
  }
}
