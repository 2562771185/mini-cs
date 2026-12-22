import { TOUCH_RAD_PER_PIXEL } from './controls';

const DEG_TO_RAD = Math.PI / 180;
const MIN_SENSITIVITY = 0.1;
const MAX_SENSITIVITY = 5.0;
/** Target ratio: physical phone rotation (rad) -> in-game aim angle (rad) at sensitivity = 1. */
const GYRO_TO_AIM_GAIN = 1.5;

export interface GyroOptions {
  sensitivity?: number;
  /** Ignore tiny sensor jitter smaller than this angular step (degrees). */
  deadzoneDeg?: number;
  /** Cap single-sample angular jump to guard against sensor glitches (degrees). */
  maxStepDeg?: number;
}

export interface GyroDelta {
  dx: number;
  dy: number;
}

interface DeviceOrientationEventWithPermission {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function wrapAngleRad(delta: number): number {
  const twoPi = Math.PI * 2;
  let wrapped = (((delta + Math.PI) % twoPi) + twoPi) % twoPi - Math.PI;
  if (wrapped <= -Math.PI) wrapped += twoPi;
  return wrapped;
}

function normalizeScreenAngle(rawAngle: number): number {
  const mod = ((Math.round(rawAngle) % 360) + 360) % 360;
  if (mod >= 45 && mod < 135) return 90;
  if (mod >= 135 && mod < 225) return 180;
  if (mod >= 225 && mod < 315) return 270;
  return 0;
}

function readCurrentScreenAngle(): number {
  if (typeof window === 'undefined') return 0;
  const screenObj = window.screen as Screen & { orientation?: { angle?: number } };
  if (screenObj?.orientation && typeof screenObj.orientation.angle === 'number') {
    return normalizeScreenAngle(screenObj.orientation.angle);
  }
  const legacyAngle = (window as Window & { orientation?: number }).orientation;
  if (typeof legacyAngle === 'number') {
    return normalizeScreenAngle(legacyAngle);
  }
  return 0;
}

/**
 * Projects the device rear-camera forward axis (0, 0, -1) through the W3C
 * intrinsic Z-X'-Y'' rotation matrix Rz(alpha) * Rx(beta) * Ry(gamma) into world ENU space.
 *
 * Computing spherical (yaw, pitch) directly from the 3D camera direction vector guarantees:
 * - Identical intuitive left/right & up/down aim directions across portrait (0/180)
 *   and both landscape orientations (+90 and -90/270).
 * - Complete immunity to W3C DeviceOrientation Euler gimbal flips at gamma = +/-90 deg
 *   and compass wrap jumps at alpha = 0/360 deg.
 */
function computeCameraWorldAngles(
  alphaDeg: number,
  betaDeg: number,
  gammaDeg: number,
): { worldYaw: number; worldPitch: number; wz: number } {
  const a = alphaDeg * DEG_TO_RAD;
  const b = betaDeg * DEG_TO_RAD;
  const g = gammaDeg * DEG_TO_RAD;

  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const cb = Math.cos(b);
  const sb = Math.sin(b);
  const cg = Math.cos(g);
  const sg = Math.sin(g);

  // Rz(a) * Rx(b) * Ry(g) * (0, 0, -1)
  const wx = -ca * sg - sa * sb * cg;
  const wy = -sa * sg + ca * sb * cg;
  const wz = -cb * cg;

  // worldYaw: 0 = +Y (North), positive = turning LEFT (-X West), negative = turning RIGHT (+X East)
  const worldYaw = Math.atan2(-wx, wy);
  // worldPitch: positive = camera aiming UP (+Z sky), negative = aiming DOWN (-Z ground)
  const worldPitch = Math.asin(clamp(wz, -1, 1));

  return { worldYaw, worldPitch, wz };
}

/**
 * Mobile gyroscope micro-aim controller built on `DeviceOrientationEvent`.
 * Handles iOS 13+ permission prompts, screen orientation transitions (0/90/180/270),
 * wrap-seam filtering, jitter deadzone, and spike clamping, emitting pixel-equivalent
 * `(dx, dy)` deltas ready for `ControlsManager.addTouchLook(dx, dy)`.
 */
export class GyroAimController {
  private readonly onLookDelta: (dx: number, dy: number) => void;
  private sensitivity: number;
  private readonly deadzoneRad: number;
  private readonly maxStepRad: number;

  private enabled = false;
  private disposed = false;
  private lastWorldYaw: number | null = null;
  private lastWorldPitch: number | null = null;
  private lastScreenAngle: number | null = null;

  constructor(onLookDelta: (dx: number, dy: number) => void, options: GyroOptions = {}) {
    this.onLookDelta = onLookDelta;
    this.sensitivity = clamp(
      options.sensitivity ?? 1.0,
      MIN_SENSITIVITY,
      MAX_SENSITIVITY,
    );
    this.deadzoneRad = Math.max(0, (options.deadzoneDeg ?? 0.12) * DEG_TO_RAD);
    this.maxStepRad = Math.max(5, options.maxStepDeg ?? 22) * DEG_TO_RAD;
  }

  isSupported(): boolean {
    return typeof window !== 'undefined' && 'DeviceOrientationEvent' in window;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setSensitivity(sens: number): void {
    if (!Number.isFinite(sens)) return;
    this.sensitivity = clamp(sens, MIN_SENSITIVITY, MAX_SENSITIVITY);
  }

  getSensitivity(): number {
    return this.sensitivity;
  }

  /** Reset internal orientation anchor so the next sensor sample produces zero jump. */
  resetAnchor(): void {
    this.lastWorldYaw = null;
    this.lastWorldPitch = null;
    this.lastScreenAngle = null;
  }

  /**
   * Request iOS 13+ sensor permission if required and start listening to orientation updates.
   * Safely resolves `false` on unsupported/desktop browsers without throwing.
   */
  async enable(): Promise<boolean> {
    if (this.disposed) return false;
    if (this.enabled) return true;
    if (!this.isSupported()) return false;

    try {
      const ctor = (
        window as Window & {
          DeviceOrientationEvent?: DeviceOrientationEventWithPermission;
        }
      ).DeviceOrientationEvent;
      if (ctor && typeof ctor.requestPermission === 'function') {
        const perm = await ctor.requestPermission();
        if (perm !== 'granted') {
          return false;
        }
      }
    } catch {
      return false;
    }

    if (this.disposed) return false;
    this.resetAnchor();
    this.enabled = true;
    window.addEventListener('deviceorientation', this.handleDeviceOrientation);
    window.addEventListener('orientationchange', this.handleOrientationChange);
    return true;
  }

  disable(): void {
    if (!this.enabled) return;
    this.enabled = false;
    this.resetAnchor();
    if (typeof window !== 'undefined') {
      window.removeEventListener('deviceorientation', this.handleDeviceOrientation);
      window.removeEventListener('orientationchange', this.handleOrientationChange);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disable();
  }

  /**
   * Pure orientation sample processor (also used directly by unit tests).
   * Returns `{ dx, dy }` pixel-equivalent look delta or `null` when anchoring/filtered.
   */
  processOrientation(
    alpha: number | null,
    beta: number | null,
    gamma: number | null,
    screenAngle = readCurrentScreenAngle(),
  ): GyroDelta | null {
    if (
      alpha === null ||
      beta === null ||
      gamma === null ||
      !Number.isFinite(alpha) ||
      !Number.isFinite(beta) ||
      !Number.isFinite(gamma)
    ) {
      return null;
    }

    const normalizedScreen = normalizeScreenAngle(screenAngle);
    const { worldYaw, worldPitch, wz } = computeCameraWorldAngles(alpha, beta, gamma);

    if (
      this.lastWorldYaw === null ||
      this.lastWorldPitch === null ||
      this.lastScreenAngle !== normalizedScreen
    ) {
      this.lastWorldYaw = worldYaw;
      this.lastWorldPitch = worldPitch;
      this.lastScreenAngle = normalizedScreen;
      return null;
    }

    let dYaw = wrapAngleRad(worldYaw - this.lastWorldYaw);
    let dPitch = worldPitch - this.lastWorldPitch;

    this.lastWorldYaw = worldYaw;
    this.lastWorldPitch = worldPitch;

    // Attenuate yaw near zenith/nadir poles (camera pointing straight up or straight down)
    if (Math.abs(wz) > 0.985) {
      dYaw = 0;
    }

    // Filter sensor micro-jitter deadzone
    if (Math.abs(dYaw) < this.deadzoneRad) dYaw = 0;
    if (Math.abs(dPitch) < this.deadzoneRad) dPitch = 0;

    if (dYaw === 0 && dPitch === 0) {
      return null;
    }

    // Guard against sudden sensor spikes
    dYaw = clamp(dYaw, -this.maxStepRad, this.maxStepRad);
    dPitch = clamp(dPitch, -this.maxStepRad, this.maxStepRad);

    // Map physical radians -> pixel deltas compatible with ControlsManager.addTouchLook(dx, dy):
    // addTouchLook does: yaw -= dx * sens * TOUCH_RAD_PER_PIXEL; pitch -= dy * sens * TOUCH_RAD_PER_PIXEL
    // Turning phone right gives dYaw < 0 -> dx > 0 -> yaw decreases (turns right).
    // Tilting camera up gives dPitch > 0 -> dy < 0 -> pitch increases (looks up).
    const radToPx = (GYRO_TO_AIM_GAIN / TOUCH_RAD_PER_PIXEL) * this.sensitivity;
    const dx = -dYaw * radToPx;
    const dy = -dPitch * radToPx;

    return { dx, dy };
  }

  private readonly handleOrientationChange = (): void => {
    this.resetAnchor();
  };

  private readonly handleDeviceOrientation = (ev: DeviceOrientationEvent): void => {
    if (!this.enabled) return;
    const delta = this.processOrientation(ev.alpha, ev.beta, ev.gamma);
    if (delta) {
      this.onLookDelta(delta.dx, delta.dy);
    }
  };
}
