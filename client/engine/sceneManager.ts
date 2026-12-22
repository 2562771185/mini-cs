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
 * Detects mobile / coarse-pointer touch devices so DPR (<= 1.5) and shadow maps
 * (PCFShadowMap 1024x1024) scale cleanly while desktop keeps native DPR <= 2.0 + 2048 PCFSoft.
 */
function isMobileTouchDevice(): boolean {
  const dpr = window.devicePixelRatio || 1;
  const coarsePointer =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const touchPoints = typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0;
  const minDim = Math.min(window.innerWidth || 0, window.innerHeight || 0);
  const isNarrowHighDpr = minDim > 0 && minDim <= 520 && dpr > 1.5;
  return coarsePointer || (touchPoints && minDim > 0 && minDim <= 900) || isNarrowHighDpr;
}

function computeTargetPixelRatio(isMobile: boolean): number {
  const dpr = window.devicePixelRatio || 1;
  return Math.min(dpr, isMobile ? 1.5 : 2);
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
  private readonly seenPlayerIds = new Set<string>();
  private readonly isMobileDevice: boolean;

  private resizeObserver: ResizeObserver | null = null;
  private readonly onWindowResize: () => void;
  private readonly onOrientationChange: () => void;
  private orientationResizeTimer: ReturnType<typeof setTimeout> | null = null;
  private warmupTimer: ReturnType<typeof setTimeout> | null = null;

  private builtMap: BuiltMap | null = null;
  private currentMap: MapDef | null = null;

  // Tracked viewport dimensions to skip redundant no-op resize buffer reallocations
  private lastWidth = 0;
  private lastHeight = 0;
  private lastPixelRatio = 0;

  // Reusable scratch vectors to eliminate per-shot heap allocations
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpBarrelPos = new THREE.Vector3();
  private readonly tmpShotOrigin: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly tmpInferredNormal: Vec3 = { x: 0, y: 0, z: 0 };

  // Camera state
  private currentEyeHeight = EYE_HEIGHT;
  private currentFov = DEFAULT_FOV;
  private shakeIntensity = 0;
  private shakePhase = 0;
  private lastDt = 1 / 60;
  private disposed = false;

  constructor(container: HTMLElement) {
    this.container = container;
    this.isMobileDevice = isMobileTouchDevice();

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    const initialPixelRatio = computeTargetPixelRatio(this.isMobileDevice);
    this.renderer.setPixelRatio(initialPixelRatio);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = this.isMobileDevice
      ? THREE.PCFShadowMap
      : THREE.PCFSoftShadowMap;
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

    this.lastWidth = width;
    this.lastHeight = height;
    this.lastPixelRatio = initialPixelRatio;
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
    const built = buildMap(map, maxAnisotropy, {
      shadowMapSize: this.isMobileDevice ? 1024 : 2048,
    });
    this.builtMap = built;
    this.currentMap = map;

    this.scene.add(built.group);
    this.scene.fog = built.fog;
    this.scene.background = built.backgroundColor;

    this.viewmodel.syncMapLighting(map.sunColor, map.ambientColor);
    this.scheduleWarmup();
  }

  /** Pre-build first-person weapon meshes (hidden) so weapon switches incur zero runtime hitch. */
  preloadWeapons(weaponIds?: readonly WeaponId[]): void {
    if (this.disposed) return;
    this.viewmodel.preloadWeapons(weaponIds);
  }

  /** Optional direct camera position setter for smoke overdraw culling (updateLocalCamera already calls this). */
  setCameraPosition(pos: Vec3): void {
    if (this.disposed) return;
    this.effects.setCameraPosition(pos.x, pos.y, pos.z);
  }

  /** Deferred non-blocking shader & weapon warmup after map load (never blocks first frame). */
  private scheduleWarmup(): void {
    if (this.warmupTimer !== null) {
      clearTimeout(this.warmupTimer);
    }
    this.warmupTimer = setTimeout(() => {
      this.warmupTimer = null;
      if (this.disposed) return;
      try {
        this.viewmodel.preloadWeapons();
        this.renderer.compile(this.scene, this.camera);
        this.renderer.compile(this.viewmodel.scene, this.viewmodel.camera);
      } catch {
        // Ignore shader compile errors in restricted headless environments
      }
    }, 16);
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
    this.effects.setCameraPosition(
      this.camera.position.x,
      this.camera.position.y,
      this.camera.position.z,
    );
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

  /**
   * Sync interpolated remote players, creating/updating/removing articulated character meshes.
   * When `hiddenPlayerId` is provided (e.g. active first-person spectate target), that mesh is
   * hidden via `visible = false` rather than disposed/rebuilt on spectate target switches.
   */
  syncRemotePlayers(
    players: InterpolatedPlayerRenderState[],
    localTeam: Team,
    mode: GameMode,
    dt: number,
    hiddenPlayerId?: string | null,
  ): void {
    if (this.disposed) return;

    this.seenPlayerIds.clear();
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (p.team === 'spec') continue;
      this.seenPlayerIds.add(p.id);

      let visual = this.remotePlayers.get(p.id);
      if (!visual) {
        visual = new RemotePlayerMesh(p.id, p.team);
        this.remotePlayers.set(p.id, visual);
        this.playersGroup.add(visual.root);
      }

      if (hiddenPlayerId && p.id === hiddenPlayerId) {
        visual.root.visible = false;
        continue;
      }

      visual.root.visible = true;
      visual.update(p, localTeam, mode, dt);
    }

    // Remove disconnected or now-spectating players
    for (const [id, visual] of this.remotePlayers.entries()) {
      if (!this.seenPlayerIds.has(id)) {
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
      // Offset tracer origin cleanly to bottom-right barrel position in world space (zero allocations)
      this.tmpRight.set(1, 0, 0).applyQuaternion(this.camera.quaternion);
      this.tmpUp.set(0, 1, 0).applyQuaternion(this.camera.quaternion);
      this.tmpForward.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
      this.tmpBarrelPos
        .copy(this.camera.position)
        .addScaledVector(this.tmpRight, 0.19)
        .addScaledVector(this.tmpUp, -0.14)
        .addScaledVector(this.tmpForward, 0.55);
      this.tmpShotOrigin.x = this.tmpBarrelPos.x;
      this.tmpShotOrigin.y = this.tmpBarrelPos.y;
      this.tmpShotOrigin.z = this.tmpBarrelPos.z;
      effectiveOrigin = this.tmpShotOrigin;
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

  /** Resize renderer, pixel ratio, and both cameras cleanly when bounds or DPR actually change. */
  resize(): void {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth || window.innerWidth);
    const height = Math.max(1, this.container.clientHeight || window.innerHeight);
    const pixelRatio = computeTargetPixelRatio(isMobileTouchDevice());

    if (
      width === this.lastWidth &&
      height === this.lastHeight &&
      pixelRatio === this.lastPixelRatio
    ) {
      return;
    }

    this.lastWidth = width;
    this.lastHeight = height;
    this.lastPixelRatio = pixelRatio;

    const aspect = width / height;
    this.renderer.setPixelRatio(pixelRatio);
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
    if (this.warmupTimer !== null) {
      clearTimeout(this.warmupTimer);
      this.warmupTimer = null;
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
    let bestNx = 0;
    let bestNy = 0;
    let bestNz = 0;
    let found = false;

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

      const eMinX = Math.abs(point.x - b.min.x);
      if (eMinX < bestErr && -dx >= -0.01) {
        bestErr = eMinX;
        bestNx = -1;
        bestNy = 0;
        bestNz = 0;
        found = true;
      }
      const eMaxX = Math.abs(point.x - b.max.x);
      if (eMaxX < bestErr && dx >= -0.01) {
        bestErr = eMaxX;
        bestNx = 1;
        bestNy = 0;
        bestNz = 0;
        found = true;
      }
      const eMinY = Math.abs(point.y - b.min.y);
      if (eMinY < bestErr && -dy >= -0.01) {
        bestErr = eMinY;
        bestNx = 0;
        bestNy = -1;
        bestNz = 0;
        found = true;
      }
      const eMaxY = Math.abs(point.y - b.max.y);
      if (eMaxY < bestErr && dy >= -0.01) {
        bestErr = eMaxY;
        bestNx = 0;
        bestNy = 1;
        bestNz = 0;
        found = true;
      }
      const eMinZ = Math.abs(point.z - b.min.z);
      if (eMinZ < bestErr && -dz >= -0.01) {
        bestErr = eMinZ;
        bestNx = 0;
        bestNy = 0;
        bestNz = -1;
        found = true;
      }
      const eMaxZ = Math.abs(point.z - b.max.z);
      if (eMaxZ < bestErr && dz >= -0.01) {
        bestErr = eMaxZ;
        bestNx = 0;
        bestNy = 0;
        bestNz = 1;
        found = true;
      }
    }

    if (!found) return undefined;
    this.tmpInferredNormal.x = bestNx;
    this.tmpInferredNormal.y = bestNy;
    this.tmpInferredNormal.z = bestNz;
    return this.tmpInferredNormal;
  }
}
