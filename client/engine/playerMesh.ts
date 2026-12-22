import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  PLAYER_CROUCH_HEIGHT,
  PLAYER_HEIGHT,
} from '../../shared/physics';
import type { GameMode, Team } from '../../shared/protocol';
import type { WeaponId } from '../../shared/weapons';
import { createWeaponMesh, disposeObject3D, type BuiltWeaponMesh } from './viewmodel';

export interface InterpolatedPlayerRenderState {
  id: string;
  name: string;
  team: Team;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  crouched: boolean;
  alive: boolean;
  hp: number;
  weaponId: WeaponId;
  vx?: number;
  vy?: number;
  vz?: number;
  speed?: number;
  onGround?: boolean;
  reloading?: boolean;
  scoped?: boolean;
}

const FFA_ACCENTS = [
  '#e05252',
  '#2bb673',
  '#e6a92e',
  '#9b5de5',
  '#22b8cf',
  '#f0713a',
  '#ec4899',
  '#84cc16',
];

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

interface CharacterPalette {
  vest: string;
  shirt: string;
  pants: string;
  accent: string;
  helmet: string;
  skin: string;
  boots: string;
  visor: string;
}

function getPaletteForPlayer(team: Team, playerId: string): CharacterPalette {
  if (team === 'ct') {
    return {
      vest: '#1d395c',
      shirt: '#284569',
      pants: '#2e3846',
      accent: '#4a8cd4',
      helmet: '#183252',
      skin: '#cfa284',
      boots: '#1b1f24',
      visor: '#1e334f',
    };
  }
  if (team === 't') {
    return {
      vest: '#7b6445',
      shirt: '#c4a474',
      pants: '#404533',
      accent: '#c96828',
      helmet: '#3a342c',
      skin: '#cf9e7c',
      boots: '#241f1a',
      visor: '#242428',
    };
  }
  const accent = FFA_ACCENTS[hashString(playerId) % FFA_ACCENTS.length];
  return {
    vest: '#343c47',
    shirt: '#47515e',
    pants: '#282e36',
    accent,
    helmet: '#2a313b',
    skin: '#cfa182',
    boots: '#191d22',
    visor: '#1e2b3e',
  };
}

const STAND_CROUCH_DELTA = PLAYER_HEIGHT - PLAYER_CROUCH_HEIGHT; // 0.60m

// Module-level shared geometry & material caches for RemotePlayerMesh (zero per-player geometry allocations)
const sharedBoxGeoCache = new Map<string, THREE.BoxGeometry>();
const sharedCylGeoCache = new Map<string, THREE.CylinderGeometry>();

function getSharedBoxGeo(w: number, h: number, d: number): THREE.BoxGeometry {
  const key = `${w}|${h}|${d}`;
  let geo = sharedBoxGeoCache.get(key);
  if (!geo) {
    geo = new THREE.BoxGeometry(w, h, d);
    geo.userData.sharedGeometry = true;
    sharedBoxGeoCache.set(key, geo);
  }
  return geo;
}

function getSharedCylGeo(rt: number, rb: number, h: number, segs: number): THREE.CylinderGeometry {
  const key = `${rt}|${rb}|${h}|${segs}`;
  let geo = sharedCylGeoCache.get(key);
  if (!geo) {
    geo = new THREE.CylinderGeometry(rt, rb, h, segs);
    geo.userData.sharedGeometry = true;
    sharedCylGeoCache.set(key, geo);
  }
  return geo;
}

interface BoxPartSpec {
  w: number;
  h: number;
  d: number;
  x: number;
  y: number;
  z: number;
  rx?: number;
  ry?: number;
  rz?: number;
}

const TMP_MERGE_MATRIX = new THREE.Matrix4();
const TMP_MERGE_POS = new THREE.Vector3();
const TMP_MERGE_EULER = new THREE.Euler();
const TMP_MERGE_QUAT = new THREE.Quaternion();
const TMP_MERGE_SCALE = new THREE.Vector3(1, 1, 1);

function buildMergedSharedBoxes(specs: readonly BoxPartSpec[]): THREE.BufferGeometry {
  const geoms: THREE.BufferGeometry[] = [];
  for (let i = 0; i < specs.length; i++) {
    const s = specs[i];
    const g = new THREE.BoxGeometry(s.w, s.h, s.d);
    TMP_MERGE_POS.set(s.x, s.y, s.z);
    TMP_MERGE_EULER.set(s.rx ?? 0, s.ry ?? 0, s.rz ?? 0);
    TMP_MERGE_QUAT.setFromEuler(TMP_MERGE_EULER);
    TMP_MERGE_MATRIX.compose(TMP_MERGE_POS, TMP_MERGE_QUAT, TMP_MERGE_SCALE);
    g.applyMatrix4(TMP_MERGE_MATRIX);
    geoms.push(g);
  }
  if (geoms.length === 1) {
    geoms[0].userData.sharedGeometry = true;
    return geoms[0];
  }
  const merged = mergeGeometries(geoms, false) as THREE.BufferGeometry | null;
  if (merged) {
    for (let i = 0; i < geoms.length; i++) geoms[i].dispose();
    merged.userData.sharedGeometry = true;
    return merged;
  }
  geoms[0].userData.sharedGeometry = true;
  return geoms[0];
}

interface SharedCharacterGeometries {
  torsoVestAndPack: THREE.BufferGeometry;
  torsoPouches: THREE.BufferGeometry;
  torsoAccents: THREE.BufferGeometry;
  aimArmSleeves: THREE.BufferGeometry;
  aimArmGloves: THREE.BufferGeometry;
  muzzleFlashGeo: THREE.BufferGeometry;
  muzzleFlashMat: THREE.MeshBasicMaterial;
}

let sharedCharAssets: SharedCharacterGeometries | null = null;

function getSharedCharacterAssets(): SharedCharacterGeometries {
  if (!sharedCharAssets) {
    // Merge cone + flash core into 1 draw call for remote muzzle flash
    const cone = new THREE.ConeGeometry(0.09, 0.28, 7, 1, true);
    TMP_MERGE_POS.set(0, 0, -0.14);
    TMP_MERGE_EULER.set(-Math.PI / 2, 0, 0);
    TMP_MERGE_QUAT.setFromEuler(TMP_MERGE_EULER);
    TMP_MERGE_MATRIX.compose(TMP_MERGE_POS, TMP_MERGE_QUAT, TMP_MERGE_SCALE);
    cone.applyMatrix4(TMP_MERGE_MATRIX);

    const core = new THREE.SphereGeometry(0.065, 6, 6);
    const flashMerged = mergeGeometries([cone, core], false) as THREE.BufferGeometry | null;
    if (flashMerged) {
      cone.dispose();
      core.dispose();
      flashMerged.userData.sharedGeometry = true;
    } else {
      cone.userData.sharedGeometry = true;
    }

    const flashMat = new THREE.MeshBasicMaterial({
      color: '#ffba42',
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    flashMat.userData.sharedMaterial = true;

    sharedCharAssets = {
      // Tactical chest armor vest + back gear pack share vestMat
      torsoVestAndPack: buildMergedSharedBoxes([
        { w: 0.43, h: 0.42, d: 0.27, x: 0, y: 0.27, z: 0 },
        { w: 0.28, h: 0.34, d: 0.12, x: 0, y: 0.29, z: 0.175 },
      ]),
      // 3 front chest ammo pouches share bootsMat
      torsoPouches: buildMergedSharedBoxes([
        { w: 0.08, h: 0.12, d: 0.055, x: -0.11, y: 0.19, z: -0.155 },
        { w: 0.08, h: 0.12, d: 0.055, x: 0, y: 0.19, z: -0.155 },
        { w: 0.08, h: 0.12, d: 0.055, x: 0.11, y: 0.19, z: -0.155 },
      ]),
      // Chest team accent stripe + left/right shoulder pads share accentMat
      torsoAccents: buildMergedSharedBoxes([
        { w: 0.32, h: 0.055, d: 0.285, x: 0, y: 0.39, z: 0 },
        { w: 0.12, h: 0.14, d: 0.22, x: -0.245, y: 0.45, z: 0 },
        { w: 0.12, h: 0.14, d: 0.22, x: 0.245, y: 0.45, z: 0 },
      ]),
      // All 4 aim-arm sleeve segments share shirtMat
      aimArmSleeves: buildMergedSharedBoxes([
        { w: 0.11, h: 0.11, d: 0.28, x: 0.24, y: -0.04, z: -0.12, rx: 0.15, ry: 0.15 },
        { w: 0.095, h: 0.095, d: 0.24, x: 0.2, y: -0.08, z: -0.28, rx: 0.06, ry: 0.18 },
        { w: 0.11, h: 0.11, d: 0.28, x: -0.23, y: -0.04, z: -0.13, rx: 0.18, ry: -0.32 },
        { w: 0.095, h: 0.095, d: 0.29, x: -0.04, y: -0.08, z: -0.36, rx: 0.08, ry: -0.68 },
      ]),
      // Both tactical gloves share bootsMat
      aimArmGloves: buildMergedSharedBoxes([
        { w: 0.085, h: 0.085, d: 0.095, x: 0.18, y: -0.1, z: -0.35 },
        { w: 0.085, h: 0.085, d: 0.095, x: 0.14, y: -0.08, z: -0.5 },
      ]),
      muzzleFlashGeo: flashMerged ?? cone,
      muzzleFlashMat: flashMat,
    };
  }
  return sharedCharAssets;
}

type HeadMatSlot = 'skin' | 'helmet' | 'vest' | 'accent' | 'visor';

interface SharedHeadPart {
  geometry: THREE.BufferGeometry;
  matSlot: HeadMatSlot;
  castShadow: boolean;
}

const sharedHeadPartCache = new Map<'ct' | 't' | 'ffa', readonly SharedHeadPart[]>();

function getSharedHeadParts(team: Team): readonly SharedHeadPart[] {
  const key: 'ct' | 't' | 'ffa' = team === 'ct' ? 'ct' : team === 't' ? 't' : 'ffa';
  let parts = sharedHeadPartCache.get(key);
  if (parts) return parts;

  const headBase = buildMergedSharedBoxes([
    { w: 0.24, h: 0.25, d: 0.24, x: 0, y: 0.14, z: 0 },
  ]);

  if (key === 'ct') {
    parts = [
      { geometry: headBase, matSlot: 'skin', castShadow: true },
      {
        geometry: buildMergedSharedBoxes([
          { w: 0.285, h: 0.16, d: 0.29, x: 0, y: 0.225, z: 0.01 },
          { w: 0.24, h: 0.055, d: 0.25, x: 0, y: 0.295, z: 0.01 },
        ]),
        matSlot: 'helmet',
        castShadow: true,
      },
      {
        geometry: buildMergedSharedBoxes([{ w: 0.25, h: 0.12, d: 0.25, x: 0, y: 0.085, z: 0 }]),
        matSlot: 'vest',
        castShadow: false,
      },
      {
        geometry: buildMergedSharedBoxes([{ w: 0.26, h: 0.085, d: 0.06, x: 0, y: 0.175, z: -0.115 }]),
        matSlot: 'visor',
        castShadow: false,
      },
      {
        geometry: buildMergedSharedBoxes([{ w: 0.05, h: 0.065, d: 0.295, x: 0, y: 0.285, z: 0.01 }]),
        matSlot: 'accent',
        castShadow: false,
      },
    ];
  } else if (key === 't') {
    parts = [
      { geometry: headBase, matSlot: 'skin', castShadow: true },
      {
        geometry: buildMergedSharedBoxes([
          { w: 0.265, h: 0.115, d: 0.265, x: 0, y: 0.24, z: 0.005 },
          { w: 0.25, h: 0.09, d: 0.25, x: 0, y: 0.065, z: -0.005 },
        ]),
        matSlot: 'helmet',
        castShadow: true,
      },
      {
        geometry: buildMergedSharedBoxes([
          { w: 0.275, h: 0.06, d: 0.275, x: 0, y: 0.22, z: 0.005 },
          { w: 0.08, h: 0.12, d: 0.055, x: 0, y: 0.17, z: 0.155, rx: 0.28 },
        ]),
        matSlot: 'accent',
        castShadow: false,
      },
      {
        geometry: buildMergedSharedBoxes([{ w: 0.22, h: 0.052, d: 0.045, x: 0, y: 0.16, z: -0.115 }]),
        matSlot: 'visor',
        castShadow: false,
      },
    ];
  } else {
    parts = [
      { geometry: headBase, matSlot: 'skin', castShadow: true },
      {
        geometry: buildMergedSharedBoxes([{ w: 0.28, h: 0.15, d: 0.28, x: 0, y: 0.225, z: 0.005 }]),
        matSlot: 'helmet',
        castShadow: true,
      },
      {
        geometry: buildMergedSharedBoxes([{ w: 0.08, h: 0.075, d: 0.295, x: 0, y: 0.28, z: 0.005 }]),
        matSlot: 'accent',
        castShadow: false,
      },
      {
        geometry: buildMergedSharedBoxes([{ w: 0.25, h: 0.075, d: 0.055, x: 0, y: 0.165, z: -0.115 }]),
        matSlot: 'visor',
        castShadow: false,
      },
    ];
  }

  sharedHeadPartCache.set(key, parts);
  return parts;
}

/**
 * Articulated low-poly CS-style character visual scaled to exact physics dimensions:
 * - Standing total height: PLAYER_HEIGHT (1.75m), head hitbox y=[1.43, 1.75]
 * - Crouched total height: PLAYER_CROUCH_HEIGHT (1.15m), head hitbox y=[0.83, 1.15]
 * - Local forward facing -Z so rotation.y = yaw matches shared/physics.ts 100%.
 */
export class RemotePlayerMesh {
  readonly id: string;
  readonly root: THREE.Group;

  private readonly fallPivot: THREE.Group;
  private readonly pelvisPivot: THREE.Group;
  private readonly torsoGroup: THREE.Group;
  private readonly headPivot: THREE.Group;
  private readonly leftLegPivot: THREE.Group;
  private readonly rightLegPivot: THREE.Group;
  private readonly leftShinPivot: THREE.Group;
  private readonly rightShinPivot: THREE.Group;
  private readonly weaponRigPivot: THREE.Group;
  private readonly weaponMount: THREE.Group;
  private readonly muzzleFlashGroup: THREE.Group;

  private readonly hitFlashMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly weaponCache = new Map<WeaponId, BuiltWeaponMesh>();

  // Teammate floating nametag sprite
  private readonly nametagSprite: THREE.Sprite;
  private readonly nametagCanvas: HTMLCanvasElement;
  private readonly nametagCtx: CanvasRenderingContext2D | null;
  private readonly nametagTexture: THREE.CanvasTexture;
  private lastTagKey = '';

  private currentTeam: Team;
  private currentWeaponId: WeaponId | null = null;
  private headSilhouetteGroup: THREE.Group | null = null;

  // Dynamic animation state
  private crouchAmount = 0;
  private reloadBlend = 0;
  private walkPhase = 0;
  private walkBlend = 0;
  private hitFlashTimer = 0;
  private muzzleFlashTimer = 0;
  private deathProgress = 0;
  private deathFallSign = 1;
  private wasAlive = true;

  private lastPos = new THREE.Vector3();
  private hasLastPos = false;

  // Materials updated on team change
  private readonly vestMat: THREE.MeshStandardMaterial;
  private readonly shirtMat: THREE.MeshStandardMaterial;
  private readonly pantsMat: THREE.MeshStandardMaterial;
  private readonly accentMat: THREE.MeshStandardMaterial;
  private readonly helmetMat: THREE.MeshStandardMaterial;
  private readonly skinMat: THREE.MeshStandardMaterial;
  private readonly bootsMat: THREE.MeshStandardMaterial;
  private readonly visorMat: THREE.MeshStandardMaterial;

  constructor(id: string, team: Team) {
    this.id = id;
    this.currentTeam = team;
    this.deathFallSign = hashString(id) % 2 === 0 ? 1 : -1;

    this.root = new THREE.Group();
    this.root.name = `player_${id}`;

    this.fallPivot = new THREE.Group();
    this.root.add(this.fallPivot);

    const pal = getPaletteForPlayer(team, id);
    this.vestMat = this.trackMat(new THREE.MeshStandardMaterial({ color: pal.vest, roughness: 0.78, metalness: 0.1 }));
    this.shirtMat = this.trackMat(new THREE.MeshStandardMaterial({ color: pal.shirt, roughness: 0.85, metalness: 0.04 }));
    this.pantsMat = this.trackMat(new THREE.MeshStandardMaterial({ color: pal.pants, roughness: 0.86, metalness: 0.04 }));
    this.accentMat = this.trackMat(new THREE.MeshStandardMaterial({ color: pal.accent, roughness: 0.56, metalness: 0.16 }));
    this.helmetMat = this.trackMat(new THREE.MeshStandardMaterial({ color: pal.helmet, roughness: 0.56, metalness: 0.18 }));
    this.skinMat = this.trackMat(new THREE.MeshStandardMaterial({ color: pal.skin, roughness: 0.75, metalness: 0.02 }));
    this.bootsMat = this.trackMat(new THREE.MeshStandardMaterial({ color: pal.boots, roughness: 0.78, metalness: 0.08 }));
    this.visorMat = this.trackMat(new THREE.MeshStandardMaterial({ color: pal.visor, roughness: 0.24, metalness: 0.32 }));

    // Pelvis pivot at y = 0.78 (standing hip height)
    this.pelvisPivot = new THREE.Group();
    this.pelvisPivot.position.y = 0.78;
    this.fallPivot.add(this.pelvisPivot);

    // Belt & hips (shared cached geometries; only primary pelvis silhouette casts shadow)
    const pelvis = this.makeMesh(getSharedBoxGeo(0.36, 0.14, 0.24), this.pantsMat, true);
    pelvis.position.y = 0.04;
    this.pelvisPivot.add(pelvis);
    const belt = this.makeMesh(getSharedBoxGeo(0.38, 0.055, 0.26), this.bootsMat, false);
    belt.position.y = 0.095;
    this.pelvisPivot.add(belt);

    // Articulated legs (thigh + shin + boot, total length = 0.78m)
    const leftLeg = this.buildLeg(-0.115);
    this.leftLegPivot = leftLeg.hip;
    this.leftShinPivot = leftLeg.knee;
    this.pelvisPivot.add(this.leftLegPivot);

    const rightLeg = this.buildLeg(0.115);
    this.rightLegPivot = rightLeg.hip;
    this.rightShinPivot = rightLeg.knee;
    this.pelvisPivot.add(this.rightLegPivot);

    // Torso (spans local y = 0.10 .. 0.65 -> world y = 0.88 .. 1.43)
    const sharedAssets = getSharedCharacterAssets();
    this.torsoGroup = new THREE.Group();
    this.torsoGroup.position.y = 0.1;
    this.pelvisPivot.add(this.torsoGroup);

    const torsoCore = this.makeMesh(getSharedBoxGeo(0.38, 0.52, 0.22), this.shirtMat, true);
    torsoCore.position.y = 0.26;
    this.torsoGroup.add(torsoCore);

    // Merged tactical chest armor vest + back gear pack (1 draw call, casts torso shadow)
    const vestAndPack = this.makeMesh(sharedAssets.torsoVestAndPack, this.vestMat, true);
    this.torsoGroup.add(vestAndPack);

    // Merged 3 front ammo pouches (1 draw call, no shadow)
    const pouches = this.makeMesh(sharedAssets.torsoPouches, this.bootsMat, false);
    this.torsoGroup.add(pouches);

    // Merged chest team accent stripe + left/right shoulder pads (1 draw call, no shadow)
    const accents = this.makeMesh(sharedAssets.torsoAccents, this.accentMat, false);
    this.torsoGroup.add(accents);

    // Neck collar (small detail, no shadow)
    const neck = this.makeMesh(getSharedCylGeo(0.068, 0.08, 0.07, 8), this.skinMat, false);
    neck.position.y = 0.545;
    this.torsoGroup.add(neck);

    // Head pivot at local y = 0.56 -> world y = 1.44 (head spans 1.44 .. 1.75 matching head hitbox!)
    this.headPivot = new THREE.Group();
    this.headPivot.position.y = 0.56;
    this.torsoGroup.add(this.headPivot);
    this.rebuildHeadSilhouette(team);

    // Weapon & aiming arms rig at shoulder height (torso local y = 0.43 -> world y = 1.31)
    this.weaponRigPivot = new THREE.Group();
    this.weaponRigPivot.position.set(0, 0.43, -0.02);
    this.torsoGroup.add(this.weaponRigPivot);

    this.buildAimArms(sharedAssets);

    // Weapon mount in right hand, facing -Z
    this.weaponMount = new THREE.Group();
    this.weaponMount.position.set(0.18, -0.09, -0.34);
    this.weaponRigPivot.add(this.weaponMount);

    // Remote muzzle flash (single merged shared mesh + shared additive material)
    this.muzzleFlashGroup = new THREE.Group();
    this.muzzleFlashGroup.visible = false;
    const flashMesh = new THREE.Mesh(sharedAssets.muzzleFlashGeo, sharedAssets.muzzleFlashMat);
    this.muzzleFlashGroup.add(flashMesh);
    this.weaponMount.add(this.muzzleFlashGroup);

    // Floating teammate nametag + HP bar sprite
    this.nametagCanvas = document.createElement('canvas');
    this.nametagCanvas.width = 256;
    this.nametagCanvas.height = 64;
    this.nametagCtx = this.nametagCanvas.getContext('2d');
    this.nametagTexture = new THREE.CanvasTexture(this.nametagCanvas);
    this.nametagTexture.colorSpace = THREE.SRGBColorSpace;

    const spriteMat = new THREE.SpriteMaterial({
      map: this.nametagTexture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.nametagSprite = new THREE.Sprite(spriteMat);
    this.nametagSprite.scale.set(1.15, 0.29, 1);
    this.nametagSprite.position.set(0, PLAYER_HEIGHT + 0.34, 0);
    this.nametagSprite.renderOrder = 10;
    this.nametagSprite.visible = false;
    this.root.add(this.nametagSprite);
  }

  private trackMat(mat: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
    this.hitFlashMaterials.push(mat);
    return mat;
  }

  private makeMesh(
    geom: THREE.BufferGeometry,
    mat: THREE.Material,
    castShadow: boolean,
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(geom, mat);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    return mesh;
  }

  private buildLeg(xOffset: number): { hip: THREE.Group; knee: THREE.Group } {
    const hip = new THREE.Group();
    hip.position.set(xOffset, 0, 0);

    // Upper thigh (0 .. -0.39) — main leg silhouette casts shadow
    const thigh = this.makeMesh(getSharedBoxGeo(0.155, 0.4, 0.17), this.pantsMat, true);
    thigh.position.y = -0.195;
    hip.add(thigh);

    // Knee pad (small accessory — no shadow cast)
    const kneePad = this.makeMesh(getSharedBoxGeo(0.165, 0.095, 0.05), this.bootsMat, false);
    kneePad.position.set(0, -0.38, -0.078);
    hip.add(kneePad);

    // Lower shin pivot at knee (-0.39)
    const knee = new THREE.Group();
    knee.position.set(0, -0.39, 0);
    hip.add(knee);

    const shin = this.makeMesh(getSharedBoxGeo(0.14, 0.31, 0.15), this.pantsMat, true);
    shin.position.y = -0.145;
    knee.add(shin);

    // Combat boot touching ground at -0.39 from knee (-0.78 total from hip)
    const boot = this.makeMesh(getSharedBoxGeo(0.15, 0.11, 0.23), this.bootsMat, true);
    boot.position.set(0, -0.335, -0.032);
    knee.add(boot);

    return { hip, knee };
  }

  private buildAimArms(sharedAssets: SharedCharacterGeometries): void {
    // Merged upper/lower arms (1 draw call, no shadow cast) + merged gloves (1 draw call)
    this.weaponRigPivot.add(this.makeMesh(sharedAssets.aimArmSleeves, this.shirtMat, false));
    this.weaponRigPivot.add(this.makeMesh(sharedAssets.aimArmGloves, this.bootsMat, false));
  }

  private getHeadMaterial(slot: HeadMatSlot): THREE.MeshStandardMaterial {
    switch (slot) {
      case 'skin':
        return this.skinMat;
      case 'helmet':
        return this.helmetMat;
      case 'vest':
        return this.vestMat;
      case 'accent':
        return this.accentMat;
      case 'visor':
        return this.visorMat;
    }
  }

  private rebuildHeadSilhouette(team: Team): void {
    if (this.headSilhouetteGroup) {
      this.headPivot.remove(this.headSilhouetteGroup);
      // Geometries are module-level shared and materials belong to RemotePlayerMesh
      this.headSilhouetteGroup.clear();
    }

    const g = new THREE.Group();
    const parts = getSharedHeadParts(team);
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      g.add(this.makeMesh(part.geometry, this.getHeadMaterial(part.matSlot), part.castShadow));
    }

    this.headSilhouetteGroup = g;
    this.headPivot.add(g);
  }

  private syncTeamAppearance(team: Team): void {
    if (this.currentTeam === team) return;
    this.currentTeam = team;
    const pal = getPaletteForPlayer(team, this.id);
    this.vestMat.color.set(pal.vest);
    this.shirtMat.color.set(pal.shirt);
    this.pantsMat.color.set(pal.pants);
    this.accentMat.color.set(pal.accent);
    this.helmetMat.color.set(pal.helmet);
    this.skinMat.color.set(pal.skin);
    this.bootsMat.color.set(pal.boots);
    this.visorMat.color.set(pal.visor);
    this.rebuildHeadSilhouette(team);
  }

  private ensureWeapon(weaponId: WeaponId): void {
    if (this.currentWeaponId === weaponId) return;
    for (const built of this.weaponCache.values()) {
      built.group.visible = false;
    }

    let built = this.weaponCache.get(weaponId);
    if (!built) {
      built = createWeaponMesh(weaponId);
      built.group.scale.setScalar(0.92);
      // Skip shadow casting on held third-person weapons to keep shadow pass fast
      this.weaponCache.set(weaponId, built);
      this.weaponMount.add(built.group);
    }

    built.group.visible = true;
    this.currentWeaponId = weaponId;
    this.muzzleFlashGroup.position.copy(built.muzzlePosition).multiplyScalar(0.92);
  }

  private updateNametagTexture(name: string, hp: number, team: Team): void {
    const clampedHp = Math.max(0, Math.min(100, Math.round(hp)));
    const key = `${team}|${name}|${clampedHp}`;
    if (key === this.lastTagKey || !this.nametagCtx) return;
    this.lastTagKey = key;

    const ctx = this.nametagCtx;
    const w = this.nametagCanvas.width;
    const h = this.nametagCanvas.height;
    ctx.clearRect(0, 0, w, h);

    // Subtle dark pill background
    ctx.fillStyle = 'rgba(10, 16, 26, 0.72)';
    ctx.beginPath();
    ctx.roundRect(14, 6, w - 28, h - 12, 10);
    ctx.fill();

    // Team accent border
    ctx.strokeStyle = team === 'ct' ? 'rgba(90, 162, 230, 0.85)' : 'rgba(240, 166, 75, 0.85)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Player name
    ctx.font = 'bold 22px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = team === 'ct' ? '#d8ecff' : '#ffecd0';
    const trimmed = name.length > 14 ? `${name.slice(0, 13)}…` : name;
    ctx.fillText(trimmed, w * 0.5, 25);

    // Tiny HP bar
    const barX = 34;
    const barY = 43;
    const barW = w - 68;
    const barH = 8;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.fillRect(barX, barY, barW, barH);

    const ratio = clampedHp / 100;
    ctx.fillStyle = ratio > 0.5 ? '#4ade80' : ratio > 0.25 ? '#facc15' : '#f87171';
    ctx.fillRect(barX, barY, Math.round(barW * ratio), barH);

    this.nametagTexture.needsUpdate = true;
  }

  triggerHitFlash(): void {
    this.hitFlashTimer = 0.14;
  }

  triggerMuzzleFlash(weaponId: WeaponId): void {
    if (
      weaponId === 'knife' ||
      weaponId === 'he' ||
      weaponId === 'flash' ||
      weaponId === 'smoke' ||
      weaponId === 'c4'
    ) {
      return;
    }
    this.ensureWeapon(weaponId);
    const suppressed = weaponId === 'm4a1' || weaponId === 'usp' || weaponId === 'mp5';
    const heavy = weaponId === 'awp' || weaponId === 'nova' || weaponId === 'xm1014';
    this.muzzleFlashTimer = suppressed ? 0.035 : 0.06;
    this.muzzleFlashGroup.scale.setScalar(suppressed ? 0.45 : heavy ? 1.45 : 1.0);
    this.muzzleFlashGroup.rotation.z = Math.random() * Math.PI * 2;
    this.muzzleFlashGroup.visible = true;
  }

  update(state: InterpolatedPlayerRenderState, localTeam: Team, mode: GameMode, dt: number): void {
    const safeDt = clamp(dt, 0, 0.1);

    this.syncTeamAppearance(state.team);
    this.ensureWeapon(state.weaponId);

    // Position & facing yaw (rotation.y = yaw aligns local -Z with getForwardHorizontal(yaw))
    this.root.position.set(state.x, state.y, state.z);
    this.root.rotation.set(0, state.yaw, 0);

    // Compute horizontal speed for walk cycle
    let horizSpeed = state.speed;
    if (horizSpeed === undefined) {
      if (state.vx !== undefined || state.vz !== undefined) {
        horizSpeed = Math.hypot(state.vx ?? 0, state.vz ?? 0);
      } else if (this.hasLastPos && safeDt > 1e-4) {
        horizSpeed = Math.hypot(state.x - this.lastPos.x, state.z - this.lastPos.z) / safeDt;
      } else {
        horizSpeed = 0;
      }
    }
    this.lastPos.set(state.x, state.y, state.z);
    this.hasLastPos = true;

    // Death tip-over animation vs living pose
    if (state.alive) {
      if (!this.wasAlive) {
        // Fresh respawn: snap upright cleanly
        this.deathProgress = 0;
      }
      this.wasAlive = true;
      this.deathProgress = Math.max(0, this.deathProgress - safeDt * 6);
    } else {
      if (this.wasAlive) {
        this.wasAlive = false;
        this.muzzleFlashTimer = 0;
        this.muzzleFlashGroup.visible = false;
      }
      this.deathProgress = Math.min(1, this.deathProgress + safeDt / 0.34);
    }

    // Apply dramatic tip-over fall
    if (this.deathProgress > 0) {
      const easeOut = 1 - Math.pow(1 - this.deathProgress, 3);
      this.fallPivot.rotation.set(easeOut * (Math.PI * 0.48), 0, easeOut * this.deathFallSign * 0.22);
      this.fallPivot.position.set(0, easeOut * 0.18, 0);
    } else {
      this.fallPivot.rotation.set(0, 0, 0);
      this.fallPivot.position.set(0, 0, 0);
    }

    // Smooth crouch compression matching PLAYER_CROUCH_HEIGHT (1.15m)
    const targetCrouch = state.alive && state.crouched ? 1 : 0;
    this.crouchAmount += (targetCrouch - this.crouchAmount) * (1 - Math.exp(-15 * safeDt));

    // Walk cycle
    const onGround = state.onGround ?? true;
    const movingBlend = state.alive && onGround ? clamp(horizSpeed / 5.2, 0, 1.15) : 0;
    this.walkBlend += (movingBlend - this.walkBlend) * (1 - Math.exp(-12 * safeDt));
    if (state.alive) {
      this.walkPhase += safeDt * (2.5 + clamp(horizSpeed, 0, 7) * 1.9);
    }

    const stride = Math.sin(this.walkPhase) * 0.62 * this.walkBlend;
    const bounce = Math.abs(Math.sin(this.walkPhase)) * 0.035 * this.walkBlend;

    // Smooth tactical crouch keeping boots grounded (y=0) while dropping head top 1.75m -> 1.15m
    const crouchDrop = this.crouchAmount * STAND_CROUCH_DELTA;
    const pelvisDrop = this.crouchAmount * 0.29;
    this.pelvisPivot.position.y = 0.78 - pelvisDrop + bounce;

    // Bend legs naturally during crouch & swing during run (negative knee X bends backward)
    const crouchHipFlex = this.crouchAmount * 1.32;
    const crouchKneeFlex = -this.crouchAmount * 1.32;
    const airTuck = state.alive && !onGround ? 0.38 : 0;

    this.leftLegPivot.rotation.x = stride + crouchHipFlex + airTuck;
    this.rightLegPivot.rotation.x = -stride + crouchHipFlex + airTuck * 0.65;
    this.leftShinPivot.rotation.x = crouchKneeFlex - Math.max(0, -stride) * 0.5 - airTuck * 0.75;
    this.rightShinPivot.rotation.x = crouchKneeFlex - Math.max(0, stride) * 0.5 - airTuck * 0.55;

    // Compress torso tuck during crouch while keeping head & weapon undistorted (exact hitbox match)
    const torsoScaleY = 1 - this.crouchAmount * 0.28;
    this.torsoGroup.position.y = 0.1 - this.crouchAmount * 0.153;
    this.torsoGroup.scale.set(1, torsoScaleY, 1);
    this.torsoGroup.rotation.x = -this.crouchAmount * 0.1;
    this.torsoGroup.rotation.y = Math.sin(this.walkPhase) * 0.05 * this.walkBlend;

    const invTorsoScaleY = 1 / torsoScaleY;
    this.headPivot.scale.set(1, invTorsoScaleY, 1);
    this.weaponRigPivot.scale.set(1, invTorsoScaleY, 1);

    // Head & weapon pitch tracking (+pitch looks UP) + subtle low-gun reload posture
    const clampedPitch = clamp(state.pitch, -0.85, 0.85);
    this.headPivot.rotation.x = state.alive ? clampedPitch * 0.8 : 0;

    const targetReload = state.alive && state.reloading ? 1 : 0;
    this.reloadBlend += (targetReload - this.reloadBlend) * (1 - Math.exp(-12 * safeDt));
    if (this.reloadBlend < 0.001 && targetReload === 0) {
      this.reloadBlend = 0;
    }

    const baseWeaponPitch = state.alive ? clampedPitch * 0.68 : 0;
    this.weaponRigPivot.rotation.set(
      baseWeaponPitch - this.reloadBlend * 0.34,
      this.reloadBlend * 0.14,
      this.reloadBlend * 0.24,
    );
    this.weaponRigPivot.position.set(
      -this.reloadBlend * 0.02,
      0.43 - this.reloadBlend * 0.075,
      -0.02 + this.reloadBlend * 0.02,
    );

    // Hit flash emissive decay
    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer = Math.max(0, this.hitFlashTimer - safeDt);
      const t = this.hitFlashTimer / 0.14;
      for (let i = 0; i < this.hitFlashMaterials.length; i++) {
        this.hitFlashMaterials[i].emissive.setRGB(t * 0.95, t * 0.25, t * 0.2);
      }
    } else if (this.hitFlashMaterials[0].emissive.r > 0.001) {
      for (let i = 0; i < this.hitFlashMaterials.length; i++) {
        this.hitFlashMaterials[i].emissive.setRGB(0, 0, 0);
      }
    }

    // Muzzle flash timer
    if (this.muzzleFlashTimer > 0) {
      this.muzzleFlashTimer = Math.max(0, this.muzzleFlashTimer - safeDt);
      if (this.muzzleFlashTimer <= 0) {
        this.muzzleFlashGroup.visible = false;
      }
    }

    // Floating nametag + HP bar visible ONLY for living teammates in team modes (TDM & Defuse)!
    const isTeamMode = mode === 'tdm' || mode === 'defuse';
    const showTeammateTag =
      isTeamMode &&
      localTeam !== 'spec' &&
      localTeam !== 'ffa' &&
      state.team === localTeam &&
      state.alive;
    this.nametagSprite.visible = showTeammateTag;
    if (showTeammateTag) {
      this.updateNametagTexture(state.name, state.hp, state.team);
      const currentHeight = PLAYER_HEIGHT - crouchDrop;
      this.nametagSprite.position.set(0, currentHeight + 0.34, 0);
    }
  }

  dispose(): void {
    for (const built of this.weaponCache.values()) {
      disposeObject3D(built.group);
    }
    this.weaponCache.clear();
    this.nametagTexture.dispose();
    disposeObject3D(this.root);
    this.root.clear();
  }
}
