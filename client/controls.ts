import {
  clampPitch,
  normalizeYaw,
  type InputPacket,
  type WeaponSlot,
} from '../shared/index';

export const BASE_RAD_PER_PIXEL = 0.0022;
/** Calibrated so a ~400px half-screen swipe on mobile landscape turns ~133 deg at sensitivity=1. */
export const TOUCH_RAD_PER_PIXEL = 0.0058;
export const SCOPE_SENSITIVITY_MULT = 0.38;
export const MAX_MOUSE_DELTA_PX = 1200;
const MIN_SENSITIVITY = 0.1;
const MAX_SENSITIVITY = 5.0;

export interface ControlsCallbacks {
  onPointerLockChange?: (locked: boolean) => void;
  onScoreboardToggle?: (visible: boolean) => void;
  /** Return `true` when opening a modal menu that requires releasing inputs & exiting Pointer Lock. */
  onToggleLoadout?: () => boolean | void;
  onOpenChat?: () => void;
  onEscape?: () => void;
  onScopeChange?: (scoped: boolean) => void;
  onSlotSelected?: (slot: WeaponSlot) => void;
  onTouchCrouchChange?: (crouched: boolean) => void;
  onRadioToggle?: () => void;
  /** Triggered when Digit1..Digit7 is pressed while radio menu is open (index 0..6). */
  onRadioShortcut?: (index: number) => void;
  /** Triggered when spectating and clicking left/right mouse or pressing Space. */
  onSpectateStep?: (dir: 'next' | 'prev') => void;
  onInspectTriggered?: () => void;
}

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return (el as HTMLElement).isContentEditable === true;
}

/**
 * Desktop keyboard + mouse FPS controller with Pointer Lock.
 * Strictly follows the shared yaw/pitch convention:
 * - yaw = 0 looks along -Z (North); yaw -= dx * sens (moving mouse right turns right)
 * - pitch = 0 horizontal; pitch = clamp(pitch - dy * sens, -MAX_PITCH, MAX_PITCH)
 */
export class ControlsManager {
  private targetEl: HTMLElement;
  private callbacks: ControlsCallbacks;

  private sensitivity = 1.0;
  private gameplayActive = false;
  private uiOverlayOpen = false;
  private pointerLocked = false;
  private touchMode = false;
  private radioMenuOpen = false;
  private spectating = false;

  private yaw = 0;
  private pitch = 0;
  private seq = 0;

  private keys = new Set<string>();
  private mouseLeftDown = false;
  private bufferedFireClick = false;
  private bufferedTouchFire = false;
  private bufferedTouchJump = false;
  private bufferedReload = false;
  private bufferedInspect = false;
  private bufferedSwitchSlot: WeaponSlot | 0 = 0;

  // Continuous / toggle touch input state
  private touchForward = 0;
  private touchRight = 0;
  private touchWalk = false;
  private touchFiring = false;
  private touchJumping = false;
  private touchCrouched = false;
  private touchUsing = false;

  private activeSlot: WeaponSlot = 1;
  private previousSlot: WeaponSlot = 2;
  private availableSlots: WeaponSlot[] = [1, 2, 3, 4, 5, 6];
  private currentWeaponCanScope = false;
  private scoped = false;
  private scopeChangeSeq = 0;
  private slotChangeSeq = 0;
  private scoreboardOpen = false;

  constructor(targetEl: HTMLElement, callbacks: ControlsCallbacks = {}) {
    this.targetEl = targetEl;
    this.callbacks = callbacks;
    this.attachListeners();
  }

  setCallbacks(callbacks: ControlsCallbacks): void {
    this.callbacks = callbacks;
  }

  setSensitivity(value: number): void {
    if (!Number.isFinite(value)) return;
    this.sensitivity = Math.max(MIN_SENSITIVITY, Math.min(MAX_SENSITIVITY, value));
  }

  getSensitivity(): number {
    return this.sensitivity;
  }

  /** Enable/disable gameplay key handling (false in Lobby, true when in a room). */
  setGameplayActive(active: boolean): void {
    this.gameplayActive = active;
    if (!active) {
      this.releaseAllInputs();
      if (this.pointerLocked) {
        this.exitPointerLock();
      }
    }
  }

  /** Mark whether a modal overlay (pause menu, loadout/buy menu, or chat input) is open. */
  setUiOverlayOpen(open: boolean): void {
    this.uiOverlayOpen = open;
    if (open) {
      this.releaseAllInputs();
    }
  }

  /** Mark whether the tactical radio menu is currently open (intercepts Digit1..Digit7). */
  setRadioMenuOpen(open: boolean): void {
    this.radioMenuOpen = Boolean(open);
  }

  isRadioMenuOpen(): boolean {
    return this.radioMenuOpen;
  }

  /** Mark whether the local player is currently spectating (dead in defuse or spec team). */
  setSpectating(spectating: boolean): void {
    this.spectating = Boolean(spectating);
  }

  isSpectating(): boolean {
    return this.spectating;
  }

  /** Set currently selectable weapon slots for mouse-wheel cycling (deduplicated & sorted). */
  setAvailableSlots(slots: readonly WeaponSlot[]): void {
    const unique = Array.from(new Set(slots)).sort((a, b) => a - b) as WeaponSlot[];
    this.availableSlots = unique.length > 0 ? unique : [3];
  }

  getAvailableSlots(): readonly WeaponSlot[] {
    return this.availableSlots;
  }

  /** Enable/disable mobile touch-control mode (allows gameplay sampling without Pointer Lock). */
  setTouchMode(enabled: boolean): void {
    if (this.touchMode === enabled) return;
    this.touchMode = enabled;
    if (enabled) {
      if (this.pointerLocked) {
        this.exitPointerLock();
      }
    } else {
      this.resetTouchInputs();
    }
  }

  isTouchMode(): boolean {
    return this.touchMode;
  }

  /** Inject continuous analog joystick state (forward/right in [-1, 1], walk for inner ring). */
  setTouchMove(forward: number, right: number, walk: boolean): void {
    this.touchForward = Number.isFinite(forward) ? Math.max(-1, Math.min(1, forward)) : 0;
    this.touchRight = Number.isFinite(right) ? Math.max(-1, Math.min(1, right)) : 0;
    this.touchWalk = Boolean(walk);
  }

  /** Apply touch drag look delta in pixels, honoring yaw/pitch convention, sensitivity & scope zoom. */
  addTouchLook(dx: number, dy: number): void {
    if (!this.gameplayActive || this.uiOverlayOpen) return;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    if (dx === 0 && dy === 0) return;

    const clampedDx = Math.max(-MAX_MOUSE_DELTA_PX, Math.min(MAX_MOUSE_DELTA_PX, dx));
    const clampedDy = Math.max(-MAX_MOUSE_DELTA_PX, Math.min(MAX_MOUSE_DELTA_PX, dy));

    const effectiveSens =
      this.sensitivity * TOUCH_RAD_PER_PIXEL * (this.scoped ? SCOPE_SENSITIVITY_MULT : 1);
    this.yaw = normalizeYaw(this.yaw - clampedDx * effectiveSens);
    this.pitch = clampPitch(this.pitch - clampedDy * effectiveSens);
  }

  setTouchFire(firing: boolean): void {
    if (firing && !this.touchFiring) {
      this.bufferedTouchFire = true;
    }
    this.touchFiring = firing;
  }

  setTouchJump(jumping: boolean): void {
    if (jumping && !this.touchJumping) {
      this.bufferedTouchJump = true;
    }
    this.touchJumping = jumping;
  }

  toggleTouchCrouch(): boolean {
    this.setTouchCrouch(!this.touchCrouched);
    return this.touchCrouched;
  }

  setTouchCrouch(crouched: boolean): void {
    const next = Boolean(crouched);
    if (this.touchCrouched !== next) {
      this.touchCrouched = next;
      this.callbacks.onTouchCrouchChange?.(this.touchCrouched);
    }
  }

  isTouchCrouched(): boolean {
    return this.touchCrouched;
  }

  triggerTouchReload(): void {
    if (!this.gameplayActive || this.uiOverlayOpen) return;
    this.bufferedReload = true;
    this.setScoped(false);
  }

  toggleTouchScope(): boolean {
    if (!this.gameplayActive || this.uiOverlayOpen) return this.scoped;
    if (this.currentWeaponCanScope) {
      this.setScoped(!this.scoped);
    }
    return this.scoped;
  }

  triggerTouchSlot(slot: WeaponSlot): void {
    if (!this.gameplayActive || this.uiOverlayOpen) return;
    this.requestSlotSwitch(slot);
  }

  setTouchUse(using: boolean): void {
    this.touchUsing = Boolean(using);
  }

  triggerTouchInspect(): void {
    if (!this.gameplayActive || this.uiOverlayOpen) return;
    this.bufferedInspect = true;
    this.callbacks.onInspectTriggered?.();
  }

  /** Reset all continuous and buffered touch inputs (joystick, fire, jump, crouch, use). */
  resetTouchInputs(): void {
    this.touchForward = 0;
    this.touchRight = 0;
    this.touchWalk = false;
    this.touchFiring = false;
    this.bufferedTouchFire = false;
    this.touchJumping = false;
    this.bufferedTouchJump = false;
    this.touchUsing = false;
    this.bufferedInspect = false;
    this.setTouchCrouch(false);
  }

  isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  requestPointerLock(): void {
    if (this.touchMode || !this.gameplayActive || this.uiOverlayOpen) return;
    if (typeof this.targetEl.requestPointerLock !== 'function') return;
    try {
      const result = this.targetEl.requestPointerLock() as unknown as Promise<void> | undefined;
      if (result && typeof result.catch === 'function') {
        result.catch(() => {
          // Ignore rejected lock requests (e.g., immediate re-lock after Esc)
        });
      }
    } catch {
      // Ignore synchronous browser security errors
    }
  }

  exitPointerLock(): void {
    if (typeof document === 'undefined') return;
    if (document.pointerLockElement && typeof document.exitPointerLock === 'function') {
      try {
        document.exitPointerLock();
      } catch {
        // Ignore exit errors
      }
    }
  }

  /** Set absolute look angles (e.g. upon spawn or respawn). */
  setLookAngles(yaw: number, pitch = 0): void {
    this.yaw = normalizeYaw(yaw);
    this.pitch = clampPitch(pitch);
  }

  getYaw(): number {
    return this.yaw;
  }

  getPitch(): number {
    return this.pitch;
  }

  /** Apply incremental recoil kick from deterministic spray pattern (pitchDeltaRad > 0 kicks up). */
  applyRecoilKick(pitchDeltaRad: number, yawDeltaRad: number): void {
    if (!Number.isFinite(pitchDeltaRad) || !Number.isFinite(yawDeltaRad)) return;
    this.pitch = clampPitch(this.pitch + pitchDeltaRad);
    this.yaw = normalizeYaw(this.yaw + yawDeltaRad);
  }

  /** Alias for `applyRecoilKick` kept for backward compatibility. */
  applyRecoil(pitchKick: number, yawKick: number): void {
    this.applyRecoilKick(pitchKick, yawKick);
  }

  isScoped(): boolean {
    return this.scoped;
  }

  setScoped(scoped: boolean): void {
    const next = scoped && this.currentWeaponCanScope;
    if (this.scoped !== next) {
      this.scoped = next;
      // Next sampled InputPacket will carry seq + 1 to the server; ignore older snapshots until acked.
      this.scopeChangeSeq = this.seq + 1;
      this.callbacks.onScopeChange?.(this.scoped);
    }
  }

  /** Keep local slot / scope tracking synchronized with authoritative weapon state. */
  syncWeaponState(
    activeSlot: WeaponSlot,
    canScope: boolean,
    reloading: boolean,
    serverScoped?: boolean,
    lastProcessedInputSeq?: number,
  ): void {
    const slotAcked =
      lastProcessedInputSeq === undefined || lastProcessedInputSeq >= this.slotChangeSeq;
    const scopeAcked =
      lastProcessedInputSeq === undefined || lastProcessedInputSeq >= this.scopeChangeSeq;

    if (slotAcked && activeSlot !== this.activeSlot) {
      this.previousSlot = this.activeSlot;
      this.activeSlot = activeSlot;
      if (this.scoped) {
        this.scoped = false;
        this.scopeChangeSeq = 0;
        this.callbacks.onScopeChange?.(false);
      }
    }

    if (slotAcked) {
      this.currentWeaponCanScope = canScope;
    }

    const forceUnscope =
      (slotAcked && !canScope) ||
      reloading ||
      (serverScoped === false && scopeAcked);

    if (forceUnscope && this.scoped) {
      this.scoped = false;
      this.scopeChangeSeq = 0;
      this.callbacks.onScopeChange?.(false);
    }
  }

  resetSequence(): void {
    this.seq = 0;
    this.scopeChangeSeq = 0;
    this.slotChangeSeq = 0;
  }

  /** Clear all currently held movement/action keys and touch inputs (on blur, menu open, or unlock). */
  releaseAllInputs(): void {
    this.keys.clear();
    this.mouseLeftDown = false;
    this.bufferedFireClick = false;
    this.bufferedReload = false;
    this.bufferedInspect = false;
    this.bufferedSwitchSlot = 0;
    this.resetTouchInputs();
    if (this.scoreboardOpen) {
      this.scoreboardOpen = false;
      this.callbacks.onScoreboardToggle?.(false);
    }
  }

  /**
   * Sample current inputs into a deterministic `InputPacket` for a simulation tick.
   * Supports both desktop Pointer Lock mode and mobile touch mode (without Pointer Lock).
   * Consumes buffered edge triggers (click fire, jump tap, reload, inspect, slot switch).
   */
  sampleInput(dt: number): InputPacket {
    this.seq += 1;

    const canControlDesktop = this.gameplayActive && this.pointerLocked && !this.uiOverlayOpen;
    const canControlTouch = this.gameplayActive && this.touchMode && !this.uiOverlayOpen;
    const canControl = canControlDesktop || canControlTouch;

    let forward = 0;
    let right = 0;
    let jump = false;
    let crouch = false;
    let walk = false;
    let fire = false;
    let reload = false;
    let use = false;
    let inspect = false;
    let switchSlot: WeaponSlot | 0 = 0;

    if (canControl) {
      if (canControlDesktop) {
        if (this.keys.has('KeyW')) forward += 1;
        if (this.keys.has('KeyS')) forward -= 1;
        if (this.keys.has('KeyD')) right += 1;
        if (this.keys.has('KeyA')) right -= 1;
        if (this.keys.has('Space')) jump = true;
        if (
          this.keys.has('ControlLeft') ||
          this.keys.has('ControlRight') ||
          this.keys.has('KeyC')
        ) {
          crouch = true;
        }
        if (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')) {
          walk = true;
        }
        if (this.keys.has('KeyE')) {
          use = true;
        }
        if (this.mouseLeftDown) {
          fire = true;
        }
      }

      if (canControlTouch) {
        forward = Math.max(-1, Math.min(1, forward + this.touchForward));
        right = Math.max(-1, Math.min(1, right + this.touchRight));
        if (this.touchJumping || this.bufferedTouchJump) jump = true;
        if (this.touchCrouched) crouch = true;
        if (this.touchWalk) walk = true;
        if (this.touchFiring || this.bufferedTouchFire) fire = true;
        if (this.touchUsing) use = true;
      }

      if (this.bufferedFireClick) fire = true;
      reload = this.bufferedReload;
      inspect = this.bufferedInspect;
      switchSlot = this.bufferedSwitchSlot;
    }

    this.bufferedFireClick = false;
    this.bufferedTouchFire = false;
    this.bufferedTouchJump = false;
    this.bufferedReload = false;
    this.bufferedInspect = false;
    this.bufferedSwitchSlot = 0;

    return {
      seq: this.seq,
      dt,
      forward,
      right,
      yaw: this.yaw,
      pitch: this.pitch,
      jump,
      crouch,
      walk,
      fire,
      scope: this.scoped && this.currentWeaponCanScope,
      reload,
      switchSlot,
      use,
      inspect,
    };
  }

  dispose(): void {
    this.detachListeners();
    this.releaseAllInputs();
    if (this.pointerLocked) {
      this.exitPointerLock();
    }
  }

  private requestSlotSwitch(slot: WeaponSlot): void {
    if (slot === this.activeSlot) return;
    this.previousSlot = this.activeSlot;
    this.activeSlot = slot;
    this.bufferedSwitchSlot = slot;
    this.slotChangeSeq = this.seq + 1;
    if (this.scoped) {
      this.scoped = false;
      this.scopeChangeSeq = this.seq + 1;
      this.callbacks.onScopeChange?.(false);
    }
    this.callbacks.onSlotSelected?.(slot);
  }

  private readonly onPointerLockChange = (): void => {
    const locked = document.pointerLockElement === this.targetEl;
    if (locked === this.pointerLocked) return;
    this.pointerLocked = locked;
    if (!locked) {
      this.releaseAllInputs();
    }
    this.callbacks.onPointerLockChange?.(locked);
  };

  private readonly onMouseMove = (e: MouseEvent): void => {
    if (!this.gameplayActive || !this.pointerLocked || this.uiOverlayOpen) return;

    const rawDx = e.movementX || 0;
    const rawDy = e.movementY || 0;
    if (rawDx === 0 && rawDy === 0) return;

    // Guard against occasional Chromium/macOS pointer-lock delta spikes
    const dx = Math.max(-MAX_MOUSE_DELTA_PX, Math.min(MAX_MOUSE_DELTA_PX, rawDx));
    const dy = Math.max(-MAX_MOUSE_DELTA_PX, Math.min(MAX_MOUSE_DELTA_PX, rawDy));

    const effectiveSens =
      this.sensitivity * BASE_RAD_PER_PIXEL * (this.scoped ? SCOPE_SENSITIVITY_MULT : 1);
    this.yaw = normalizeYaw(this.yaw - dx * effectiveSens);
    this.pitch = clampPitch(this.pitch - dy * effectiveSens);
  };

  private readonly onMouseDown = (e: MouseEvent): void => {
    if (!this.gameplayActive || this.uiOverlayOpen) return;

    // Spectate target cycling via left/right click when spectating
    if (this.spectating && !this.touchMode) {
      const targetNode = e.target as Node | null;
      const inViewport =
        this.pointerLocked ||
        (targetNode !== null &&
          (targetNode === this.targetEl ||
            (typeof this.targetEl.contains === 'function' && this.targetEl.contains(targetNode))));
      if (inViewport) {
        if (e.button === 0) {
          this.callbacks.onSpectateStep?.('next');
          return;
        }
        if (e.button === 2) {
          e.preventDefault();
          this.callbacks.onSpectateStep?.('prev');
          return;
        }
      }
    }

    if (!this.pointerLocked) return;

    if (e.button === 0) {
      this.mouseLeftDown = true;
      this.bufferedFireClick = true;
    } else if (e.button === 2) {
      e.preventDefault();
      if (this.currentWeaponCanScope) {
        this.setScoped(!this.scoped);
      }
    }
  };

  private readonly onMouseUp = (e: MouseEvent): void => {
    if (e.button === 0) {
      this.mouseLeftDown = false;
    }
  };

  private readonly onWheel = (e: WheelEvent): void => {
    if (!this.gameplayActive || !this.pointerLocked || this.uiOverlayOpen || this.spectating) return;
    if (Math.abs(e.deltaY) < 4) return;
    const slots = this.availableSlots;
    if (slots.length <= 1) return;
    const dir = e.deltaY > 0 ? 1 : -1;
    const currentIdx = slots.indexOf(this.activeSlot);
    let nextIdx: number;
    if (currentIdx >= 0) {
      nextIdx = (currentIdx + dir + slots.length) % slots.length;
    } else if (dir > 0) {
      const higher = slots.findIndex((s) => s > this.activeSlot);
      nextIdx = higher >= 0 ? higher : 0;
    } else {
      let lower = -1;
      for (let i = slots.length - 1; i >= 0; i--) {
        if (slots[i] < this.activeSlot) {
          lower = i;
          break;
        }
      }
      nextIdx = lower >= 0 ? lower : slots.length - 1;
    }
    this.requestSlotSwitch(slots[nextIdx]);
  };

  private readonly onContextMenu = (e: MouseEvent): void => {
    if (this.gameplayActive) {
      e.preventDefault();
    }
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    // Never intercept typing when focused in inputs/chat or while in Lobby
    if (!this.gameplayActive) return;
    if (isEditableElement(document.activeElement)) {
      if (e.code === 'Escape') {
        this.callbacks.onEscape?.();
      }
      return;
    }

    // Scoreboard (Tab) works in game unless an overlay modal is open
    if (e.code === 'Tab' && !this.uiOverlayOpen) {
      e.preventDefault();
      if (!this.scoreboardOpen) {
        this.scoreboardOpen = true;
        this.callbacks.onScoreboardToggle?.(true);
      }
      return;
    }

    // Escape closes active overlays (browser handles Esc -> pointer unlock automatically)
    if (e.code === 'Escape' && !this.pointerLocked) {
      e.preventDefault();
      this.callbacks.onEscape?.();
      return;
    }

    // Loadout / buy quick menu (B): only release inputs & exit Pointer Lock if menu actually opened
    if (e.code === 'KeyB' && !e.repeat) {
      e.preventDefault();
      const opened = this.callbacks.onToggleLoadout?.();
      if (opened === true) {
        this.releaseAllInputs();
        if (this.pointerLocked) {
          this.exitPointerLock();
        }
      }
      return;
    }

    // Open in-game chat (T or Enter) when no overlay is open
    if ((e.code === 'KeyT' || e.code === 'Enter') && !this.uiOverlayOpen && !e.repeat) {
      e.preventDefault();
      this.releaseAllInputs();
      if (this.pointerLocked) {
        this.exitPointerLock();
      }
      this.callbacks.onOpenChat?.();
      return;
    }

    // Radio menu toggle (Z) when no modal overlay is open and not spectating
    if (e.code === 'KeyZ' && !this.uiOverlayOpen && !e.repeat) {
      if (this.spectating) return;
      e.preventDefault();
      this.callbacks.onRadioToggle?.();
      return;
    }

    // Intercept Digit1..Digit7 when tactical radio menu is open (do NOT switch weapon!)
    if (this.radioMenuOpen && !this.uiOverlayOpen && !e.repeat) {
      const radioIdx = this.digitCodeToSlot(e.code);
      if (radioIdx !== null) {
        e.preventDefault();
        this.callbacks.onRadioShortcut?.(radioIdx - 1);
        return;
      }
    }

    // Spectate target switch via Space when spectating
    if (this.spectating && !this.uiOverlayOpen && e.code === 'Space' && !e.repeat) {
      e.preventDefault();
      this.callbacks.onSpectateStep?.('next');
      return;
    }

    // Only capture movement & combat keys when actively controlling the character
    if (!this.pointerLocked || this.uiOverlayOpen) return;

    if (
      e.code === 'Space' ||
      e.code === 'KeyW' ||
      e.code === 'KeyA' ||
      e.code === 'KeyS' ||
      e.code === 'KeyD' ||
      e.code === 'KeyE' ||
      e.code === 'KeyF' ||
      e.code === 'ControlLeft' ||
      e.code === 'ControlRight'
    ) {
      e.preventDefault();
    }

    this.keys.add(e.code);

    if (e.repeat) return;

    switch (e.code) {
      case 'KeyR':
        this.bufferedReload = true;
        this.setScoped(false);
        break;
      case 'KeyF':
        this.bufferedInspect = true;
        this.callbacks.onInspectTriggered?.();
        break;
      case 'Digit1':
        this.requestSlotSwitch(1);
        break;
      case 'Digit2':
        this.requestSlotSwitch(2);
        break;
      case 'Digit3':
        this.requestSlotSwitch(3);
        break;
      case 'Digit4':
        this.requestSlotSwitch(4);
        break;
      case 'Digit5':
        this.requestSlotSwitch(5);
        break;
      case 'Digit6':
        this.requestSlotSwitch(6);
        break;
      case 'Digit7':
        this.requestSlotSwitch(7);
        break;
      case 'KeyQ':
        this.requestSlotSwitch(this.previousSlot);
        break;
    }
  };

  private digitCodeToSlot(code: string): WeaponSlot | null {
    switch (code) {
      case 'Digit1':
        return 1;
      case 'Digit2':
        return 2;
      case 'Digit3':
        return 3;
      case 'Digit4':
        return 4;
      case 'Digit5':
        return 5;
      case 'Digit6':
        return 6;
      case 'Digit7':
        return 7;
      default:
        return null;
    }
  }

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);

    if (e.code === 'Tab' && this.scoreboardOpen) {
      e.preventDefault();
      this.scoreboardOpen = false;
      this.callbacks.onScoreboardToggle?.(false);
    }
  };

  private readonly onWindowBlur = (): void => {
    this.releaseAllInputs();
  };

  private attachListeners(): void {
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    document.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onWindowBlur);
    this.targetEl.addEventListener('wheel', this.onWheel, { passive: true });
    this.targetEl.addEventListener('contextmenu', this.onContextMenu);
  }

  private detachListeners(): void {
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    document.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onWindowBlur);
    this.targetEl.removeEventListener('wheel', this.onWheel);
    this.targetEl.removeEventListener('contextmenu', this.onContextMenu);
  }
}
