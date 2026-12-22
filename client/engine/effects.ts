import * as THREE from 'three';
import type { Vec3 } from '../../shared/maps';
import type { BombSnapshot, GrenadeSnapshot, SmokeSnapshot } from '../../shared/protocol';
import type { GrenadeWeaponId, WeaponId } from '../../shared/weapons';
import { createWeaponMesh, disposeObject3D } from './viewmodel';

interface TracerEntry {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  age: number;
  lifetime: number;
}

interface DecalEntry {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  age: number;
  lifetime: number;
}

interface ParticleEntry {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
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

interface ExplosionEntry {
  group: THREE.Group;
  fireball: THREE.Mesh;
  fireballMat: THREE.MeshBasicMaterial;
  ring: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  kind: 'he' | 'flash' | 'c4';
  age: number;
  lifetime: number;
}

interface PooledExplosionLight {
  light: THREE.PointLight;
  active: boolean;
  age: number;
  lifetime: number;
  peak: number;
  falloffPower: number;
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
  material: THREE.SpriteMaterial;
  baseOffset: THREE.Vector3;
  baseScale: number;
  baseOpacity: number;
  swirlSpeed: number;
  phase: number;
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
  blinkTimer: number;
  blinkOn: boolean;
}

const MAX_DECALS = 64;
const MAX_PARTICLES = 240;
const EXPLOSION_LIGHT_POOL_SIZE = 3;
const UP_VEC = new THREE.Vector3(0, 1, 0);
const Z_VEC = new THREE.Vector3(0, 0, 1);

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

  private readonly tracers: TracerEntry[] = [];
  private readonly decals: DecalEntry[] = [];
  private readonly particles: ParticleEntry[] = [];
  private readonly explosions: ExplosionEntry[] = [];
  private readonly grenades = new Map<string, GrenadeVisualEntry>();
  private readonly smokes = new Map<string, SmokeCloudEntry>();
  private worldBomb: WorldBombVisual | null = null;
  private bombSnapshot: BombSnapshot | null = null;

  // Permanently mounted pooled point lights (never added/removed dynamically so WebGL shaders never recompile)
  private readonly c4LedLight: THREE.PointLight;
  private readonly explosionLightPool: PooledExplosionLight[] = [];

  // Shared reusable geometries & textures
  private readonly tracerGeo: THREE.CylinderGeometry;
  private readonly decalGeo: THREE.PlaneGeometry;
  private readonly particleBoxGeo: THREE.BoxGeometry;
  private readonly sphereGeo: THREE.SphereGeometry;
  private readonly ringGeo: THREE.RingGeometry;
  private readonly bulletHoleTex: THREE.CanvasTexture;
  private readonly smokePuffTex: THREE.CanvasTexture;

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'effects_root';

    this.tracerGeo = new THREE.CylinderGeometry(0.011, 0.011, 1, 5, 1, true);
    this.decalGeo = new THREE.PlaneGeometry(0.16, 0.16);
    this.particleBoxGeo = new THREE.BoxGeometry(0.06, 0.06, 0.06);
    this.sphereGeo = new THREE.SphereGeometry(1, 16, 12);
    this.ringGeo = new THREE.RingGeometry(0.65, 1.0, 28);
    this.bulletHoleTex = createBulletHoleTexture();
    this.smokePuffTex = createSmokePuffTexture();

    // Dedicated C4 LED blinking light + 3 pooled transient explosion/flash lights
    this.c4LedLight = new THREE.PointLight('#ff2222', 0, 4.8);
    this.group.add(this.c4LedLight);

    for (let i = 0; i < EXPLOSION_LIGHT_POOL_SIZE; i++) {
      const light = new THREE.PointLight('#ff9436', 0, 20);
      this.group.add(light);
      this.explosionLightPool.push({
        light,
        active: false,
        age: 0,
        lifetime: 0.5,
        peak: 0,
        falloffPower: 2,
      });
    }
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
    let chosen = this.explosionLightPool[0];
    if (!chosen) return;
    for (let i = 0; i < this.explosionLightPool.length; i++) {
      const slot = this.explosionLightPool[i];
      if (!slot.active) {
        chosen = slot;
        break;
      }
      if (slot.light.intensity < chosen.light.intensity) {
        chosen = slot;
      }
    }
    chosen.active = true;
    chosen.age = 0;
    chosen.lifetime = Math.max(0.05, lifetime);
    chosen.peak = peak;
    chosen.falloffPower = falloffPower;
    chosen.light.color.set(color);
    chosen.light.distance = distance;
    chosen.light.position.set(x, y, z);
    chosen.light.intensity = peak;
  }

  spawnShotEffect(
    origin: Vec3,
    hitPoint: Vec3,
    hitNormal: Vec3 | undefined,
    hitType: 'none' | 'world' | 'body' | 'head',
    weaponId: WeaponId,
  ): void {
    const start = new THREE.Vector3(origin.x, origin.y, origin.z);
    const end = new THREE.Vector3(hitPoint.x, hitPoint.y, hitPoint.z);
    const delta = end.clone().sub(start);
    const dist = delta.length();

    // 1. Bullet tracer streak (skip for melee knife / grenades / c4)
    if (
      weaponId !== 'knife' &&
      weaponId !== 'he' &&
      weaponId !== 'flash' &&
      weaponId !== 'smoke' &&
      weaponId !== 'c4' &&
      dist > 0.35
    ) {
      const dir = delta.clone().divideScalar(dist);
      // Push tracer start slightly ahead of muzzle so it reads crisply
      const lead = Math.min(0.4, dist * 0.2);
      const tStart = start.clone().addScaledVector(dir, lead);
      const tLen = Math.max(0.1, dist - lead);
      const mid = tStart.clone().addScaledVector(dir, tLen * 0.5);

      const isAwp = weaponId === 'awp';
      const isSuppressed = weaponId === 'm4a1' || weaponId === 'usp' || weaponId === 'mp5';
      const isShotgun = weaponId === 'nova' || weaponId === 'xm1014';
      const mat = new THREE.MeshBasicMaterial({
        color: isAwp ? '#fff9d6' : isSuppressed ? '#d8ecff' : isShotgun ? '#ffca66' : '#ffd87a',
        transparent: true,
        opacity: isAwp ? 0.92 : isSuppressed ? 0.58 : isShotgun ? 0.72 : 0.78,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });

      const mesh = new THREE.Mesh(this.tracerGeo, mat);
      mesh.position.copy(mid);
      const radiusScale = isAwp ? 2.1 : isSuppressed ? 0.75 : isShotgun ? 0.85 : 1.05;
      mesh.scale.set(radiusScale, tLen, radiusScale);
      mesh.quaternion.setFromUnitVectors(UP_VEC, dir);
      this.group.add(mesh);

      this.tracers.push({
        mesh,
        material: mat,
        age: 0,
        lifetime: isAwp ? 0.16 : isShotgun ? 0.065 : 0.085,
      });
    }

    // 2. Impact decal & spark/hit burst
    if (hitType === 'world') {
      const normal = hitNormal
        ? new THREE.Vector3(hitNormal.x, hitNormal.y, hitNormal.z).normalize()
        : start.clone().sub(end).normalize();
      if (normal.lengthSq() < 1e-4) {
        normal.set(0, 1, 0);
      }

      if (weaponId !== 'knife') {
        this.spawnBulletDecal(end, normal);
      }
      this.spawnImpactParticles(end, normal, 'world');
    } else if (hitType === 'body' || hitType === 'head') {
      const away = start.clone().sub(end).normalize();
      if (away.lengthSq() < 1e-4) away.set(0, 1, 0);
      this.spawnImpactParticles(end, away, hitType);
    }
  }

  private spawnBulletDecal(point: THREE.Vector3, normal: THREE.Vector3): void {
    // Enforce cap by recycling oldest decal
    while (this.decals.length >= MAX_DECALS) {
      const oldest = this.decals.shift();
      if (oldest) {
        this.group.remove(oldest.mesh);
        oldest.material.dispose();
      }
    }

    const mat = new THREE.MeshBasicMaterial({
      map: this.bulletHoleTex,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const mesh = new THREE.Mesh(this.decalGeo, mat);
    mesh.position.copy(point).addScaledVector(normal, 0.012);

    // Orient plane (+Z) to face along surface normal + random in-plane roll
    const quat = new THREE.Quaternion().setFromUnitVectors(Z_VEC, normal);
    const spin = new THREE.Quaternion().setFromAxisAngle(normal, Math.random() * Math.PI * 2);
    mesh.quaternion.copy(spin.multiply(quat));
    const s = 0.8 + Math.random() * 0.45;
    mesh.scale.set(s, s, 1);

    this.group.add(mesh);
    this.decals.push({
      mesh,
      material: mat,
      age: 0,
      lifetime: 18,
    });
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
    if (this.particles.length >= MAX_PARTICLES) {
      const oldest = this.particles.shift();
      if (oldest) {
        this.group.remove(oldest.mesh);
        oldest.material.dispose();
      }
    }

    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    const mesh = new THREE.Mesh(this.particleBoxGeo, mat);
    mesh.position.copy(pos);
    mesh.scale.setScalar(startScale);
    mesh.rotation.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
    this.group.add(mesh);

    this.particles.push({
      mesh,
      material: mat,
      vx,
      vy,
      vz,
      gravity,
      drag,
      age: 0,
      lifetime,
      startScale,
      endScale,
    });
  }

  private spawnImpactParticles(
    point: THREE.Vector3,
    normal: THREE.Vector3,
    kind: 'world' | 'body' | 'head',
  ): void {
    const count = kind === 'head' ? 14 : kind === 'body' ? 10 : 9;

    for (let i = 0; i < count; i++) {
      const spread = new THREE.Vector3(
        (Math.random() - 0.5) * 2,
        (Math.random() - 0.5) * 2,
        (Math.random() - 0.5) * 2,
      );
      const speed = kind === 'world' ? 2.2 + Math.random() * 4.5 : 1.6 + Math.random() * 3.6;
      const vel = normal
        .clone()
        .multiplyScalar(0.65 + Math.random() * 0.7)
        .addScaledVector(spread, 0.75)
        .normalize()
        .multiplyScalar(speed);

      if (kind === 'world') {
        const isSpark = i < 6;
        this.spawnParticle(
          point,
          vel.x,
          vel.y + 0.6,
          vel.z,
          isSpark ? (i % 2 === 0 ? '#ffd266' : '#ff8c2e') : '#b8b0a0',
          isSpark ? 0.18 + Math.random() * 0.14 : 0.28 + Math.random() * 0.18,
          isSpark ? 0.55 : 1.1,
          isSpark ? 0.1 : 2.1,
          isSpark ? 14 : 2.5,
          isSpark ? 2.5 : 4.5,
          isSpark,
        );
      } else {
        const isHeadSpark = kind === 'head' && i < 4;
        this.spawnParticle(
          point,
          vel.x,
          vel.y + 0.8,
          vel.z,
          isHeadSpark ? '#ffe078' : i % 2 === 0 ? '#cc1f26' : '#8f1116',
          isHeadSpark ? 0.22 : 0.28 + Math.random() * 0.16,
          isHeadSpark ? 0.85 : 0.95,
          0.18,
          12,
          2.2,
          isHeadSpark,
        );
      }
    }
  }

  syncGrenades(grenades: GrenadeSnapshot[], dt = 0.016): void {
    const activeIds = new Set<string>();

    for (let i = 0; i < grenades.length; i++) {
      const g = grenades[i];
      activeIds.add(g.id);

      let entry = this.grenades.get(g.id);
      if (!entry) {
        const built = createWeaponMesh(g.kind);
        built.group.scale.setScalar(1.35);
        built.group.traverse((obj) => {
          const m = obj as THREE.Mesh;
          if (m.isMesh) m.castShadow = true;
        });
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
        const trailPos = new THREE.Vector3(g.x, g.y, g.z);
        this.spawnParticle(
          trailPos,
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
      if (!activeIds.has(id)) {
        this.group.remove(entry.mesh);
        disposeObject3D(entry.mesh);
        this.grenades.delete(id);
      }
    }
  }

  spawnExplosion(pos: Vec3, kind: 'he' | 'flash'): void {
    const origin = new THREE.Vector3(pos.x, pos.y, pos.z);
    const expGroup = new THREE.Group();
    expGroup.position.copy(origin);

    const isHe = kind === 'he';

    const fireballMat = new THREE.MeshBasicMaterial({
      color: isHe ? '#ff8b24' : '#ffffff',
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const fireball = new THREE.Mesh(this.sphereGeo, fireballMat);
    fireball.scale.setScalar(0.25);
    expGroup.add(fireball);

    const ringMat = new THREE.MeshBasicMaterial({
      color: isHe ? '#ffd070' : '#cceeff',
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(this.ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.08;
    ring.scale.setScalar(0.3);
    expGroup.add(ring);

    const lifetime = isHe ? 0.58 : 0.26;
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

    this.group.add(expGroup);
    this.explosions.push({
      group: expGroup,
      fireball,
      fireballMat,
      ring,
      ringMat,
      kind,
      age: 0,
      lifetime,
    });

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
          0.15,
          17,
          1.4,
          i % 3 !== 2,
        );
      }
      // Rising dark smoke plumes
      for (let i = 0; i < 10; i++) {
        const theta = Math.random() * Math.PI * 2;
        const spd = 0.8 + Math.random() * 2.4;
        this.spawnParticle(
          origin.clone().add(new THREE.Vector3(0, 0.2, 0)),
          Math.cos(theta) * spd,
          1.6 + Math.random() * 2.2,
          Math.sin(theta) * spd,
          '#47433e',
          0.85 + Math.random() * 0.45,
          4.2,
          11.0,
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
          0.08,
          4,
          3.2,
          true,
        );
      }
    }
  }

  /** Massive C4 bomb site detonation fireball, twin shockwave, smoke mushroom & debris. */
  spawnC4Explosion(pos: Vec3): void {
    const origin = new THREE.Vector3(pos.x, pos.y, pos.z);
    const expGroup = new THREE.Group();
    expGroup.position.copy(origin);

    const fireballMat = new THREE.MeshBasicMaterial({
      color: '#ff962e',
      transparent: true,
      opacity: 0.98,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const fireball = new THREE.Mesh(this.sphereGeo, fireballMat);
    fireball.scale.setScalar(0.6);
    expGroup.add(fireball);

    const ringMat = new THREE.MeshBasicMaterial({
      color: '#ffe08a',
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(this.ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.12;
    ring.scale.setScalar(0.8);
    expGroup.add(ring);

    const c4Lifetime = 1.45;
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

    this.group.add(expGroup);
    this.explosions.push({
      group: expGroup,
      fireball,
      fireballMat,
      ring,
      ringMat,
      kind: 'c4',
      age: 0,
      lifetime: c4Lifetime,
    });

    // Intense outward flying incandescent debris
    for (let i = 0; i < 42; i++) {
      const theta = Math.random() * Math.PI * 2;
      const elev = 0.15 + Math.random() * 1.1;
      const spd = 7.5 + Math.random() * 14;
      this.spawnParticle(
        origin.clone().add(new THREE.Vector3(0, 0.3, 0)),
        Math.cos(theta) * Math.cos(elev) * spd,
        Math.sin(elev) * spd + 3.2,
        Math.sin(theta) * Math.cos(elev) * spd,
        i % 3 === 0 ? '#fff4b0' : i % 3 === 1 ? '#ff7418' : '#3a322c',
        0.75 + Math.random() * 0.65,
        i % 3 === 2 ? 3.2 : 2.1,
        0.2,
        18,
        1.1,
        i % 3 !== 2,
      );
    }

    // Thick rising blast smoke plume
    for (let i = 0; i < 18; i++) {
      const theta = Math.random() * Math.PI * 2;
      const spd = 1.5 + Math.random() * 4.5;
      this.spawnParticle(
        origin.clone().add(new THREE.Vector3(0, 0.5, 0)),
        Math.cos(theta) * spd,
        3.5 + Math.random() * 4.5,
        Math.sin(theta) * spd,
        i % 2 === 0 ? '#3f3a35' : '#575049',
        1.5 + Math.random() * 0.8,
        8.5,
        24.0,
        -1.5,
        2.1,
        false,
      );
    }
  }

  /**
   * Sync multi-layer volumetric smoke clouds (`SmokeSnapshot[]`) that genuinely block 3D vision.
   * Blooms smoothly over 1.2s and fades out over the final 2.5s.
   */
  syncSmokes(smokes: SmokeSnapshot[]): void {
    const activeIds = new Set<string>();

    for (let i = 0; i < smokes.length; i++) {
      const s = smokes[i];
      activeIds.add(s.id);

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
      if (!activeIds.has(id)) {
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
    const tones = ['#cfd5dc', '#bfc7cf', '#dae0e6', '#b2bbc4'];

    // 18 layered sprites arranged in a solid ground-hugging dome so sightlines are fully occluded
    const puffSpecs: Array<{ ox: number; oy: number; oz: number; scale: number; opacity: number }> = [
      // Dense central core blocks direct eye-level sightlines
      { ox: 0, oy: 1.35, oz: 0, scale: r * 1.35, opacity: 0.96 },
      { ox: 0, oy: 2.35, oz: 0, scale: r * 1.18, opacity: 0.92 },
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
        opacity: 0.9,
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
        opacity: 0.85,
      });
    }

    for (let i = 0; i < puffSpecs.length; i++) {
      const spec = puffSpecs[i];
      const mat = new THREE.SpriteMaterial({
        map: this.smokePuffTex,
        color: tones[i % tones.length],
        transparent: true,
        opacity: 0.01,
        depthWrite: false,
      });
      mat.rotation = rng() * Math.PI * 2;
      const sprite = new THREE.Sprite(mat);
      sprite.position.set(spec.ox, spec.oy, spec.oz);
      sprite.scale.set(spec.scale, spec.scale, 1);
      sprite.renderOrder = 4;
      group.add(sprite);

      puffs.push({
        sprite,
        material: mat,
        baseOffset: new THREE.Vector3(spec.ox, spec.oy, spec.oz),
        baseScale: spec.scale,
        baseOpacity: spec.opacity,
        swirlSpeed: (rng() > 0.5 ? 1 : -1) * (0.12 + rng() * 0.16),
        phase: rng() * Math.PI * 2,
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
    for (let i = 0; i < entry.puffs.length; i++) {
      entry.puffs[i].material.dispose();
    }
    entry.group.clear();
  }

  /**
   * Sync 3D ground C4 bomb mesh (visible when dropped, planted, or defused).
   * Accelerates red LED & point-light blink cadence as fuseRemainingSec approaches 0.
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
      this.c4LedLight.intensity = 0;
      return;
    }

    if (!this.worldBomb) {
      const root = new THREE.Group();
      root.name = 'world_c4_bomb';
      const built = createWeaponMesh('c4');
      built.group.scale.setScalar(1.48);
      built.group.traverse((obj) => {
        const m = obj as THREE.Mesh;
        if (m.isMesh) m.castShadow = true;
      });
      root.add(built.group);

      const ledMat = new THREE.MeshBasicMaterial({
        color: '#ff2424',
        transparent: true,
        opacity: 0.95,
      });
      const ledMesh = new THREE.Mesh(this.sphereGeo, ledMat);
      ledMesh.scale.setScalar(0.022);
      ledMesh.position.set(0.056, 0.085, -0.045);
      root.add(ledMesh);

      this.group.add(root);
      this.worldBomb = {
        root,
        model: built.group,
        ledMesh,
        ledMat,
        blinkTimer: 0,
        blinkOn: true,
      };
    }

    this.worldBomb.root.visible = true;
    this.worldBomb.root.position.set(bomb.x, bomb.y + 0.045, bomb.z);
    this.c4LedLight.position.set(bomb.x + 0.056, bomb.y + 0.205, bomb.z - 0.045);
  }

  update(dt: number): void {
    const safeDt = Math.max(0, Math.min(0.1, dt));

    // Update tracers
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const tr = this.tracers[i];
      tr.age += safeDt;
      if (tr.age >= tr.lifetime) {
        this.group.remove(tr.mesh);
        tr.material.dispose();
        this.tracers.splice(i, 1);
      } else {
        const t = tr.age / tr.lifetime;
        tr.material.opacity = (1 - t) * 0.85;
      }
    }

    // Update decals (fade out in final 2 seconds)
    for (let i = this.decals.length - 1; i >= 0; i--) {
      const dec = this.decals[i];
      dec.age += safeDt;
      if (dec.age >= dec.lifetime) {
        this.group.remove(dec.mesh);
        dec.material.dispose();
        this.decals.splice(i, 1);
      } else if (dec.age > dec.lifetime - 2.0) {
        dec.material.opacity = ((dec.lifetime - dec.age) / 2.0) * 0.9;
      }
    }

    // Update particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.age += safeDt;
      if (p.age >= p.lifetime) {
        this.group.remove(p.mesh);
        p.material.dispose();
        this.particles.splice(i, 1);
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

        const scale = p.startScale + (p.endScale - p.startScale) * t;
        p.mesh.scale.setScalar(Math.max(0.01, scale));
        p.material.opacity = (1 - t) * 0.9;
      }
    }

    // Update explosions
    for (let i = this.explosions.length - 1; i >= 0; i--) {
      const exp = this.explosions[i];
      exp.age += safeDt;
      if (exp.age >= exp.lifetime) {
        this.group.remove(exp.group);
        exp.fireballMat.dispose();
        exp.ringMat.dispose();
        this.explosions.splice(i, 1);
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

    // Update pooled transient explosion lights
    for (let i = 0; i < this.explosionLightPool.length; i++) {
      const slot = this.explosionLightPool[i];
      if (!slot.active) continue;
      slot.age += safeDt;
      if (slot.age >= slot.lifetime) {
        slot.active = false;
        slot.light.intensity = 0;
      } else {
        const t = slot.age / slot.lifetime;
        slot.light.intensity = slot.peak * Math.pow(1 - t, slot.falloffPower);
      }
    }

    // Update volumetric smoke clouds (1.2s smooth bloom, organic swirl, final 2.5s fade-out)
    for (const entry of this.smokes.values()) {
      entry.remainingSec = Math.max(0, entry.remainingSec - safeDt);
      const elapsed = Math.max(0, entry.maxDurationSec - entry.remainingSec);
      const bloomRaw = Math.min(1, elapsed / 1.2);
      const bloom = 1 - Math.pow(1 - bloomRaw, 3);
      const fadeOut = entry.remainingSec < 2.5 ? Math.max(0, entry.remainingSec / 2.5) : 1;
      const liftDrift = (1 - fadeOut) * 0.85;

      for (let i = 0; i < entry.puffs.length; i++) {
        const puff = entry.puffs[i];
        puff.phase += safeDt;
        puff.material.rotation += puff.swirlSpeed * safeDt;
        const spread = 0.28 + 0.72 * bloom;
        const bobX = Math.sin(puff.phase * 0.65 + i) * 0.14;
        const bobY = Math.cos(puff.phase * 0.55 + i * 0.7) * 0.1;
        const bobZ = Math.cos(puff.phase * 0.6 + i * 1.1) * 0.14;

        puff.sprite.position.set(
          puff.baseOffset.x * spread + bobX,
          puff.baseOffset.y * (0.45 + 0.55 * bloom) + bobY + liftDrift,
          puff.baseOffset.z * spread + bobZ,
        );
        const curScale = puff.baseScale * (0.38 + 0.62 * bloom) * (1 + (1 - fadeOut) * 0.18);
        puff.sprite.scale.set(curScale, curScale, 1);
        puff.material.opacity = puff.baseOpacity * Math.min(1, bloomRaw * 1.4) * fadeOut;
      }
    }

    // Update planted/dropped/defused world C4 blinking LED & point light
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
        this.worldBomb.ledMat.color.set('#ff2424');
        this.worldBomb.ledMat.opacity = 0.25 + pulseFrac * 0.75;
        this.worldBomb.ledMesh.scale.setScalar(0.018 + pulseFrac * 0.018);
        this.c4LedLight.color.set('#ff2222');
        this.c4LedLight.intensity = pulseFrac * (2.6 + urgency * 2.2);
      } else if (state === 'defused') {
        this.worldBomb.ledMat.color.set('#38bdf8');
        this.worldBomb.ledMat.opacity = 0.9;
        this.worldBomb.ledMesh.scale.setScalar(0.02);
        this.c4LedLight.color.set('#38bdf8');
        this.c4LedLight.intensity = 1.2;
      } else {
        // Dropped C4: gentle warm amber pulse so T players can spot it on ground
        this.worldBomb.blinkTimer += safeDt;
        const glow = 0.45 + 0.45 * Math.sin(this.worldBomb.blinkTimer * 3.8);
        this.worldBomb.ledMat.color.set('#f59e0b');
        this.worldBomb.ledMat.opacity = 0.35 + glow * 0.65;
        this.worldBomb.ledMesh.scale.setScalar(0.02);
        this.c4LedLight.color.set('#f59e0b');
        this.c4LedLight.intensity = glow * 1.4;
      }
    }
  }

  clearAll(): void {
    for (const tr of this.tracers) {
      this.group.remove(tr.mesh);
      tr.material.dispose();
    }
    this.tracers.length = 0;

    for (const dec of this.decals) {
      this.group.remove(dec.mesh);
      dec.material.dispose();
    }
    this.decals.length = 0;

    for (const p of this.particles) {
      this.group.remove(p.mesh);
      p.material.dispose();
    }
    this.particles.length = 0;

    for (const exp of this.explosions) {
      this.group.remove(exp.group);
      exp.fireballMat.dispose();
      exp.ringMat.dispose();
    }
    this.explosions.length = 0;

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
      this.group.remove(this.worldBomb.root);
      disposeObject3D(this.worldBomb.model);
      this.worldBomb.ledMat.dispose();
      this.worldBomb = null;
    }

    // Reset pooled point lights to idle (0 intensity) without removing from scene graph
    this.c4LedLight.intensity = 0;
    for (let i = 0; i < this.explosionLightPool.length; i++) {
      const slot = this.explosionLightPool[i];
      slot.active = false;
      slot.age = 0;
      slot.light.intensity = 0;
    }
  }

  dispose(): void {
    this.clearAll();
    this.group.remove(this.c4LedLight);
    this.c4LedLight.dispose();
    for (let i = 0; i < this.explosionLightPool.length; i++) {
      const slot = this.explosionLightPool[i];
      this.group.remove(slot.light);
      slot.light.dispose();
    }
    this.explosionLightPool.length = 0;
    this.tracerGeo.dispose();
    this.decalGeo.dispose();
    this.particleBoxGeo.dispose();
    this.sphereGeo.dispose();
    this.ringGeo.dispose();
    this.bulletHoleTex.dispose();
    this.smokePuffTex.dispose();
  }
}
