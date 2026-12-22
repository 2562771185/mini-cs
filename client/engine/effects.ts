import * as THREE from 'three';
import type { Vec3 } from '../../shared/maps';
import type { BombSnapshot, GrenadeSnapshot, SmokeSnapshot } from '../../shared/protocol';
import type { GrenadeWeaponId, WeaponId } from '../../shared/weapons';
import { createWeaponMesh, disposeObject3D } from './viewmodel';

interface TracerSlot {
  mesh: THREE.Mesh;
  active: boolean;
  age: number;
  lifetime: number;
  baseRadius: number;
  baseLength: number;
}

interface DecalSlot {
  mesh: THREE.Mesh;
  active: boolean;
  age: number;
  lifetime: number;
  baseScale: number;
}

interface ParticleSlot {
  mesh: THREE.Mesh;
  active: boolean;
  vx: number;
  vy: number;
  vz: number;
  gravity: number;
  drag: number;
  age: number;
  lifetime: number;
  startScale: number;
  endScale: number;
}

interface ExplosionSlot {
  group: THREE.Group;
  fireball: THREE.Mesh;
  fireballMat: THREE.MeshBasicMaterial;
  ring: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  active: boolean;
  kind: 'he' | 'flash' | 'c4';
  age: number;
  lifetime: number;
}

interface GrenadeVisualEntry {
  id: string;
  kind: GrenadeWeaponId;
  mesh: THREE.Group;
  trailAccum: number;
  lastPos: THREE.Vector3;
}

interface SmokePuff {
  sprite: THREE.Sprite;
  baseOffset: THREE.Vector3;
  baseScale: number;
  phase: number;
  isCore: boolean;
  fadeStagger: number;
}

interface SmokeCloudEntry {
  id: string;
  group: THREE.Group;
  puffs: SmokePuff[];
  radius: number;
  remainingSec: number;
  maxDurationSec: number;
}

interface WorldBombVisual {
  root: THREE.Group;
  model: THREE.Group;
  ledMesh: THREE.Mesh;
  ledMat: THREE.MeshBasicMaterial;
  haloSprite: THREE.Sprite;
  haloMat: THREE.SpriteMaterial;
  blinkTimer: number;
  blinkOn: boolean;
}

const MAX_TRACERS = 32;
const MAX_DECALS = 64;
const MAX_PARTICLES = 240;
const MAX_EXPLOSIONS = 6;
const UP_VEC = new THREE.Vector3(0, 1, 0);
const Z_VEC = new THREE.Vector3(0, 0, 1);

const SMOKE_TONES = ['#cfd5dc', '#bfc7cf', '#dae0e6', '#b2bbc4'] as const;
const SMOKE_SWIRL_SPEEDS = [0.14, -0.12, 0.17, -0.15] as const;

// Module-level shared material & texture caches (zero runtime material allocation / disposal!)
const sharedBasicMaterialCache = new Map<string, THREE.MeshBasicMaterial>();
let sharedSmokeTexture: THREE.CanvasTexture | null = null;
let sharedSmokeMaterials: THREE.SpriteMaterial[] | null = null;
let sharedC4GlowTexture: THREE.CanvasTexture | null = null;

function getSharedBasicMaterial(
  color: string,
  additive: boolean,
  opacity = 0.9,
): THREE.MeshBasicMaterial {
  const key = `${color}|${additive ? 1 : 0}|${opacity.toFixed(2)}`;
  let mat = sharedBasicMaterialCache.get(key);
  if (!mat) {
    mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    mat.userData.sharedMaterial = true;
    sharedBasicMaterialCache.set(key, mat);
  }
  return mat;
}

function getSharedSmokeMaterials(): THREE.SpriteMaterial[] {
  if (!sharedSmokeMaterials) {
    if (!sharedSmokeTexture) {
      sharedSmokeTexture = createSmokePuffTexture();
    }
    sharedSmokeMaterials = SMOKE_TONES.map((tone, idx) => {
      const mat = new THREE.SpriteMaterial({
        map: sharedSmokeTexture,
        color: tone,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
      });
      mat.rotation = idx * 1.47;
      mat.userData.sharedMaterial = true;
      return mat;
    });
  }
  return sharedSmokeMaterials;
}

function getSharedC4GlowTexture(): THREE.CanvasTexture {
  if (!sharedC4GlowTexture) {
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const c = size * 0.5;
      const g = ctx.createRadialGradient(c, c, 2, c, c, c);
      g.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
      g.addColorStop(0.28, 'rgba(255, 220, 220, 0.72)');
      g.addColorStop(0.65, 'rgba(255, 160, 160, 0.22)');
      g.addColorStop(1.0, 'rgba(255, 120, 120, 0.0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, size, size);
    }
    sharedC4GlowTexture = new THREE.CanvasTexture(canvas);
    sharedC4GlowTexture.colorSpace = THREE.SRGBColorSpace;
    sharedC4GlowTexture.needsUpdate = true;
  }
  return sharedC4GlowTexture;
}

function hashId(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createSmokePuffTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const cx = size * 0.5;
    const cy = size * 0.5;

    // Dense soft central cloud core
    const base = ctx.createRadialGradient(cx, cy, 12, cx, cy, 120);
    base.addColorStop(0.0, 'rgba(232, 237, 242, 0.96)');
    base.addColorStop(0.42, 'rgba(210, 217, 224, 0.88)');
    base.addColorStop(0.74, 'rgba(182, 190, 198, 0.42)');
    base.addColorStop(1.0, 'rgba(165, 174, 184, 0.0)');
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, size, size);

    // Layered organic wispy cloud lobes for rich volumetric look
    const lobes: Array<[number, number, number, number]> = [
      [-34, -22, 68, 0.42],
      [36, -18, 64, 0.4],
      [-26, 30, 62, 0.36],
      [28, 26, 66, 0.38],
      [0, -34, 58, 0.34],
      [4, 8, 76, 0.48],
    ];
    for (const [ox, oy, rad, alpha] of lobes) {
      const g = ctx.createRadialGradient(cx + ox, cy + oy, 6, cx + ox, cy + oy, rad);
      g.addColorStop(0.0, `rgba(244, 248, 252, ${alpha})`);
      g.addColorStop(0.65, `rgba(204, 212, 220, ${alpha * 0.45})`);
      g.addColorStop(1.0, 'rgba(180, 188, 196, 0.0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx + ox, cy + oy, rad, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createBulletHoleTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const cx = size * 0.5;
    const cy = size * 0.5;

    // Outer scorch & chipped dust ring
    const outer = ctx.createRadialGradient(cx, cy, 4, cx, cy, 28);
    outer.addColorStop(0.0, 'rgba(10, 10, 12, 0.96)');
    outer.addColorStop(0.32, 'rgba(22, 20, 18, 0.88)');
    outer.addColorStop(0.55, 'rgba(54, 48, 42, 0.45)');
    outer.addColorStop(1.0, 'rgba(30, 26, 22, 0.0)');
    ctx.fillStyle = outer;
    ctx.fillRect(0, 0, size, size);

    // Irregular jagged rim flecks
    ctx.fillStyle = 'rgba(18, 16, 15, 0.72)';
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.3;
      const r = 10 + (i % 3) * 3;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Pitch-dark impact core
    ctx.fillStyle = '#070709';
    ctx.beginPath();
    ctx.arc(cx, cy, 8, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Manages transient 3D combat VFX:
 * - Bullet tracer streaks
 * - Bullet impact decals (with surface normal offset to avoid z-fighting)
 * - Spark & hit particle bursts
 * - Flying 3D HE & Flashbang grenade meshes with smoke motion trails
 * - HE explosion fireball + shockwave ring + debris + point light
 * - Flashbang crisp burst sphere + point light
 */
export class EffectsManager {
  readonly group: THREE.Group;

  // Pooled zero-allocation / zero-dispose VFX banks
  private readonly tracerPool: TracerSlot[] = [];
  private readonly activeTracers: TracerSlot[] = [];
  private readonly freeTracers: TracerSlot[] = [];

  private readonly decalPool: DecalSlot[] = [];
  private decalCursor = 0;

  private readonly particlePool: ParticleSlot[] = [];
  private readonly activeParticles: ParticleSlot[] = [];
  private readonly freeParticles: ParticleSlot[] = [];

  private readonly explosionPool: ExplosionSlot[] = [];
  private readonly activeExplosions: ExplosionSlot[] = [];

  private readonly grenades = new Map<string, GrenadeVisualEntry>();
  private readonly smokes = new Map<string, SmokeCloudEntry>();
  private worldBomb: WorldBombVisual | null = null;
  private bombSnapshot: BombSnapshot | null = null;

  // Single permanently mounted transient explosion PointLight (zero shader recompile, minimal per-pixel cost)
  private readonly explosionLight: THREE.PointLight;
  private explosionLightActive = false;
  private explosionLightAge = 0;
  private explosionLightLifetime = 0.5;
  private explosionLightPeak = 0;
  private explosionLightFalloff = 2;

  // Shared reusable geometries, textures & materials
  private readonly tracerGeo: THREE.CylinderGeometry;
  private readonly decalGeo: THREE.PlaneGeometry;
  private readonly decalMat: THREE.MeshBasicMaterial;
  private readonly particleBoxGeo: THREE.BoxGeometry;
  private readonly sphereGeo: THREE.SphereGeometry;
  private readonly ringGeo: THREE.RingGeometry;
  private readonly bulletHoleTex: THREE.CanvasTexture;

  // Camera tracking for inside-smoke overdraw culling + reusable scratch containers
  private readonly cameraPos = new THREE.Vector3();
  private hasCameraPos = false;
  private readonly activeGrenadeIds = new Set<string>();
  private readonly activeSmokeIds = new Set<string>();
  private readonly tmpStart = new THREE.Vector3();
  private readonly tmpEnd = new THREE.Vector3();
  private readonly tmpDelta = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpTStart = new THREE.Vector3();
  private readonly tmpMid = new THREE.Vector3();
  private readonly tmpNormal = new THREE.Vector3();
  private readonly tmpSpread = new THREE.Vector3();
  private readonly tmpVel = new THREE.Vector3();
  private readonly tmpOrigin = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpSpin = new THREE.Quaternion();

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'effects_root';

    this.tracerGeo = new THREE.CylinderGeometry(0.011, 0.011, 1, 5, 1, true);
    this.decalGeo = new THREE.PlaneGeometry(0.16, 0.16);
    this.particleBoxGeo = new THREE.BoxGeometry(0.06, 0.06, 0.06);
    this.sphereGeo = new THREE.SphereGeometry(1, 16, 12);
    this.ringGeo = new THREE.RingGeometry(0.65, 1.0, 28);
    this.bulletHoleTex = createBulletHoleTexture();

    // Shared bullet-hole decal material (reused across all 64 pooled decals)
    this.decalMat = new THREE.MeshBasicMaterial({
      map: this.bulletHoleTex,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    // Pre-allocate pooled bullet tracers
    const defaultTracerMat = getSharedBasicMaterial('#ffd87a', true, 0.82);
    for (let i = 0; i < MAX_TRACERS; i++) {
      const mesh = new THREE.Mesh(this.tracerGeo, defaultTracerMat);
      mesh.visible = false;
      this.group.add(mesh);
      const slot: TracerSlot = {
        mesh,
        active: false,
        age: 0,
        lifetime: 0.085,
        baseRadius: 1,
        baseLength: 1,
      };
      this.tracerPool.push(slot);
      this.freeTracers.push(slot);
    }

    // Pre-allocate pooled bullet decals (ring buffer of 64)
    for (let i = 0; i < MAX_DECALS; i++) {
      const mesh = new THREE.Mesh(this.decalGeo, this.decalMat);
      mesh.visible = false;
      this.group.add(mesh);
      this.decalPool.push({
        mesh,
        active: false,
        age: 0,
        lifetime: 18,
        baseScale: 1,
      });
    }

    // Pre-allocate pooled impact/spark/debris particles (240)
    const defaultParticleMat = getSharedBasicMaterial('#ffd266', true, 0.9);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const mesh = new THREE.Mesh(this.particleBoxGeo, defaultParticleMat);
      mesh.visible = false;
      this.group.add(mesh);
      const slot: ParticleSlot = {
        mesh,
        active: false,
        vx: 0,
        vy: 0,
        vz: 0,
        gravity: 0,
        drag: 0,
        age: 0,
        lifetime: 0.2,
        startScale: 1,
        endScale: 0.1,
      };
      this.particlePool.push(slot);
      this.freeParticles.push(slot);
    }

    // Pre-allocate pooled explosion fireball + shockwave rings (zero runtime material dispose)
    for (let i = 0; i < MAX_EXPLOSIONS; i++) {
      const expGroup = new THREE.Group();
      expGroup.visible = false;

      const fireballMat = new THREE.MeshBasicMaterial({
        color: '#ff8b24',
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const fireball = new THREE.Mesh(this.sphereGeo, fireballMat);
      expGroup.add(fireball);

      const ringMat = new THREE.MeshBasicMaterial({
        color: '#ffd070',
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const ring = new THREE.Mesh(this.ringGeo, ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.08;
      expGroup.add(ring);

      this.group.add(expGroup);
      this.explosionPool.push({
        group: expGroup,
        fireball,
        fireballMat,
        ring,
        ringMat,
        active: false,
        kind: 'he',
        age: 0,
        lifetime: 0.58,
      });
    }

    // Single shared transient explosion PointLight
    this.explosionLight = new THREE.PointLight('#ff9436', 0, 20);
    this.group.add(this.explosionLight);
  }

  /** Update latest world camera position so smoke clouds can cull near/inner overdraw puffs. */
  setCameraPosition(x: number, y: number, z: number): void {
    this.cameraPos.set(x, y, z);
    this.hasCameraPos = true;
  }

  private acquireExplosionLight(
    x: number,
    y: number,
    z: number,
    color: string,
    peak: number,
    distance: number,
    lifetime: number,
    falloffPower: number,
  ): void {
    // Allow stronger or fresh explosions to claim the single shared transient light
    if (this.explosionLightActive && this.explosionLight.intensity > peak * 1.25) {
      return;
    }
    this.explosionLightActive = true;
    this.explosionLightAge = 0;
    this.explosionLightLifetime = Math.max(0.05, lifetime);
    this.explosionLightPeak = peak;
    this.explosionLightFalloff = falloffPower;
    this.explosionLight.color.set(color);
    this.explosionLight.distance = distance;
    this.explosionLight.position.set(x, y, z);
    this.explosionLight.intensity = peak;
  }

  private acquireExplosionSlot(): ExplosionSlot {
    for (let i = 0; i < this.explosionPool.length; i++) {
      if (!this.explosionPool[i].active) {
        return this.explosionPool[i];
      }
    }
    // Recycle oldest active explosion if pool is saturated
    const recycled = this.activeExplosions.shift() ?? this.explosionPool[0];
    recycled.active = false;
    return recycled;
  }

  spawnShotEffect(
    origin: Vec3,
    hitPoint: Vec3,
    hitNormal: Vec3 | undefined,
    hitType: 'none' | 'world' | 'body' | 'head',
    weaponId: WeaponId,
  ): void {
    const start = this.tmpStart.set(origin.x, origin.y, origin.z);
    const end = this.tmpEnd.set(hitPoint.x, hitPoint.y, hitPoint.z);
    const delta = this.tmpDelta.copy(end).sub(start);
    const dist = delta.length();

    // 1. Pooled bullet tracer streak (skip for melee knife / grenades / c4)
    if (
      weaponId !== 'knife' &&
      weaponId !== 'he' &&
      weaponId !== 'flash' &&
      weaponId !== 'smoke' &&
      weaponId !== 'c4' &&
      dist > 0.35
    ) {
      const dir = this.tmpDir.copy(delta).divideScalar(dist);
      // Push tracer start slightly ahead of muzzle so it reads crisply
      const lead = Math.min(0.4, dist * 0.2);
      const tStart = this.tmpTStart.copy(start).addScaledVector(dir, lead);
      const tLen = Math.max(0.1, dist - lead);
      const mid = this.tmpMid.copy(tStart).addScaledVector(dir, tLen * 0.5);

      const isAwp = weaponId === 'awp';
      const isSuppressed = weaponId === 'm4a1' || weaponId === 'usp' || weaponId === 'mp5';
      const isShotgun = weaponId === 'nova' || weaponId === 'xm1014';

      let slot = this.freeTracers.pop();
      if (!slot) {
        slot = this.activeTracers.shift() ?? this.tracerPool[0];
      }

      const color = isAwp ? '#fff9d6' : isSuppressed ? '#d8ecff' : isShotgun ? '#ffca66' : '#ffd87a';
      const opacity = isAwp ? 0.92 : isSuppressed ? 0.58 : isShotgun ? 0.72 : 0.78;
      slot.mesh.material = getSharedBasicMaterial(color, true, opacity);
      slot.mesh.position.copy(mid);
      const radiusScale = isAwp ? 2.1 : isSuppressed ? 0.75 : isShotgun ? 0.85 : 1.05;
      slot.mesh.scale.set(radiusScale, tLen, radiusScale);
      slot.mesh.quaternion.setFromUnitVectors(UP_VEC, dir);
      slot.mesh.visible = true;
      slot.active = true;
      slot.age = 0;
      slot.lifetime = isAwp ? 0.16 : isShotgun ? 0.065 : 0.085;
      slot.baseRadius = radiusScale;
      slot.baseLength = tLen;
      this.activeTracers.push(slot);
    }

    // 2. Pooled impact decal & spark/hit burst
    if (hitType === 'world') {
      const normal = this.tmpNormal;
      if (hitNormal) {
        normal.set(hitNormal.x, hitNormal.y, hitNormal.z).normalize();
      } else {
        normal.copy(start).sub(end).normalize();
      }
      if (normal.lengthSq() < 1e-4) {
        normal.set(0, 1, 0);
      }

      if (weaponId !== 'knife') {
        this.spawnBulletDecal(end, normal);
      }
      this.spawnImpactParticles(end, normal, 'world');
    } else if (hitType === 'body' || hitType === 'head') {
      const away = this.tmpNormal.copy(start).sub(end).normalize();
      if (away.lengthSq() < 1e-4) away.set(0, 1, 0);
      this.spawnImpactParticles(end, away, hitType);
    }
  }

  private spawnBulletDecal(point: THREE.Vector3, normal: THREE.Vector3): void {
    const slot = this.decalPool[this.decalCursor];
    this.decalCursor = (this.decalCursor + 1) % MAX_DECALS;

    slot.mesh.position.copy(point).addScaledVector(normal, 0.012);

    // Orient plane (+Z) to face along surface normal + random in-plane roll
    this.tmpQuat.setFromUnitVectors(Z_VEC, normal);
    this.tmpSpin.setFromAxisAngle(normal, Math.random() * Math.PI * 2);
    slot.mesh.quaternion.copy(this.tmpSpin.multiply(this.tmpQuat));

    const s = 0.8 + Math.random() * 0.45;
    slot.baseScale = s;
    slot.age = 0;
    slot.lifetime = 18;
    slot.active = true;
    slot.mesh.scale.set(s, s, 1);
    slot.mesh.visible = true;
  }

  private spawnParticle(
    pos: THREE.Vector3,
    vx: number,
    vy: number,
    vz: number,
    color: string,
    lifetime: number,
    startScale: number,
    endScale: number,
    gravity: number,
    drag: number,
    additive = false,
  ): void {
    let slot = this.freeParticles.pop();
    if (!slot) {
      slot = this.activeParticles.shift() ?? this.particlePool[0];
    }

    slot.mesh.material = getSharedBasicMaterial(color, additive, additive ? 0.92 : 0.84);
    slot.mesh.position.copy(pos);
    slot.mesh.scale.setScalar(startScale);
    slot.mesh.rotation.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
    slot.mesh.visible = true;

    slot.active = true;
    slot.vx = vx;
    slot.vy = vy;
    slot.vz = vz;
    slot.gravity = gravity;
    slot.drag = drag;
    slot.age = 0;
    slot.lifetime = lifetime;
    slot.startScale = startScale;
    slot.endScale = endScale;
    this.activeParticles.push(slot);
  }

  private spawnImpactParticles(
    point: THREE.Vector3,
    normal: THREE.Vector3,
    kind: 'world' | 'body' | 'head',
  ): void {
    const count = kind === 'head' ? 14 : kind === 'body' ? 10 : 9;

    for (let i = 0; i < count; i++) {
      this.tmpSpread.set(
        (Math.random() - 0.5) * 2,
        (Math.random() - 0.5) * 2,
        (Math.random() - 0.5) * 2,
      );
      const speed = kind === 'world' ? 2.2 + Math.random() * 4.5 : 1.6 + Math.random() * 3.6;
      this.tmpVel
        .copy(normal)
        .multiplyScalar(0.65 + Math.random() * 0.7)
        .addScaledVector(this.tmpSpread, 0.75)
        .normalize()
        .multiplyScalar(speed);

      if (kind === 'world') {
        const isSpark = i < 6;
        this.spawnParticle(
          point,
          this.tmpVel.x,
          this.tmpVel.y + 0.6,
          this.tmpVel.z,
          isSpark ? (i % 2 === 0 ? '#ffd266' : '#ff8c2e') : '#b8b0a0',
          isSpark ? 0.18 + Math.random() * 0.14 : 0.28 + Math.random() * 0.18,
          isSpark ? 0.55 : 1.1,
          isSpark ? 0.04 : 2.1,
          isSpark ? 14 : 2.5,
          isSpark ? 2.5 : 4.5,
          isSpark,
        );
      } else {
        const isHeadSpark = kind === 'head' && i < 4;
        this.spawnParticle(
          point,
          this.tmpVel.x,
          this.tmpVel.y + 0.8,
          this.tmpVel.z,
          isHeadSpark ? '#ffe078' : i % 2 === 0 ? '#cc1f26' : '#8f1116',
          isHeadSpark ? 0.22 : 0.28 + Math.random() * 0.16,
          isHeadSpark ? 0.85 : 0.95,
          0.06,
          12,
          2.2,
          isHeadSpark,
        );
      }
    }
  }

  syncGrenades(grenades: GrenadeSnapshot[], dt = 0.016): void {
    this.activeGrenadeIds.clear();

    for (let i = 0; i < grenades.length; i++) {
      const g = grenades[i];
      this.activeGrenadeIds.add(g.id);

      let entry = this.grenades.get(g.id);
      if (!entry) {
        const built = createWeaponMesh(g.kind);
        built.group.scale.setScalar(1.35);
        this.group.add(built.group);

        entry = {
          id: g.id,
          kind: g.kind,
          mesh: built.group,
          trailAccum: 0,
          lastPos: new THREE.Vector3(g.x, g.y, g.z),
        };
        this.grenades.set(g.id, entry);
      }

      entry.mesh.position.set(g.x, g.y, g.z);

      // Tumble grenade realistically according to velocity
      const speed = Math.hypot(g.vx, g.vy, g.vz);
      if (speed > 0.25) {
        entry.mesh.rotation.x += dt * speed * 1.4;
        entry.mesh.rotation.z += dt * speed * 0.9;
      }

      // Emit subtle motion smoke trail while flying
      entry.trailAccum += dt;
      if (speed > 1.8 && entry.trailAccum >= 0.032) {
        entry.trailAccum = 0;
        this.tmpOrigin.set(g.x, g.y, g.z);
        this.spawnParticle(
          this.tmpOrigin,
          (Math.random() - 0.5) * 0.3,
          0.35 + Math.random() * 0.3,
          (Math.random() - 0.5) * 0.3,
          g.kind === 'flash' ? '#d4e8ff' : g.kind === 'smoke' ? '#b8d8c2' : '#c9c4b8',
          0.26,
          0.95,
          2.2,
          -0.4,
          3.0,
          false,
        );
      }

      entry.lastPos.set(g.x, g.y, g.z);
    }

    // Remove exploded / expired grenades
    for (const [id, entry] of this.grenades.entries()) {
      if (!this.activeGrenadeIds.has(id)) {
        this.group.remove(entry.mesh);
        disposeObject3D(entry.mesh);
        this.grenades.delete(id);
      }
    }
  }

  spawnExplosion(pos: Vec3, kind: 'he' | 'flash'): void {
    const origin = this.tmpOrigin.set(pos.x, pos.y, pos.z);
    const isHe = kind === 'he';
    const lifetime = isHe ? 0.58 : 0.26;

    const slot = this.acquireExplosionSlot();
    slot.group.position.copy(origin);
    slot.group.visible = true;
    slot.fireballMat.color.set(isHe ? '#ff8b24' : '#ffffff');
    slot.fireballMat.opacity = 0.95;
    slot.fireball.scale.setScalar(0.25);
    slot.ringMat.color.set(isHe ? '#ffd070' : '#cceeff');
    slot.ringMat.opacity = 0.85;
    slot.ring.position.y = 0.08;
    slot.ring.scale.setScalar(0.3);
    slot.kind = kind;
    slot.age = 0;
    slot.lifetime = lifetime;
    slot.active = true;
    this.activeExplosions.push(slot);

    this.acquireExplosionLight(
      origin.x,
      origin.y + 0.4,
      origin.z,
      isHe ? '#ff9436' : '#e8f6ff',
      isHe ? 14 : 18,
      isHe ? 18 : 20,
      lifetime,
      isHe ? 2.0 : 2.5,
    );

    if (isHe) {
      // Flying fiery debris sparks
      for (let i = 0; i < 24; i++) {
        const theta = Math.random() * Math.PI * 2;
        const elev = 0.2 + Math.random() * 0.95;
        const spd = 4.5 + Math.random() * 9.5;
        this.spawnParticle(
          origin,
          Math.cos(theta) * Math.cos(elev) * spd,
          Math.sin(elev) * spd + 1.8,
          Math.sin(theta) * Math.cos(elev) * spd,
          i % 3 === 0 ? '#fff099' : i % 3 === 1 ? '#ff7c1f' : '#3d352e',
          0.42 + Math.random() * 0.35,
          i % 3 === 2 ? 1.8 : 1.1,
          0.08,
          17,
          1.4,
          i % 3 !== 2,
        );
      }
      // Rising dark smoke plumes
      this.tmpMid.set(origin.x, origin.y + 0.2, origin.z);
      for (let i = 0; i < 10; i++) {
        const theta = Math.random() * Math.PI * 2;
        const spd = 0.8 + Math.random() * 2.4;
        this.spawnParticle(
          this.tmpMid,
          Math.cos(theta) * spd,
          1.6 + Math.random() * 2.2,
          Math.sin(theta) * spd,
          '#47433e',
          0.85 + Math.random() * 0.45,
          4.2,
          10.5,
          -1.2,
          2.6,
          false,
        );
      }
    } else {
      // Crisp bright white flash flecks
      for (let i = 0; i < 12; i++) {
        const theta = Math.random() * Math.PI * 2;
        const elev = (Math.random() - 0.2) * Math.PI * 0.6;
        const spd = 4 + Math.random() * 7;
        this.spawnParticle(
          origin,
          Math.cos(theta) * Math.cos(elev) * spd,
          Math.sin(elev) * spd,
          Math.sin(theta) * Math.cos(elev) * spd,
          '#eef8ff',
          0.2 + Math.random() * 0.14,
          0.85,
          0.04,
          4,
          3.2,
          true,
        );
      }
    }
  }

  /** Massive C4 bomb site detonation fireball, twin shockwave, smoke mushroom & debris. */
  spawnC4Explosion(pos: Vec3): void {
    const origin = this.tmpOrigin.set(pos.x, pos.y, pos.z);
    const c4Lifetime = 1.45;

    const slot = this.acquireExplosionSlot();
    slot.group.position.copy(origin);
    slot.group.visible = true;
    slot.fireballMat.color.set('#ff962e');
    slot.fireballMat.opacity = 0.98;
    slot.fireball.scale.setScalar(0.6);
    slot.ringMat.color.set('#ffe08a');
    slot.ringMat.opacity = 0.92;
    slot.ring.position.y = 0.12;
    slot.ring.scale.setScalar(0.8);
    slot.kind = 'c4';
    slot.age = 0;
    slot.lifetime = c4Lifetime;
    slot.active = true;
    this.activeExplosions.push(slot);

    this.acquireExplosionLight(
      origin.x,
      origin.y + 1.2,
      origin.z,
      '#ff9a38',
      36,
      46,
      c4Lifetime,
      1.8,
    );

    // Intense outward flying incandescent debris
    this.tmpMid.set(origin.x, origin.y + 0.3, origin.z);
    for (let i = 0; i < 42; i++) {
      const theta = Math.random() * Math.PI * 2;
      const elev = 0.15 + Math.random() * 1.1;
      const spd = 7.5 + Math.random() * 14;
      this.spawnParticle(
        this.tmpMid,
        Math.cos(theta) * Math.cos(elev) * spd,
        Math.sin(elev) * spd + 3.2,
        Math.sin(theta) * Math.cos(elev) * spd,
        i % 3 === 0 ? '#fff4b0' : i % 3 === 1 ? '#ff7418' : '#3a322c',
        0.75 + Math.random() * 0.65,
        i % 3 === 2 ? 3.2 : 2.1,
        0.1,
        18,
        1.1,
        i % 3 !== 2,
      );
    }

    // Thick rising blast smoke plume
    this.tmpMid.set(origin.x, origin.y + 0.5, origin.z);
    for (let i = 0; i < 18; i++) {
      const theta = Math.random() * Math.PI * 2;
      const spd = 1.5 + Math.random() * 4.5;
      this.spawnParticle(
        this.tmpMid,
        Math.cos(theta) * spd,
        3.5 + Math.random() * 4.5,
        Math.sin(theta) * spd,
        i % 2 === 0 ? '#3f3a35' : '#575049',
        1.5 + Math.random() * 0.8,
        8.5,
        22.0,
        -1.5,
        2.1,
        false,
      );
    }
  }

  /**
   * Sync multi-layer volumetric smoke clouds (`SmokeSnapshot[]`) that genuinely block 3D vision.
   * Uses 4 module-level shared SpriteMaterials and culls redundant inner puffs when camera is inside smoke.
   */
  syncSmokes(smokes: SmokeSnapshot[]): void {
    this.activeSmokeIds.clear();

    for (let i = 0; i < smokes.length; i++) {
      const s = smokes[i];
      this.activeSmokeIds.add(s.id);

      let entry = this.smokes.get(s.id);
      if (!entry) {
        entry = this.createSmokeCloud(s);
        this.smokes.set(s.id, entry);
        this.group.add(entry.group);
      }

      entry.group.position.set(s.x, s.y, s.z);
      entry.radius = Math.max(1.0, s.radius);
      entry.remainingSec = Math.max(0, s.remainingSec);
      entry.maxDurationSec = Math.max(1.0, s.maxDurationSec);
    }

    for (const [id, entry] of this.smokes.entries()) {
      if (!this.activeSmokeIds.has(id)) {
        this.disposeSmokeCloud(entry);
        this.smokes.delete(id);
      }
    }
  }

  private createSmokeCloud(s: SmokeSnapshot): SmokeCloudEntry {
    const group = new THREE.Group();
    group.name = `smoke_${s.id}`;
    group.position.set(s.x, s.y, s.z);

    const rng = createSeededRng(hashId(`smoke-${s.id}`));
    const puffs: SmokePuff[] = [];
    const r = Math.max(1.0, s.radius);
    const sharedMats = getSharedSmokeMaterials();

    // 18 layered sprites sharing only 4 module-level SpriteMaterials
    const puffSpecs: Array<{ ox: number; oy: number; oz: number; scale: number; isCore: boolean }> = [
      // Dense central core blocks direct eye-level sightlines
      { ox: 0, oy: 1.35, oz: 0, scale: r * 1.35, isCore: true },
      { ox: 0, oy: 2.35, oz: 0, scale: r * 1.18, isCore: true },
    ];

    // Lower ground ring (8 puffs)
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + (rng() - 0.5) * 0.25;
      const dist = r * (0.46 + rng() * 0.22);
      puffSpecs.push({
        ox: Math.cos(a) * dist,
        oy: 0.95 + rng() * 0.55,
        oz: Math.sin(a) * dist,
        scale: r * (0.92 + rng() * 0.22),
        isCore: i % 2 === 0,
      });
    }

    // Upper dome ring (8 puffs)
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.35 + (rng() - 0.5) * 0.25;
      const dist = r * (0.3 + rng() * 0.24);
      puffSpecs.push({
        ox: Math.cos(a) * dist,
        oy: 2.0 + rng() * 0.9,
        oz: Math.sin(a) * dist,
        scale: r * (0.85 + rng() * 0.22),
        isCore: i % 2 === 1,
      });
    }

    for (let i = 0; i < puffSpecs.length; i++) {
      const spec = puffSpecs[i];
      const sprite = new THREE.Sprite(sharedMats[i % sharedMats.length]);
      sprite.position.set(spec.ox, spec.oy, spec.oz);
      sprite.scale.set(0.01, 0.01, 1);
      sprite.renderOrder = 4;
      group.add(sprite);

      puffs.push({
        sprite,
        baseOffset: new THREE.Vector3(spec.ox, spec.oy, spec.oz),
        baseScale: spec.scale,
        phase: rng() * Math.PI * 2,
        isCore: spec.isCore,
        fadeStagger: spec.isCore ? 0.0 : 0.1 + rng() * 0.25,
      });
    }

    return {
      id: s.id,
      group,
      puffs,
      radius: r,
      remainingSec: s.remainingSec,
      maxDurationSec: Math.max(1.0, s.maxDurationSec),
    };
  }

  private disposeSmokeCloud(entry: SmokeCloudEntry): void {
    this.group.remove(entry.group);
    // SpriteMaterials are module-level shared — never dispose per cloud!
    entry.group.clear();
  }

  /**
   * Sync 3D ground C4 bomb mesh (visible when dropped, planted, or defused).
   * Uses high-emissive LED + additive halo sprite (zero extra PointLight shader loop).
   */
  syncBomb(bomb: BombSnapshot | null): void {
    this.bombSnapshot = bomb;
    const shouldShow =
      bomb !== null &&
      (bomb.state === 'dropped' || bomb.state === 'planted' || bomb.state === 'defused');

    if (!shouldShow || !bomb) {
      if (this.worldBomb) {
        this.worldBomb.root.visible = false;
      }
      return;
    }

    if (!this.worldBomb) {
      const root = new THREE.Group();
      root.name = 'world_c4_bomb';
      const built = createWeaponMesh('c4');
      built.group.scale.setScalar(1.48);
      root.add(built.group);

      const ledMat = new THREE.MeshBasicMaterial({
        color: '#ff2424',
        transparent: true,
        opacity: 0.95,
        toneMapped: false,
      });
      const ledMesh = new THREE.Mesh(this.sphereGeo, ledMat);
      ledMesh.scale.setScalar(0.022);
      ledMesh.position.set(0.056, 0.085, -0.045);
      root.add(ledMesh);

      const haloMat = new THREE.SpriteMaterial({
        map: getSharedC4GlowTexture(),
        color: '#ff2b2b',
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      const haloSprite = new THREE.Sprite(haloMat);
      haloSprite.position.set(0.056, 0.095, -0.045);
      haloSprite.scale.set(0.32, 0.32, 1);
      haloSprite.renderOrder = 5;
      root.add(haloSprite);

      this.group.add(root);
      this.worldBomb = {
        root,
        model: built.group,
        ledMesh,
        ledMat,
        haloSprite,
        haloMat,
        blinkTimer: 0,
        blinkOn: true,
      };
    }

    this.worldBomb.root.visible = true;
    this.worldBomb.root.position.set(bomb.x, bomb.y + 0.045, bomb.z);
  }

  update(dt: number): void {
    const safeDt = Math.max(0, Math.min(0.1, dt));

    // Update pooled tracers (zero runtime dispose)
    for (let i = this.activeTracers.length - 1; i >= 0; i--) {
      const tr = this.activeTracers[i];
      tr.age += safeDt;
      if (tr.age >= tr.lifetime) {
        tr.active = false;
        tr.mesh.visible = false;
        const last = this.activeTracers.length - 1;
        this.activeTracers[i] = this.activeTracers[last];
        this.activeTracers.pop();
        this.freeTracers.push(tr);
      } else {
        const t = tr.age / tr.lifetime;
        const radius = Math.max(0.04, tr.baseRadius * (1 - t));
        tr.mesh.scale.set(radius, tr.baseLength, radius);
      }
    }

    // Update pooled decals (taper scale smoothly in final 2 seconds, zero runtime dispose)
    for (let i = 0; i < this.decalPool.length; i++) {
      const dec = this.decalPool[i];
      if (!dec.active) continue;
      dec.age += safeDt;
      if (dec.age >= dec.lifetime) {
        dec.active = false;
        dec.mesh.visible = false;
      } else if (dec.age > dec.lifetime - 2.0) {
        const fade = Math.max(0.01, (dec.lifetime - dec.age) / 2.0);
        const s = dec.baseScale * fade;
        dec.mesh.scale.set(s, s, 1);
      }
    }

    // Update pooled particles (swap-remove active slots, zero runtime dispose)
    for (let i = this.activeParticles.length - 1; i >= 0; i--) {
      const p = this.activeParticles[i];
      p.age += safeDt;
      if (p.age >= p.lifetime) {
        p.active = false;
        p.mesh.visible = false;
        const last = this.activeParticles.length - 1;
        this.activeParticles[i] = this.activeParticles[last];
        this.activeParticles.pop();
        this.freeParticles.push(p);
      } else {
        const t = p.age / p.lifetime;
        const damp = Math.exp(-p.drag * safeDt);
        p.vx *= damp;
        p.vz *= damp;
        p.vy = p.vy * damp - p.gravity * safeDt;

        p.mesh.position.x += p.vx * safeDt;
        p.mesh.position.y += p.vy * safeDt;
        p.mesh.position.z += p.vz * safeDt;
        if (p.mesh.position.y < 0.03) {
          p.mesh.position.y = 0.03;
          p.vy = Math.abs(p.vy) * 0.35;
          p.vx *= 0.65;
          p.vz *= 0.65;
        }

        let scale: number;
        if (p.endScale > p.startScale) {
          // Expanding dust/smoke puff: bloom cleanly then smoothly shrink away to 0
          if (t < 0.42) {
            const k = t / 0.42;
            scale = p.startScale + (p.endScale - p.startScale) * k;
          } else {
            const fade = Math.max(0, 1 - (t - 0.42) / 0.58);
            scale = p.endScale * fade * fade;
          }
        } else {
          // Sparks / debris: taper cleanly down to zero
          scale = (p.startScale + (p.endScale - p.startScale) * t) * (1 - t * 0.65);
        }
        p.mesh.scale.setScalar(Math.max(0.005, scale));
      }
    }

    // Update pooled explosions (zero runtime dispose)
    for (let i = this.activeExplosions.length - 1; i >= 0; i--) {
      const exp = this.activeExplosions[i];
      exp.age += safeDt;
      if (exp.age >= exp.lifetime) {
        exp.active = false;
        exp.group.visible = false;
        const last = this.activeExplosions.length - 1;
        this.activeExplosions[i] = this.activeExplosions[last];
        this.activeExplosions.pop();
      } else {
        const t = exp.age / exp.lifetime;
        const easeOut = 1 - Math.pow(1 - t, 3);
        if (exp.kind === 'c4') {
          exp.fireball.scale.setScalar(0.8 + easeOut * 11.5);
          exp.fireballMat.opacity = Math.max(0, (1 - t) * 0.96);
          exp.ring.scale.setScalar(1.2 + easeOut * 21.0);
          exp.ringMat.opacity = Math.max(0, (1 - t) * 0.82);
        } else if (exp.kind === 'he') {
          exp.fireball.scale.setScalar(0.35 + easeOut * 3.1);
          exp.fireballMat.opacity = Math.max(0, (1 - t) * 0.92);
          exp.ring.scale.setScalar(0.4 + easeOut * 5.8);
          exp.ringMat.opacity = Math.max(0, (1 - t) * 0.72);
        } else {
          exp.fireball.scale.setScalar(0.3 + easeOut * 2.4);
          exp.fireballMat.opacity = Math.max(0, (1 - t) * 0.98);
          exp.ring.scale.setScalar(0.3 + easeOut * 3.8);
          exp.ringMat.opacity = Math.max(0, (1 - t) * 0.85);
        }
      }
    }

    // Update single shared transient explosion light
    if (this.explosionLightActive) {
      this.explosionLightAge += safeDt;
      if (this.explosionLightAge >= this.explosionLightLifetime) {
        this.explosionLightActive = false;
        this.explosionLight.intensity = 0;
      } else {
        const t = this.explosionLightAge / this.explosionLightLifetime;
        this.explosionLight.intensity =
          this.explosionLightPeak * Math.pow(1 - t, this.explosionLightFalloff);
      }
    }

    // Update volumetric smoke clouds (4 shared SpriteMaterials + inside-smoke overdraw culling)
    if (this.smokes.size > 0) {
      const sharedMats = getSharedSmokeMaterials();
      for (let m = 0; m < sharedMats.length; m++) {
        sharedMats[m].rotation += SMOKE_SWIRL_SPEEDS[m] * safeDt;
      }

      for (const entry of this.smokes.values()) {
        entry.remainingSec = Math.max(0, entry.remainingSec - safeDt);
        const elapsed = Math.max(0, entry.maxDurationSec - entry.remainingSec);
        const bloomRaw = Math.min(1, elapsed / 1.2);
        const bloom = 1 - Math.pow(1 - bloomRaw, 3);
        const fadeOut = entry.remainingSec < 2.5 ? Math.max(0, entry.remainingSec / 2.5) : 1;
        const liftDrift = (1 - fadeOut) * 0.85;

        // Check camera proximity against smoke dome (HUD .hud-smoke-overlay handles vision inside)
        const gx = entry.group.position.x;
        const gy = entry.group.position.y;
        const gz = entry.group.position.z;
        const effRadius = entry.radius * (0.38 + 0.62 * bloom);
        let camDistToCenter = Number.POSITIVE_INFINITY;
        if (this.hasCameraPos) {
          const cdx = this.cameraPos.x - gx;
          const cdy = this.cameraPos.y - (gy + entry.radius * 0.45);
          const cdz = this.cameraPos.z - gz;
          camDistToCenter = Math.hypot(cdx, cdy, cdz);
        }
        const deepInsideMatureSmoke =
          camDistToCenter < effRadius * 0.78 && bloomRaw >= 0.85 && fadeOut >= 0.82;
        const nearSmokeEdge = camDistToCenter < effRadius * 1.25;

        for (let i = 0; i < entry.puffs.length; i++) {
          const puff = entry.puffs[i];
          puff.phase += safeDt;

          // Staggered dissipation via scale so shared SpriteMaterials stay independent per cloud
          const puffFade =
            fadeOut >= 1
              ? 1
              : Math.max(0, Math.min(1, (fadeOut - puff.fadeStagger) / Math.max(0.1, 1 - puff.fadeStagger)));

          if (puffFade <= 0.01) {
            puff.sprite.visible = false;
            continue;
          }

          const spread = 0.28 + 0.72 * bloom;
          const bobX = Math.sin(puff.phase * 0.65 + i) * 0.14;
          const bobY = Math.cos(puff.phase * 0.55 + i * 0.7) * 0.1;
          const bobZ = Math.cos(puff.phase * 0.6 + i * 1.1) * 0.14;

          const lx = puff.baseOffset.x * spread + bobX;
          const ly = puff.baseOffset.y * (0.45 + 0.55 * bloom) + bobY + liftDrift;
          const lz = puff.baseOffset.z * spread + bobZ;
          puff.sprite.position.set(lx, ly, lz);

          if (nearSmokeEdge && this.hasCameraPos) {
            const pdx = this.cameraPos.x - (gx + lx);
            const pdy = this.cameraPos.y - (gy + ly);
            const pdz = this.cameraPos.z - (gz + lz);
            const puffDistSq = pdx * pdx + pdy * pdy + pdz * pdz;

            if (deepInsideMatureSmoke) {
              // HUD fullscreen fog overlay covers vision; keep only 4 distant perimeter puffs to cut overdraw ~78% without edge pop
              const keepPerimeter = !puff.isCore && i >= 2 && i < 10 && puffDistSq > 2.25;
              if (!keepPerimeter) {
                puff.sprite.visible = false;
                continue;
              }
            } else if (puffDistSq < 1.1) {
              // Cull near-plane billboards directly overlapping the camera lens
              puff.sprite.visible = false;
              continue;
            }
          }

          const fadeScale = Math.pow(puffFade, 0.75);
          const curScale = puff.baseScale * (0.06 + 0.94 * bloom) * fadeScale;
          puff.sprite.scale.set(curScale, curScale, 1);
          puff.sprite.visible = true;
        }
      }
    }

    // Update planted/dropped/defused world C4 blinking high-emissive LED & additive halo sprite
    if (this.worldBomb && this.worldBomb.root.visible && this.bombSnapshot) {
      const state = this.bombSnapshot.state;
      if (state === 'planted') {
        const fuse = Math.max(0, this.bombSnapshot.fuseRemainingSec);
        const urgency = Math.max(0, Math.min(1, 1 - fuse / 40));
        // Accelerates from ~1.0s interval down to ~0.11s right before detonation
        const interval = 0.11 + Math.pow(1 - urgency, 1.8) * 0.88;
        this.worldBomb.blinkTimer += safeDt;
        if (this.worldBomb.blinkTimer >= interval) {
          this.worldBomb.blinkTimer = 0;
          this.worldBomb.blinkOn = true;
        }
        const pulseFrac = Math.max(0, 1 - this.worldBomb.blinkTimer / Math.min(0.14, interval * 0.55));
        this.worldBomb.ledMat.color.set('#ff2b2b');
        this.worldBomb.ledMat.opacity = 0.3 + pulseFrac * 0.7;
        this.worldBomb.ledMesh.scale.setScalar(0.018 + pulseFrac * 0.02);

        this.worldBomb.haloMat.color.set('#ff2a2a');
        this.worldBomb.haloMat.opacity = pulseFrac * (0.68 + urgency * 0.3);
        const haloSize = 0.16 + pulseFrac * (0.34 + urgency * 0.22);
        this.worldBomb.haloSprite.scale.set(haloSize, haloSize, 1);
        this.worldBomb.haloSprite.visible = pulseFrac > 0.02;
      } else if (state === 'defused') {
        this.worldBomb.ledMat.color.set('#38bdf8');
        this.worldBomb.ledMat.opacity = 0.92;
        this.worldBomb.ledMesh.scale.setScalar(0.02);

        this.worldBomb.haloMat.color.set('#38bdf8');
        this.worldBomb.haloMat.opacity = 0.55;
        this.worldBomb.haloSprite.scale.set(0.24, 0.24, 1);
        this.worldBomb.haloSprite.visible = true;
      } else {
        // Dropped C4: gentle warm amber pulse so T players can spot it on ground
        this.worldBomb.blinkTimer += safeDt;
        const glow = 0.45 + 0.45 * Math.sin(this.worldBomb.blinkTimer * 3.8);
        this.worldBomb.ledMat.color.set('#f59e0b');
        this.worldBomb.ledMat.opacity = 0.35 + glow * 0.65;
        this.worldBomb.ledMesh.scale.setScalar(0.02);

        this.worldBomb.haloMat.color.set('#f59e0b');
        this.worldBomb.haloMat.opacity = 0.25 + glow * 0.5;
        const haloSize = 0.2 + glow * 0.18;
        this.worldBomb.haloSprite.scale.set(haloSize, haloSize, 1);
        this.worldBomb.haloSprite.visible = true;
      }
    }
  }

  clearAll(): void {
    // Reset pooled tracers, decals, particles & explosions to hidden (zero runtime dispose!)
    for (let i = 0; i < this.activeTracers.length; i++) {
      const tr = this.activeTracers[i];
      tr.active = false;
      tr.mesh.visible = false;
      this.freeTracers.push(tr);
    }
    this.activeTracers.length = 0;

    for (let i = 0; i < this.decalPool.length; i++) {
      const dec = this.decalPool[i];
      dec.active = false;
      dec.mesh.visible = false;
    }
    this.decalCursor = 0;

    for (let i = 0; i < this.activeParticles.length; i++) {
      const p = this.activeParticles[i];
      p.active = false;
      p.mesh.visible = false;
      this.freeParticles.push(p);
    }
    this.activeParticles.length = 0;

    for (let i = 0; i < this.activeExplosions.length; i++) {
      const exp = this.activeExplosions[i];
      exp.active = false;
      exp.group.visible = false;
    }
    this.activeExplosions.length = 0;

    for (const entry of this.grenades.values()) {
      this.group.remove(entry.mesh);
      disposeObject3D(entry.mesh);
    }
    this.grenades.clear();

    for (const smoke of this.smokes.values()) {
      this.disposeSmokeCloud(smoke);
    }
    this.smokes.clear();

    this.bombSnapshot = null;
    if (this.worldBomb) {
      this.worldBomb.root.visible = false;
    }

    // Reset single shared transient light to idle without removing from scene graph
    this.explosionLightActive = false;
    this.explosionLightAge = 0;
    this.explosionLight.intensity = 0;
  }

  dispose(): void {
    this.clearAll();

    if (this.worldBomb) {
      this.group.remove(this.worldBomb.root);
      disposeObject3D(this.worldBomb.model);
      this.worldBomb.ledMat.dispose();
      this.worldBomb.haloMat.dispose();
      this.worldBomb = null;
    }

    for (let i = 0; i < this.explosionPool.length; i++) {
      const exp = this.explosionPool[i];
      this.group.remove(exp.group);
      exp.fireballMat.dispose();
      exp.ringMat.dispose();
    }
    this.explosionPool.length = 0;

    for (let i = 0; i < this.tracerPool.length; i++) {
      this.group.remove(this.tracerPool[i].mesh);
    }
    this.tracerPool.length = 0;
    this.freeTracers.length = 0;

    for (let i = 0; i < this.decalPool.length; i++) {
      this.group.remove(this.decalPool[i].mesh);
    }
    this.decalPool.length = 0;

    for (let i = 0; i < this.particlePool.length; i++) {
      this.group.remove(this.particlePool[i].mesh);
    }
    this.particlePool.length = 0;
    this.freeParticles.length = 0;

    this.group.remove(this.explosionLight);
    this.explosionLight.dispose();
    this.tracerGeo.dispose();
    this.decalGeo.dispose();
    this.decalMat.dispose();
    this.particleBoxGeo.dispose();
    this.sphereGeo.dispose();
    this.ringGeo.dispose();
    this.bulletHoleTex.dispose();
  }
}
