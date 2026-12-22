import * as THREE from 'three';
import { GRENADE_CONFIG } from '../../shared/config';
import type { GrenadeWeaponId } from '../../shared/weapons';
import type { Vec3 } from '../../shared/maps';
import type { GrenadeSnapshot } from '../../shared/protocol';
import type { WeaponId } from '../../shared/weapons';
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
  light: THREE.PointLight;
  lightPeak: number;
  kind: GrenadeWeaponId;
  age: number;
  lifetime: number;
}

interface ZoneEntry {
  group: THREE.Group;
  materials: Array<{ mat: THREE.MeshBasicMaterial; baseOpacity: number }>;
  light: THREE.PointLight | null;
  lightPeak: number;
  kind: 'smoke' | 'fire';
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

const MAX_DECALS = 64;
const MAX_PARTICLES = 180;
const UP_VEC = new THREE.Vector3(0, 1, 0);
const Z_VEC = new THREE.Vector3(0, 0, 1);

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
  private readonly zones: ZoneEntry[] = [];
  private readonly grenades = new Map<string, GrenadeVisualEntry>();
  private readonly casings: Array<{
    mesh: THREE.Mesh;
    vx: number;
    vy: number;
    vz: number;
    age: number;
    lifetime: number;
  }> = [];

  // Shared reusable geometries & textures
  private readonly tracerGeo: THREE.CylinderGeometry;
  private readonly decalGeo: THREE.PlaneGeometry;
  private readonly particleBoxGeo: THREE.BoxGeometry;
  private readonly sphereGeo: THREE.SphereGeometry;
  private readonly ringGeo: THREE.RingGeometry;
  private readonly bulletHoleTex: THREE.CanvasTexture;
  private readonly casingGeo: THREE.BoxGeometry;
  private readonly casingMat: THREE.MeshBasicMaterial;

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'effects_root';

    this.tracerGeo = new THREE.CylinderGeometry(0.011, 0.011, 1, 5, 1, true);
    this.decalGeo = new THREE.PlaneGeometry(0.16, 0.16);
    this.particleBoxGeo = new THREE.BoxGeometry(0.06, 0.06, 0.06);
    this.sphereGeo = new THREE.SphereGeometry(1, 16, 12);
    this.ringGeo = new THREE.RingGeometry(0.65, 1.0, 28);
    this.bulletHoleTex = createBulletHoleTexture();
    this.casingGeo = new THREE.BoxGeometry(0.018, 0.018, 0.032);
    this.casingMat = new THREE.MeshBasicMaterial({ color: '#d9b25f' });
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
    const isGrenade = weaponId === 'he' || weaponId === 'flash' || weaponId === 'smoke' || weaponId === 'molotov' || weaponId === 'incendiary' || weaponId === 'decoy';

    // 1. Bullet tracer streak (skip for melee knife / grenades)
    if (weaponId !== 'knife' && !isGrenade && dist > 0.35) {
      const dir = delta.clone().divideScalar(dist);
      // Push tracer start slightly ahead of muzzle so it reads crisply
      const lead = Math.min(0.4, dist * 0.2);
      const tStart = start.clone().addScaledVector(dir, lead);
      const tLen = Math.max(0.1, dist - lead);
      const mid = tStart.clone().addScaledVector(dir, tLen * 0.5);

      const isAwp = weaponId === 'awp';
      const isSuppressed = weaponId === 'm4a1' || weaponId === 'usp';
      const mat = new THREE.MeshBasicMaterial({
        color: isAwp ? '#fff9d6' : isSuppressed ? '#d8ecff' : '#ffd87a',
        transparent: true,
        opacity: isAwp ? 0.92 : isSuppressed ? 0.58 : 0.78,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });

      const mesh = new THREE.Mesh(this.tracerGeo, mat);
      mesh.position.copy(mid);
      const radiusScale = isAwp ? 2.1 : isSuppressed ? 0.75 : 1.05;
      mesh.scale.set(radiusScale, tLen, radiusScale);
      mesh.quaternion.setFromUnitVectors(UP_VEC, dir);
      this.group.add(mesh);

      this.tracers.push({
        mesh,
        material: mat,
        age: 0,
        lifetime: isAwp ? 0.16 : 0.085,
      });
    }

    // 1b. Ejected brass shell casing for firearms
    if (weaponId !== 'knife' && !isGrenade) {
      this.spawnShellCasing(start, delta, weaponId);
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

  private spawnShellCasing(start: THREE.Vector3, shotDelta: THREE.Vector3, weaponId: WeaponId): void {
    while (this.casings.length >= 28) {
      const oldest = this.casings.shift();
      if (oldest) this.group.remove(oldest.mesh);
    }
    const mesh = new THREE.Mesh(this.casingGeo, this.casingMat);
    const dir = shotDelta.clone();
    if (dir.lengthSq() < 1e-4) dir.set(0, 0, -1);
    dir.normalize();
    // Eject up/right relative to the shot line
    const side = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
    mesh.position.set(
      start.x - dir.x * 0.25 + side.x * 0.12,
      start.y + 0.05,
      start.z - dir.z * 0.25 + side.z * 0.12,
    );
    mesh.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, 0);
    this.group.add(mesh);
    const power = weaponId === 'awp' ? 1.6 : weaponId === 'deagle' ? 1.35 : 1.1;
    this.casings.push({
      mesh,
      vx: side.x * power + (Math.random() - 0.5) * 0.3,
      vy: 1.1 + Math.random() * 0.4,
      vz: side.z * power + (Math.random() - 0.5) * 0.3,
      age: 0,
      lifetime: 1.15,
    });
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
          g.kind === 'flash' ? '#d4e8ff' : g.kind === 'smoke' ? '#e3e6e8' : g.kind === 'molotov' || g.kind === 'incendiary' ? '#ffb066' : '#c9c4b8',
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

  spawnExplosion(pos: Vec3, kind: GrenadeWeaponId): void {
    const origin = new THREE.Vector3(pos.x, pos.y, pos.z);

    if (kind === 'smoke') {
      const group = new THREE.Group();
      group.position.set(origin.x, origin.y + 1.2, origin.z);
      const mats: Array<{ mat: THREE.MeshBasicMaterial; baseOpacity: number }> = [];
      const offsets: Array<[number, number, number, number]> = [
        [0, 0, 0, 1],
        [0.5, 0.15, 0.2, 0.78],
        [-0.45, -0.1, -0.3, 0.82],
        [0.15, -0.25, -0.5, 0.75],
        [-0.3, 0.3, 0.45, 0.72],
      ];
      for (const [ox, oy, oz, sMul] of offsets) {
        const mat = new THREE.MeshBasicMaterial({ color: '#c3c7cb', transparent: true, opacity: 0.82, depthWrite: false });
        const mesh = new THREE.Mesh(this.sphereGeo, mat);
        mesh.position.set(ox * GRENADE_CONFIG.smokeRadiusM, oy * GRENADE_CONFIG.smokeRadiusM, oz * GRENADE_CONFIG.smokeRadiusM);
        mesh.scale.setScalar(GRENADE_CONFIG.smokeRadiusM * sMul);
        group.add(mesh);
        mats.push({ mat, baseOpacity: 0.82 });
      }
      this.group.add(group);
      this.zones.push({
        group,
        materials: mats,
        light: null,
        lightPeak: 0,
        kind: 'smoke',
        age: 0,
        lifetime: GRENADE_CONFIG.smokeDurationSec,
      });
      // Puff of gray particles on deployment
      for (let i = 0; i < 16; i++) {
        const theta = Math.random() * Math.PI * 2;
        const spd = 1.5 + Math.random() * 3;
        this.spawnParticle(origin.clone().add(new THREE.Vector3(0, 0.6, 0)), Math.cos(theta) * spd, 0.8 + Math.random() * 1.4, Math.sin(theta) * spd, '#d5d8db', 0.6 + Math.random() * 0.5, 3.2, GRENADE_CONFIG.smokeDurationSec * 0.6, -0.1, 1.8, false);
      }
      return;
    }

    if (kind === 'molotov' || kind === 'incendiary') {
      const group = new THREE.Group();
      group.position.set(origin.x, origin.y + 0.06, origin.z);
      const mats: Array<{ mat: THREE.MeshBasicMaterial; baseOpacity: number }> = [];
      const discMat = new THREE.MeshBasicMaterial({
        color: '#ff7a1f',
        transparent: true,
        opacity: 0.55,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const disc = new THREE.Mesh(this.ringGeo, discMat);
      disc.rotation.x = -Math.PI / 2;
      disc.scale.setScalar(GRENADE_CONFIG.fireRadiusM * 1.02);
      group.add(disc);
      mats.push({ mat: discMat, baseOpacity: 0.55 });
      const coreMat = new THREE.MeshBasicMaterial({ color: '#ffd36b', transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
      const core = new THREE.Mesh(this.ringGeo, coreMat);
      core.rotation.x = -Math.PI / 2;
      core.position.y = 0.02;
      core.scale.setScalar(GRENADE_CONFIG.fireRadiusM * 0.55);
      group.add(core);
      mats.push({ mat: coreMat, baseOpacity: 0.6 });
      const light = new THREE.PointLight('#ff8a3a', 7, 14);
      light.position.y = 0.8;
      group.add(light);
      this.group.add(group);
      this.zones.push({
        group,
        materials: mats,
        light,
        lightPeak: 7,
        kind: 'fire',
        age: 0,
        lifetime: GRENADE_CONFIG.fireDurationSec,
      });
      for (let i = 0; i < 18; i++) {
        const theta = Math.random() * Math.PI * 2;
        const r = Math.random() * GRENADE_CONFIG.fireRadiusM * 0.8;
        this.spawnParticle(
          new THREE.Vector3(origin.x + Math.cos(theta) * r, origin.y + 0.15, origin.z + Math.sin(theta) * r),
          (Math.random() - 0.5) * 0.3,
          1.2 + Math.random() * 1.2,
          (Math.random() - 0.5) * 0.3,
          i % 2 === 0 ? '#ff9a2e' : '#ffd36b',
          0.35 + Math.random() * 0.3,
          0.9,
          0.5,
          0.6,
          2.4,
          true,
        );
      }
      return;
    }

    const expGroup = new THREE.Group();
    expGroup.position.copy(origin);

    const isHe = kind === 'he';
    const isDecoy = kind === 'decoy';

    const fireballMat = new THREE.MeshBasicMaterial({
      color: isHe ? '#ff8b24' : isDecoy ? '#c9c4b8' : '#ffffff',
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const fireball = new THREE.Mesh(this.sphereGeo, fireballMat);
    fireball.scale.setScalar(0.25);
    expGroup.add(fireball);

    const ringMat = new THREE.MeshBasicMaterial({
      color: isHe ? '#ffd070' : isDecoy ? '#d9d4c8' : '#cceeff',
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

    const lightPeak = isHe ? 14 : 18;
    const light = new THREE.PointLight(isHe ? '#ff9436' : '#e8f6ff', lightPeak, isHe ? 18 : 20);
    light.position.y = 0.4;
    expGroup.add(light);

    this.group.add(expGroup);
    this.explosions.push({
      group: expGroup,
      fireball,
      fireballMat,
      ring,
      ringMat,
      light,
      lightPeak,
      kind,
      age: 0,
      lifetime: isHe ? 0.58 : isDecoy ? 0.22 : 0.26,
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

    // Update shell casings
    for (let i = this.casings.length - 1; i >= 0; i--) {
      const c = this.casings[i];
      c.age += safeDt;
      if (c.age >= c.lifetime) {
        this.group.remove(c.mesh);
        this.casings.splice(i, 1);
      } else {
        c.vy -= 9.0 * safeDt;
        c.mesh.position.x += c.vx * safeDt;
        c.mesh.position.y += c.vy * safeDt;
        c.mesh.position.z += c.vz * safeDt;
        c.mesh.rotation.x += safeDt * 14;
        c.mesh.rotation.z += safeDt * 9;
        if (c.mesh.position.y < 0.02) {
          c.mesh.position.y = 0.02;
          c.vy = Math.abs(c.vy) * 0.3;
          c.vx *= 0.5;
          c.vz *= 0.5;
        }
      }
    }

    // Update lingering smoke / fire zones
    for (let i = this.zones.length - 1; i >= 0; i--) {
      const zone = this.zones[i];
      zone.age += safeDt;
      if (zone.age >= zone.lifetime) {
        this.group.remove(zone.group);
        for (const m of zone.materials) m.mat.dispose();
        this.zones.splice(i, 1);
        continue;
      }
      const fadeIn = Math.min(1, zone.age / 0.35);
      const fadeOut = Math.min(1, (zone.lifetime - zone.age) / 1.4);
      const alpha = Math.min(fadeIn, fadeOut);
      for (const m of zone.materials) {
        m.mat.opacity = m.baseOpacity * alpha;
      }
      if (zone.kind === 'fire') {
        const pulse = 0.85 + 0.15 * Math.sin(zone.age * 14);
        zone.group.scale.setScalar(pulse);
        if (zone.light) zone.light.intensity = zone.lightPeak * alpha * pulse;
        if (Math.random() < safeDt * 28) {
          const theta = Math.random() * Math.PI * 2;
          const r = Math.random() * GRENADE_CONFIG.fireRadiusM * 0.75;
          const p = zone.group.position;
          this.spawnParticle(new THREE.Vector3(p.x + Math.cos(theta) * r, p.y + 0.1, p.z + Math.sin(theta) * r), (Math.random() - 0.5) * 0.25, 1.0 + Math.random() * 1.0, (Math.random() - 0.5) * 0.25, Math.random() < 0.5 ? '#ff9a2e' : '#ffd36b', 0.3 + Math.random() * 0.25, 0.8, 0.45, 0.4, 2.2, true);
        }
      } else {
        zone.group.rotation.y += safeDt * 0.12;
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
        if (exp.kind === 'he') {
          exp.fireball.scale.setScalar(0.35 + easeOut * 3.1);
          exp.fireballMat.opacity = Math.max(0, (1 - t) * 0.92);
          exp.ring.scale.setScalar(0.4 + easeOut * 5.8);
          exp.ringMat.opacity = Math.max(0, (1 - t) * 0.72);
          exp.light.intensity = exp.lightPeak * Math.pow(1 - t, 2);
        } else {
          exp.fireball.scale.setScalar(0.3 + easeOut * 2.4);
          exp.fireballMat.opacity = Math.max(0, (1 - t) * 0.98);
          exp.ring.scale.setScalar(0.3 + easeOut * 3.8);
          exp.ringMat.opacity = Math.max(0, (1 - t) * 0.85);
          exp.light.intensity = exp.lightPeak * Math.pow(1 - t, 2.5);
        }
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

    for (const c of this.casings) {
      this.group.remove(c.mesh);
    }
    this.casings.length = 0;

    for (const exp of this.explosions) {
      this.group.remove(exp.group);
      exp.fireballMat.dispose();
      exp.ringMat.dispose();
    }
    this.explosions.length = 0;

    for (const zone of this.zones) {
      this.group.remove(zone.group);
      for (const m of zone.materials) m.mat.dispose();
    }
    this.zones.length = 0;

    for (const entry of this.grenades.values()) {
      this.group.remove(entry.mesh);
      disposeObject3D(entry.mesh);
    }
    this.grenades.clear();
  }

  dispose(): void {
    this.clearAll();
    this.tracerGeo.dispose();
    this.decalGeo.dispose();
    this.particleBoxGeo.dispose();
    this.sphereGeo.dispose();
    this.ringGeo.dispose();
    this.bulletHoleTex.dispose();
    this.casingGeo.dispose();
    this.casingMat.dispose();
  }
}
