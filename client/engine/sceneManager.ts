import * as THREE from 'three';
import type { MapDef, Vec3 } from '../../shared/maps';
import { clampPitch, EYE_CROUCH_HEIGHT, EYE_HEIGHT } from '../../shared/physics';
import type { BombSnapshot, GameMode, GrenadeSnapshot, SmokeSnapshot, Team } from '../../shared/protocol';
import { DEFAULT_FOV, type WeaponId } from '../../shared/weapons';
import { EffectsManager } from './effects';
import { buildMap, type BuiltMap } from './mapBuilder';
import { RemotePlayerMesh, type InterpolatedPlayerRenderState } from './playerMesh';
import { ViewmodelController } from './viewmodel';

export type { InterpolatedPlayerRenderState } from './playerMesh';
export type ShotHitType = 'none' | 'world' | 'body' | 'head';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Caps WebGL pixel ratio at 1.5 on coarse-pointer / touch mobile devices and narrow
 * high-DPR viewports for steady landscape framerates, while preserving 2 on desktop.
 */
function computeTargetPixelRatio(): number {
  const dpr = window.devicePixelRatio || 1;
  const coarsePointer =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const touchPoints = typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0;
  const minDim = Math.min(window.innerWidth || 0, window.innerHeight || 0);
  const isNarrowHighDpr = minDim > 0 && minDim <= 520 && dpr > 1.5;
  const isMobileTouch =
    coarsePointer || (touchPoints && minDim > 0 && minDim <= 900) || isNarrowHighDpr;
  return Math.min(dpr, isMobileTouch ? 1.5 : 2);
}

/**
 * Main Three.js 3D rendering coordinator for Mini-CS LAN.
 * Owns WebGLRenderer (ACESFilmic + PCFSoftShadowMap), world Scene, PerspectiveCamera
 * (matching shared/physics.ts YXZ convention), MapBuilder, RemotePlayerMeshes,
 * EffectsManager, and wall-clip-free first-person ViewmodelController.
 */
export class SceneManager {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly viewmodel: ViewmodelController;
  private readonly effects: EffectsManager;
  private readonly playersGroup: THREE.Group;
  private readonly remotePlayers = new Map<string, RemotePlayerMesh>();

  private resizeObserver: ResizeObserver | null = null;
  private readonly onWindowResize: () => void;
  private readonly onOrientationChange: () => void;
  private orientationResizeTimer: ReturnType<typeof setTimeout> | null = null;

  private builtMap: BuiltMap | null = null;
  private currentMap: MapDef | null = null;

  // Camera state
  private currentEyeHeight = EYE_HEIGHT;
  private currentFov = DEFAULT_FOV;
  private shakeIntensity = 0;
  private shakePhase = 0;
  private lastDt = 1 / 60;
  private disposed = false;

  constructor(container: HTMLElement) {
    this.container = container;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(computeTargetPixelRatio());
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.autoClear = false;

    const canvas = this.renderer.domElement;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.touchAction = 'none';
    this.container.appendChild(canvas);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#202630');

    const width = Math.max(1, container.clientWidth || window.innerWidth);
    const height = Math.max(1, container.clientHeight || window.innerHeight);

    this.camera = new THREE.PerspectiveCamera(DEFAULT_FOV, width / height, 0.08, 400);
    // Exact yaw/pitch convention from shared/physics.ts (#3):
    // rotation.order = 'YXZ', rotation.y = yaw, rotation.x = pitch, rotation.z = 0
    this.camera.rotation.order = 'YXZ';

    this.viewmodel = new ViewmodelController(width / height);
    this.effects = new EffectsManager();
    this.scene.add(this.effects.group);

    this.playersGroup = new THREE.Group();
    this.playersGroup.name = 'remote_players';
    this.scene.add(this.playersGroup);

    this.renderer.setSize(width, height, false);

    this.onWindowResize = () => this.resize();
    this.onOrientationChange = () => {
      this.resize();
      if (this.orientationResizeTimer !== null) {
        clearTimeout(this.orientationResizeTimer);
      }
      this.orientationResizeTimer = setTimeout(() => {
        this.orientationResizeTimer = null;
        this.resize();
      }, 140);
    };
    window.addEventListener('resize', this.onWindowResize);
    window.addEventListener('orientationchange', this.onOrientationChange);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(this.container);
    }
  }

  /** Build and mount a new map, cleanly disposing any previous map geometry and transient VFX. */
  loadMap(map: MapDef): void {
    if (this.disposed) return;

    if (this.builtMap) {
      this.scene.remove(this.builtMap.group);
      this.builtMap.dispose();
      this.builtMap = null;
    }

    this.effects.clearAll();

    const maxAnisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    const built = buildMap(map, maxAnisotropy);
    this.builtMap = built;
    this.currentMap = map;

    this.scene.add(built.group);
    this.scene.fog = built.fog;
    this.scene.background = built.backgroundColor;

    this.viewmodel.syncMapLighting(map.sunColor, map.ambientColor);
  }

  /**
   * Update local FPS camera.
   * `pos` is the player's world feet position (`PlayerPhysicsState.{x,y,z}`);
   * smooth crouch eye height (`EYE_HEIGHT` <-> `EYE_CROUCH_HEIGHT`), scope FOV,
   * and screen shake are applied automatically.
   */
  updateLocalCamera(
    pos: Vec3,
    yaw: number,
    pitch: number,
    crouched: boolean,
    scoped: boolean,
    scopeFov = 25,
    dt?: number,
  ): void {
    if (this.disposed) return;

    const stepDt = clamp(dt ?? this.lastDt, 0.001, 0.1);

    // Smooth crouch eye-height transition
    const targetEye = crouched ? EYE_CROUCH_HEIGHT : EYE_HEIGHT;
    this.currentEyeHeight += (targetEye - this.currentEyeHeight) * (1 - Math.exp(-18 * stepDt));

    // Smooth scope FOV transition
    const targetFov = scoped ? scopeFov : DEFAULT_FOV;
    if (Math.abs(targetFov - this.currentFov) > 0.05) {
      this.currentFov += (targetFov - this.currentFov) * (1 - Math.exp(-24 * stepDt));
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    } else if (this.currentFov !== targetFov) {
      this.currentFov = targetFov;
      this.camera.fov = targetFov;
      this.camera.updateProjectionMatrix();
    }

    // Damped high-frequency screen shake
    let shakePitch = 0;
    let shakeYaw = 0;
    let shakeRoll = 0;
    if (this.shakeIntensity > 0.0005) {
      this.shakePhase += stepDt * 58;
      const amp = this.shakeIntensity;
      shakePitch = Math.sin(this.shakePhase * 1.17) * amp * 0.032;
      shakeYaw = Math.cos(this.shakePhase * 0.93) * amp * 0.024;
      shakeRoll = Math.sin(this.shakePhase * 1.41) * amp * 0.038;
      this.shakeIntensity *= Math.exp(-10 * stepDt);
      if (this.shakeIntensity < 0.0005) this.shakeIntensity = 0;
    }

    this.camera.position.set(pos.x, pos.y + this.currentEyeHeight, pos.z);
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.y = yaw + shakeYaw;
    this.camera.rotation.x = clampPitch(pitch + shakePitch);
    this.camera.rotation.z = shakeRoll;
  }

  /** Update first-person weapon viewmodel state & animations (auto-hides when scoped or dead). */
  updateViewmodel(
    weaponId: WeaponId,
    team: Team,
    speed: number,
    grounded: boolean,
    scoped: boolean,
    reloading: boolean,
    reloadProgress: number,
    alive: boolean,
    dt: number,
  ): void {
    if (this.disposed) return;
    this.viewmodel.update(weaponId, team, speed, grounded, scoped, reloading, reloadProgress, alive, dt);
  }

  /** Trigger local viewmodel recoil kickback, muzzle flash, knife slash, or grenade throw animation. */
  triggerLocalFire(weaponId: WeaponId): void {
    if (this.disposed) return;
    this.viewmodel.triggerFire(weaponId);
  }

  /** Trigger smooth CS-style 2.1s first-person weapon inspect showcase animation. */
  triggerInspect(): void {
    if (this.disposed) return;
    this.viewmodel.triggerInspect();
  }

  /** Sync interpolated remote players, creating/updating/removing articulated character meshes. */
  syncRemotePlayers(
    players: InterpolatedPlayerRenderState[],
    localTeam: Team,
    mode: GameMode,
    dt: number,
  ): void {
    if (this.disposed) return;

    const seenIds = new Set<string>();
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (p.team === 'spec') continue;
      seenIds.add(p.id);

      let visual = this.remotePlayers.get(p.id);
      if (!visual) {
        visual = new RemotePlayerMesh(p.id, p.team);
        this.remotePlayers.set(p.id, visual);
        this.playersGroup.add(visual.root);
      }

      visual.update(p, localTeam, mode, dt);
    }

    // Remove disconnected or now-spectating players
    for (const [id, visual] of this.remotePlayers.entries()) {
      if (!seenIds.has(id)) {
        this.playersGroup.remove(visual.root);
        visual.dispose();
        this.remotePlayers.delete(id);
      }
    }
  }

  /** Sync flying 3D grenade meshes & smoke motion trails. */
  syncGrenades(grenades: GrenadeSnapshot[]): void {
    if (this.disposed) return;
    this.effects.syncGrenades(grenades, this.lastDt);
  }

  /** Sync active multi-layer volumetric smoke clouds (`SmokeSnapshot[]`). */
  syncSmokes(smokes: SmokeSnapshot[]): void {
    if (this.disposed) return;
    this.effects.syncSmokes(smokes);
  }

  /** Sync 3D dropped/planted/defused ground C4 bomb mesh and blinking LED indicator. */
  syncBomb(bomb: BombSnapshot | null): void {
    if (this.disposed) return;
    this.effects.syncBomb(bomb);
  }

  /** Spawn tracer streak, impact bullet-hole decal (with normal recovery), and spark/hit particles. */
  spawnShotEffect(
    origin: Vec3,
    hitPoint: Vec3,
    hitNormal: Vec3 | undefined,
    hitType: ShotHitType,
    weaponId: WeaponId,
    isLocalShooter: boolean,
  ): void {
    if (this.disposed) return;

    let effectiveOrigin = origin;
    if (
      isLocalShooter &&
      weaponId !== 'knife' &&
      weaponId !== 'he' &&
      weaponId !== 'flash' &&
      weaponId !== 'smoke' &&
      weaponId !== 'c4'
    ) {
      // Offset tracer origin cleanly to bottom-right barrel position in world space
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
      const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
      const barrelPos = this.camera.position
        .clone()
        .addScaledVector(right, 0.19)
        .addScaledVector(up, -0.14)
        .addScaledVector(forward, 0.55);
      effectiveOrigin = { x: barrelPos.x, y: barrelPos.y, z: barrelPos.z };
    }

    let resolvedNormal = hitNormal;
    if (!resolvedNormal && hitType === 'world' && this.currentMap) {
      resolvedNormal = this.inferWorldBoxNormal(hitPoint, origin, this.currentMap);
    }

    this.effects.spawnShotEffect(effectiveOrigin, hitPoint, resolvedNormal, hitType, weaponId);
  }

  /** Spawn HE fireball/shockwave/debris explosion or Flashbang crisp burst VFX. */
  spawnExplosion(pos: Vec3, kind: 'he' | 'flash'): void {
    if (this.disposed) return;
    this.effects.spawnExplosion(pos, kind);
  }

  /** Spawn massive C4 bomb detonation fireball, shockwave ring & smoke plume VFX. */
  spawnC4Explosion(pos: Vec3): void {
    if (this.disposed) return;
    this.effects.spawnC4Explosion(pos);
  }

  /** Trigger brief red/white damage hit flash on a remote player character mesh. */
  triggerPlayerHitFlash(playerId: string): void {
    if (this.disposed) return;
    this.remotePlayers.get(playerId)?.triggerHitFlash();
  }

  /** Optional helper to flash a remote shooter's 3D world weapon muzzle on shot events. */
  triggerRemoteMuzzleFlash(playerId: string, weaponId: WeaponId): void {
    if (this.disposed) return;
    this.remotePlayers.get(playerId)?.triggerMuzzleFlash(weaponId);
  }

  /** Add damped camera shake (e.g. from nearby HE explosions, damage taken, or heavy recoil). */
  addScreenShake(amount: number): void {
    if (this.disposed || !Number.isFinite(amount) || amount <= 0) return;
    this.shakeIntensity = Math.min(1.0, this.shakeIntensity + amount);
  }

  /**
   * Clear all transient match entities & VFX (remote players, grenades, tracers, decals,
   * explosions, screen shake, scope FOV) when leaving a room or restarting a match cleanly.
   */
  clearMatchEntities(): void {
    if (this.disposed) return;

    this.effects.clearAll();

    for (const visual of this.remotePlayers.values()) {
      this.playersGroup.remove(visual.root);
      visual.dispose();
    }
    this.remotePlayers.clear();

    this.viewmodel.resetTransientState();
    this.shakeIntensity = 0;
    this.shakePhase = 0;
    this.currentEyeHeight = EYE_HEIGHT;
    if (this.currentFov !== DEFAULT_FOV) {
      this.currentFov = DEFAULT_FOV;
      this.camera.fov = DEFAULT_FOV;
      this.camera.updateProjectionMatrix();
    }
  }

  /** Step VFX and render main 3D world + wall-clip-free first-person viewmodel pass. */
  render(dt: number): void {
    if (this.disposed) return;

    this.lastDt = clamp(dt, 0.001, 0.1);
    this.effects.update(this.lastDt);

    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);

    if (this.viewmodel.isVisible()) {
      this.renderer.clearDepth();
      this.renderer.render(this.viewmodel.scene, this.viewmodel.camera);
    }
  }

  /** Resize renderer, pixel ratio, and both cameras cleanly to container bounds. */
  resize(): void {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth || window.innerWidth);
    const height = Math.max(1, this.container.clientHeight || window.innerHeight);
    const aspect = width / height;

    this.renderer.setPixelRatio(computeTargetPixelRatio());
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.viewmodel.setAspect(aspect);
    this.renderer.setSize(width, height, false);
  }

  /** Dispose WebGL resources, observers, map, players, viewmodel, and effects. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    window.removeEventListener('resize', this.onWindowResize);
    window.removeEventListener('orientationchange', this.onOrientationChange);
    if (this.orientationResizeTimer !== null) {
      clearTimeout(this.orientationResizeTimer);
      this.orientationResizeTimer = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    if (this.builtMap) {
      this.scene.remove(this.builtMap.group);
      this.builtMap.dispose();
      this.builtMap = null;
    }

    for (const visual of this.remotePlayers.values()) {
      this.playersGroup.remove(visual.root);
      visual.dispose();
    }
    this.remotePlayers.clear();

    this.effects.dispose();
    this.viewmodel.dispose();
    this.renderer.dispose();

    const dom = this.renderer.domElement;
    if (dom.parentElement === this.container) {
      this.container.removeChild(dom);
    }
  }

  /**
   * Infers the exact axis-aligned face normal when a shot event hits a map box
   * without an explicit normal vector so bullet decals lie flush on walls/floors/crates.
   */
  private inferWorldBoxNormal(point: Vec3, origin: Vec3, map: MapDef): Vec3 | undefined {
    const tol = 0.06;
    const dx = origin.x - point.x;
    const dy = origin.y - point.y;
    const dz = origin.z - point.z;

    let bestErr = tol;
    let bestNormal: Vec3 | undefined;

    for (let i = 0; i < map.boxes.length; i++) {
      const b = map.boxes[i];
      if (
        point.x < b.min.x - tol ||
        point.x > b.max.x + tol ||
        point.y < b.min.y - tol ||
        point.y > b.max.y + tol ||
        point.z < b.min.z - tol ||
        point.z > b.max.z + tol
      ) {
        continue;
      }

      const candidates: Array<{ err: number; n: Vec3; dot: number }> = [
        { err: Math.abs(point.x - b.min.x), n: { x: -1, y: 0, z: 0 }, dot: -dx },
        { err: Math.abs(point.x - b.max.x), n: { x: 1, y: 0, z: 0 }, dot: dx },
        { err: Math.abs(point.y - b.min.y), n: { x: 0, y: -1, z: 0 }, dot: -dy },
        { err: Math.abs(point.y - b.max.y), n: { x: 0, y: 1, z: 0 }, dot: dy },
        { err: Math.abs(point.z - b.min.z), n: { x: 0, y: 0, z: -1 }, dot: -dz },
        { err: Math.abs(point.z - b.max.z), n: { x: 0, y: 0, z: 1 }, dot: dz },
      ];

      for (let c = 0; c < candidates.length; c++) {
        const cand = candidates[c];
        if (cand.err < bestErr && cand.dot >= -0.01) {
          bestErr = cand.err;
          bestNormal = cand.n;
        }
      }
    }

    return bestNormal;
  }
}
