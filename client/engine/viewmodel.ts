import * as THREE from 'three';
import type { Team } from '../../shared/protocol';
import { WEAPONS, type WeaponId } from '../../shared/weapons';

export interface BuiltWeaponMesh {
  group: THREE.Group;
  muzzlePosition: THREE.Vector3;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function makePart(
  geom: THREE.BufferGeometry,
  mat: THREE.Material,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
): THREE.Mesh {
  const m = new THREE.Mesh(geom, mat);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  return m;
}

type WeaponMaterialKey =
  | 'darkSteel'
  | 'gunmetal'
  | 'matteBlack'
  | 'wood'
  | 'woodDark'
  | 'chrome'
  | 'olive'
  | 'brass'
  | 'scopeLens'
  | 'blueStripe'
  | 'greenStripe'
  | 'p90Mag'
  | 'c4Pack'
  | 'redLed'
  | 'lcdScreen'
  | 'wireRed';

const WEAPON_MATERIAL_PARAMS: Record<WeaponMaterialKey, THREE.MeshStandardMaterialParameters> = {
  darkSteel: { color: '#4a5462', roughness: 0.44, metalness: 0.28 },
  gunmetal: { color: '#697788', roughness: 0.38, metalness: 0.34 },
  matteBlack: { color: '#373f4b', roughness: 0.62, metalness: 0.16 },
  wood: { color: '#9c6030', roughness: 0.7, metalness: 0.05 },
  woodDark: { color: '#7a4822', roughness: 0.74, metalness: 0.04 },
  chrome: { color: '#dce4ec', roughness: 0.26, metalness: 0.36 },
  olive: { color: '#5b7246', roughness: 0.62, metalness: 0.12 },
  brass: { color: '#cfa852', roughness: 0.36, metalness: 0.32 },
  scopeLens: { color: '#2665a0', emissive: '#143b63', roughness: 0.18, metalness: 0.34 },
  blueStripe: { color: '#2e7eed', roughness: 0.45, metalness: 0.16 },
  greenStripe: { color: '#22c55e', roughness: 0.45, metalness: 0.14 },
  p90Mag: { color: '#b08b46', roughness: 0.35, metalness: 0.12, transparent: true, opacity: 0.78 },
  c4Pack: { color: '#6d7552', roughness: 0.78, metalness: 0.06 },
  redLed: { color: '#ff3b3b', emissive: '#ff1f1f', emissiveIntensity: 0.9, roughness: 0.25, metalness: 0.1 },
  lcdScreen: { color: '#3e6e48', emissive: '#1e3d24', roughness: 0.3, metalness: 0.15 },
  wireRed: { color: '#d9483b', roughness: 0.6, metalness: 0.1 },
};

/**
 * Creates a recognizable low-poly 3D weapon mesh oriented with barrel pointing along -Z
 * and grip anchored near origin (0, 0, 0). Used by both first-person viewmodels and
 * third-person character models.
 * Materials are lazily instantiated per weapon so zero unattached materials are leaked.
 */
export function createWeaponMesh(weaponId: WeaponId): BuiltWeaponMesh {
  const group = new THREE.Group();
  group.name = `weapon_${weaponId}`;

  const createdMaterials = new Map<WeaponMaterialKey, THREE.MeshStandardMaterial>();
  const getMat = (key: WeaponMaterialKey): THREE.MeshStandardMaterial => {
    let m = createdMaterials.get(key);
    if (!m) {
      m = new THREE.MeshStandardMaterial(WEAPON_MATERIAL_PARAMS[key]);
      createdMaterials.set(key, m);
    }
    return m;
  };

  const muzzlePosition = new THREE.Vector3(0, 0.05, -0.5);

  switch (weaponId) {
    case 'ak47': {
      // Stamped steel receiver + dust cover
      group.add(makePart(new THREE.BoxGeometry(0.048, 0.068, 0.26), getMat('darkSteel'), 0, 0.032, -0.06));
      group.add(makePart(new THREE.BoxGeometry(0.042, 0.022, 0.24), getMat('gunmetal'), 0, 0.072, -0.055));

      // Wooden buttstock angled slightly down
      group.add(makePart(new THREE.BoxGeometry(0.044, 0.068, 0.22), getMat('wood'), 0, 0.008, 0.17, 0.12, 0, 0));
      group.add(makePart(new THREE.BoxGeometry(0.046, 0.09, 0.024), getMat('matteBlack'), 0, -0.006, 0.275));

      // Wooden pistol grip
      group.add(makePart(new THREE.BoxGeometry(0.036, 0.11, 0.044), getMat('woodDark'), 0, -0.048, 0.03, 0.28, 0, 0));

      // Wooden upper & lower handguard
      group.add(makePart(new THREE.BoxGeometry(0.046, 0.044, 0.19), getMat('wood'), 0, 0.022, -0.28));
      group.add(makePart(new THREE.BoxGeometry(0.04, 0.028, 0.16), getMat('woodDark'), 0, 0.055, -0.27));

      // Gas tube + exposed steel barrel + slant muzzle brake
      const barrel = makePart(
        new THREE.CylinderGeometry(0.011, 0.011, 0.26, 8),
        getMat('darkSteel'),
        0,
        0.042,
        -0.48,
        Math.PI / 2,
      );
      group.add(barrel);
      const gasTube = makePart(
        new THREE.CylinderGeometry(0.0085, 0.0085, 0.16, 8),
        getMat('gunmetal'),
        0,
        0.066,
        -0.36,
        Math.PI / 2,
      );
      group.add(gasTube);
      // Front sight post
      group.add(makePart(new THREE.BoxGeometry(0.018, 0.044, 0.018), getMat('darkSteel'), 0, 0.068, -0.54));
      group.add(makePart(new THREE.CylinderGeometry(0.013, 0.012, 0.045, 8), getMat('gunmetal'), 0, 0.042, -0.615, Math.PI / 2));

      // Iconic curved banana magazine (3 angled segments)
      group.add(makePart(new THREE.BoxGeometry(0.032, 0.085, 0.058), getMat('matteBlack'), 0, -0.036, -0.145, -0.18, 0, 0));
      group.add(makePart(new THREE.BoxGeometry(0.031, 0.085, 0.056), getMat('matteBlack'), 0, -0.105, -0.168, -0.4, 0, 0));
      group.add(makePart(new THREE.BoxGeometry(0.03, 0.075, 0.054), getMat('darkSteel'), 0, -0.165, -0.205, -0.62, 0, 0));

      // Charging handle on right
      group.add(makePart(new THREE.BoxGeometry(0.028, 0.014, 0.02), getMat('gunmetal'), 0.032, 0.054, -0.1));

      muzzlePosition.set(0, 0.042, -0.64);
      break;
    }

    case 'm4a1': {
      // Matte black upper & lower receiver
      group.add(makePart(new THREE.BoxGeometry(0.048, 0.072, 0.25), getMat('matteBlack'), 0, 0.032, -0.06));
      // Top picatinny tactical rail + flip sights
      group.add(makePart(new THREE.BoxGeometry(0.028, 0.016, 0.38), getMat('darkSteel'), 0, 0.074, -0.15));
      group.add(makePart(new THREE.BoxGeometry(0.026, 0.032, 0.024), getMat('gunmetal'), 0, 0.09, 0.01));
      group.add(makePart(new THREE.BoxGeometry(0.016, 0.036, 0.02), getMat('gunmetal'), 0, 0.092, -0.4));

      // Collapsible buffer tube & tactical stock
      group.add(makePart(new THREE.CylinderGeometry(0.016, 0.016, 0.21, 8), getMat('darkSteel'), 0, 0.044, 0.16, Math.PI / 2));
      group.add(makePart(new THREE.BoxGeometry(0.042, 0.1, 0.11), getMat('matteBlack'), 0, 0.015, 0.23));

      // Ergonomic grip
      group.add(makePart(new THREE.BoxGeometry(0.036, 0.105, 0.042), getMat('matteBlack'), 0, -0.048, 0.02, 0.24, 0, 0));

      // Tactical vented quad handguard
      group.add(makePart(new THREE.BoxGeometry(0.046, 0.052, 0.23), getMat('darkSteel'), 0, 0.038, -0.3));
      // Side rail strips
      group.add(makePart(new THREE.BoxGeometry(0.054, 0.016, 0.2), getMat('gunmetal'), 0, 0.038, -0.3));

      // Straight tactical magazine
      group.add(makePart(new THREE.BoxGeometry(0.03, 0.155, 0.056), getMat('gunmetal'), 0, -0.07, -0.14, -0.08, 0, 0));

      // Exposed barrel neck + iconic cylindrical suppressor
      group.add(makePart(new THREE.CylinderGeometry(0.011, 0.011, 0.08, 8), getMat('darkSteel'), 0, 0.042, -0.45, Math.PI / 2));
      group.add(makePart(new THREE.CylinderGeometry(0.02, 0.02, 0.22, 12), getMat('matteBlack'), 0, 0.042, -0.59, Math.PI / 2));
      group.add(makePart(new THREE.CylinderGeometry(0.021, 0.021, 0.02, 12), getMat('gunmetal'), 0, 0.042, -0.49, Math.PI / 2));

      muzzlePosition.set(0, 0.042, -0.71);
      break;
    }

    case 'awp': {
      // Signature olive-drab chassis + thumbhole buttstock
      group.add(makePart(new THREE.BoxGeometry(0.052, 0.068, 0.48), getMat('olive'), 0, 0.02, -0.15));
      group.add(makePart(new THREE.BoxGeometry(0.048, 0.095, 0.22), getMat('olive'), 0, 0.002, 0.18));
      // Cheek rest + black buttpad
      group.add(makePart(new THREE.BoxGeometry(0.05, 0.024, 0.11), getMat('matteBlack'), 0, 0.056, 0.17));
      group.add(makePart(new THREE.BoxGeometry(0.05, 0.098, 0.022), getMat('matteBlack'), 0, 0.002, 0.295));
      // Grip & box magazine
      group.add(makePart(new THREE.BoxGeometry(0.038, 0.105, 0.044), getMat('olive'), 0, -0.046, 0.035, 0.22, 0, 0));
      group.add(makePart(new THREE.BoxGeometry(0.034, 0.07, 0.07), getMat('matteBlack'), 0, -0.032, -0.12));

      // Bolt-action steel receiver & bolt handle on right
      group.add(makePart(new THREE.BoxGeometry(0.044, 0.034, 0.24), getMat('darkSteel'), 0, 0.06, -0.07));
      group.add(makePart(new THREE.CylinderGeometry(0.007, 0.007, 0.055, 8), getMat('gunmetal'), 0.034, 0.06, -0.02, 0, 0, Math.PI / 2));
      group.add(makePart(new THREE.SphereGeometry(0.012, 8, 8), getMat('matteBlack'), 0.062, 0.058, -0.02));

      // Long fluted sniper barrel + heavy muzzle brake
      group.add(makePart(new THREE.CylinderGeometry(0.013, 0.016, 0.48, 10), getMat('darkSteel'), 0, 0.052, -0.61, Math.PI / 2));
      group.add(makePart(new THREE.BoxGeometry(0.034, 0.03, 0.065), getMat('gunmetal'), 0, 0.052, -0.855));

      // Folded bipod legs beneath forend
      group.add(makePart(new THREE.CylinderGeometry(0.007, 0.007, 0.2, 6), getMat('matteBlack'), -0.022, -0.022, -0.44, Math.PI / 2));
      group.add(makePart(new THREE.CylinderGeometry(0.007, 0.007, 0.2, 6), getMat('matteBlack'), 0.022, -0.022, -0.44, Math.PI / 2));

      // Tall telescopic sniper scope + mount rings + turrets + tinted lens
      group.add(makePart(new THREE.BoxGeometry(0.026, 0.042, 0.02), getMat('matteBlack'), 0, 0.092, -0.04));
      group.add(makePart(new THREE.BoxGeometry(0.026, 0.042, 0.02), getMat('matteBlack'), 0, 0.092, -0.18));
      group.add(makePart(new THREE.CylinderGeometry(0.018, 0.018, 0.28, 12), getMat('matteBlack'), 0, 0.122, -0.11, Math.PI / 2));
      // Eyepiece bell (back) & wide objective bell (front)
      group.add(makePart(new THREE.CylinderGeometry(0.024, 0.02, 0.06, 12), getMat('darkSteel'), 0, 0.122, 0.045, Math.PI / 2));
      group.add(makePart(new THREE.CylinderGeometry(0.029, 0.02, 0.075, 12), getMat('darkSteel'), 0, 0.122, -0.275, Math.PI / 2));
      group.add(makePart(new THREE.CylinderGeometry(0.025, 0.025, 0.008, 12), getMat('scopeLens'), 0, 0.122, -0.312, Math.PI / 2));
      group.add(makePart(new THREE.CylinderGeometry(0.019, 0.019, 0.008, 12), getMat('scopeLens'), 0, 0.122, 0.075, Math.PI / 2));
      // Top & side scope turrets
      group.add(makePart(new THREE.CylinderGeometry(0.009, 0.009, 0.024, 8), getMat('gunmetal'), 0, 0.146, -0.11));
      group.add(makePart(new THREE.CylinderGeometry(0.009, 0.009, 0.024, 8), getMat('gunmetal'), 0.022, 0.122, -0.11, 0, 0, Math.PI / 2));

      muzzlePosition.set(0, 0.052, -0.895);
      break;
    }

    case 'deagle': {
      // Heavy brushed-chrome Desert Eagle slide & chunky barrel shroud
      group.add(makePart(new THREE.BoxGeometry(0.04, 0.052, 0.28), getMat('chrome'), 0, 0.048, -0.11));
      // Top raised rail & sights
      group.add(makePart(new THREE.BoxGeometry(0.022, 0.012, 0.24), getMat('gunmetal'), 0, 0.078, -0.11));
      group.add(makePart(new THREE.BoxGeometry(0.014, 0.012, 0.014), getMat('matteBlack'), 0, 0.088, -0.235));
      // Lower chrome frame dust cover
      group.add(makePart(new THREE.BoxGeometry(0.036, 0.026, 0.24), getMat('gunmetal'), 0, 0.012, -0.095));
      // Dark textured grip
      group.add(makePart(new THREE.BoxGeometry(0.037, 0.12, 0.054), getMat('matteBlack'), 0, -0.052, 0.012, 0.24, 0, 0));
      // Trigger guard & hammer
      group.add(makePart(new THREE.BoxGeometry(0.018, 0.034, 0.056), getMat('darkSteel'), 0, -0.015, -0.052));
      group.add(makePart(new THREE.BoxGeometry(0.014, 0.02, 0.018), getMat('darkSteel'), 0, 0.046, 0.036, -0.35, 0, 0));

      muzzlePosition.set(0, 0.052, -0.26);
      break;
    }

    case 'usp': {
      // Compact matte black tactical pistol
      group.add(makePart(new THREE.BoxGeometry(0.033, 0.04, 0.195), getMat('darkSteel'), 0, 0.045, -0.075));
      group.add(makePart(new THREE.BoxGeometry(0.03, 0.022, 0.18), getMat('matteBlack'), 0, 0.016, -0.07));
      // Ejection port accent
      group.add(makePart(new THREE.BoxGeometry(0.035, 0.014, 0.044), getMat('gunmetal'), 0, 0.052, -0.055));
      // Grip
      group.add(makePart(new THREE.BoxGeometry(0.031, 0.105, 0.044), getMat('matteBlack'), 0, -0.045, 0.005, 0.22, 0, 0));
      // Trigger guard
      group.add(makePart(new THREE.BoxGeometry(0.016, 0.028, 0.046), getMat('matteBlack'), 0, -0.01, -0.052));
      // Iconic cylindrical USP-S suppressor
      group.add(makePart(new THREE.CylinderGeometry(0.016, 0.016, 0.175, 12), getMat('matteBlack'), 0, 0.045, -0.26, Math.PI / 2));
      group.add(makePart(new THREE.CylinderGeometry(0.017, 0.017, 0.016, 12), getMat('gunmetal'), 0, 0.045, -0.18, Math.PI / 2));

      muzzlePosition.set(0, 0.045, -0.355);
      break;
    }

    case 'knife': {
      // Ergonomic dark combat handle
      group.add(makePart(new THREE.CylinderGeometry(0.016, 0.019, 0.125, 8), getMat('matteBlack'), 0, -0.01, 0.0, Math.PI / 2 - 0.15));
      // Steel crossguard
      group.add(makePart(new THREE.BoxGeometry(0.024, 0.064, 0.016), getMat('darkSteel'), 0, 0.004, -0.065));
      // Pommel
      group.add(makePart(new THREE.CylinderGeometry(0.018, 0.016, 0.018, 8), getMat('gunmetal'), 0, -0.02, 0.068, Math.PI / 2 - 0.15));
      // Sleek curved metallic combat blade (two angled tapering segments)
      group.add(makePart(new THREE.BoxGeometry(0.007, 0.034, 0.125), getMat('chrome'), 0, 0.014, -0.132, -0.06, 0, 0));
      group.add(makePart(new THREE.BoxGeometry(0.006, 0.024, 0.088), getMat('chrome'), 0, 0.028, -0.225, -0.28, 0, 0));
      // Dark fuller groove along spine
      group.add(makePart(new THREE.BoxGeometry(0.009, 0.009, 0.105), getMat('gunmetal'), 0, 0.024, -0.13, -0.06, 0, 0));

      muzzlePosition.set(0, 0.036, -0.27);
      break;
    }

    case 'he': {
      // Olive grooved frag grenade body
      group.add(makePart(new THREE.SphereGeometry(0.046, 12, 10), getMat('olive'), 0, 0.01, 0));
      // Horizontal segmentation grooves
      group.add(makePart(new THREE.TorusGeometry(0.045, 0.004, 6, 14), getMat('matteBlack'), 0, 0.026, 0, Math.PI / 2));
      group.add(makePart(new THREE.TorusGeometry(0.047, 0.004, 6, 14), getMat('matteBlack'), 0, 0.01, 0, Math.PI / 2));
      group.add(makePart(new THREE.TorusGeometry(0.044, 0.004, 6, 14), getMat('matteBlack'), 0, -0.006, 0, Math.PI / 2));
      // Brass fuse cap
      group.add(makePart(new THREE.CylinderGeometry(0.016, 0.02, 0.03, 10), getMat('brass'), 0, 0.062, 0));
      // Steel safety spoon lever
      group.add(makePart(new THREE.BoxGeometry(0.014, 0.068, 0.012), getMat('gunmetal'), 0.038, 0.03, 0, 0, 0, -0.22));
      group.add(makePart(new THREE.BoxGeometry(0.038, 0.01, 0.014), getMat('gunmetal'), 0.015, 0.072, 0));
      // Pull-ring pin
      group.add(makePart(new THREE.TorusGeometry(0.015, 0.003, 6, 12), getMat('chrome'), -0.024, 0.068, 0, 0, Math.PI / 2));

      muzzlePosition.set(0, 0.06, -0.05);
      break;
    }

    case 'flash': {
      // Cylindrical metallic stun grenade canister with bright blue identification stripe
      group.add(makePart(new THREE.CylinderGeometry(0.034, 0.034, 0.118, 14), getMat('gunmetal'), 0, 0.005, 0));
      group.add(makePart(new THREE.CylinderGeometry(0.0355, 0.0355, 0.026, 14), getMat('blueStripe'), 0, 0.005, 0));
      // Top & bottom perforated dark rims
      group.add(makePart(new THREE.CylinderGeometry(0.036, 0.036, 0.018, 14), getMat('matteBlack'), 0, 0.055, 0));
      group.add(makePart(new THREE.CylinderGeometry(0.036, 0.036, 0.018, 14), getMat('matteBlack'), 0, -0.046, 0));
      // Fuse head, safety lever, silver pin ring
      group.add(makePart(new THREE.CylinderGeometry(0.014, 0.018, 0.024, 10), getMat('chrome'), 0, 0.072, 0));
      group.add(makePart(new THREE.BoxGeometry(0.012, 0.072, 0.01), getMat('darkSteel'), 0.036, 0.036, 0, 0, 0, -0.14));
      group.add(makePart(new THREE.BoxGeometry(0.036, 0.009, 0.012), getMat('darkSteel'), 0.015, 0.078, 0));
      group.add(makePart(new THREE.TorusGeometry(0.014, 0.003, 6, 12), getMat('chrome'), -0.022, 0.076, 0, 0, Math.PI / 2));

      muzzlePosition.set(0, 0.06, -0.05);
      break;
    }

    case 'mp5': {
      // Compact suppressed SMG receiver (MP5-SD)
      group.add(makePart(new THREE.BoxGeometry(0.044, 0.064, 0.23), getMat('darkSteel'), 0, 0.032, -0.06));
      group.add(makePart(new THREE.BoxGeometry(0.038, 0.02, 0.21), getMat('gunmetal'), 0, 0.068, -0.06));
      // HK drum rear sight + hooded front sight
      group.add(makePart(new THREE.CylinderGeometry(0.013, 0.013, 0.018, 8), getMat('gunmetal'), 0, 0.084, 0.015));
      group.add(makePart(new THREE.BoxGeometry(0.018, 0.03, 0.016), getMat('gunmetal'), 0, 0.08, -0.34));
      // Retractable twin-rail wire stock
      group.add(makePart(new THREE.CylinderGeometry(0.006, 0.006, 0.2, 6), getMat('gunmetal'), -0.018, 0.042, 0.15, Math.PI / 2));
      group.add(makePart(new THREE.CylinderGeometry(0.006, 0.006, 0.2, 6), getMat('gunmetal'), 0.018, 0.042, 0.15, Math.PI / 2));
      group.add(makePart(new THREE.BoxGeometry(0.042, 0.088, 0.024), getMat('matteBlack'), 0, 0.014, 0.25));
      // Pistol grip
      group.add(makePart(new THREE.BoxGeometry(0.034, 0.1, 0.04), getMat('matteBlack'), 0, -0.046, 0.025, 0.24, 0, 0));
      // Iconic thick ribbed integrated SD suppressor shroud + muzzle tip
      group.add(makePart(new THREE.CylinderGeometry(0.024, 0.024, 0.25, 12), getMat('matteBlack'), 0, 0.038, -0.3, Math.PI / 2));
      group.add(makePart(new THREE.CylinderGeometry(0.02, 0.02, 0.14, 12), getMat('darkSteel'), 0, 0.038, -0.49, Math.PI / 2));
      // Slim forward-curving SMG banana magazine
      group.add(makePart(new THREE.BoxGeometry(0.024, 0.095, 0.034), getMat('darkSteel'), 0, -0.04, -0.145, -0.14, 0, 0));
      group.add(makePart(new THREE.BoxGeometry(0.023, 0.095, 0.032), getMat('gunmetal'), 0, -0.125, -0.168, -0.34, 0, 0));

      muzzlePosition.set(0, 0.038, -0.57);
      break;
    }

    case 'p90': {
      // Futuristic bullpup polymer body with rear butt + forward thumbhole ring grip
      group.add(makePart(new THREE.BoxGeometry(0.056, 0.115, 0.28), getMat('matteBlack'), 0, 0.01, 0.08));
      group.add(makePart(new THREE.BoxGeometry(0.052, 0.072, 0.24), getMat('darkSteel'), 0, 0.026, -0.17));
      // Integrated bullpup grip & forward ring guard
      group.add(makePart(new THREE.BoxGeometry(0.042, 0.095, 0.048), getMat('matteBlack'), 0, -0.052, -0.06, 0.18, 0, 0));
      group.add(makePart(new THREE.BoxGeometry(0.044, 0.082, 0.038), getMat('matteBlack'), 0, -0.046, -0.25, -0.2, 0, 0));
      group.add(makePart(new THREE.BoxGeometry(0.044, 0.02, 0.22), getMat('darkSteel'), 0, -0.088, -0.15));
      // Iconic top-mounted horizontal translucent 50-round magazine + inner brass strip
      group.add(makePart(new THREE.BoxGeometry(0.048, 0.028, 0.34), getMat('p90Mag'), 0, 0.078, -0.06));
      group.add(makePart(new THREE.BoxGeometry(0.032, 0.012, 0.29), getMat('brass'), 0, 0.078, -0.06));
      // Elevated top rail & holographic reflex housing
      group.add(makePart(new THREE.BoxGeometry(0.036, 0.044, 0.095), getMat('gunmetal'), 0, 0.106, -0.22));
      group.add(makePart(new THREE.BoxGeometry(0.024, 0.022, 0.018), getMat('scopeLens'), 0, 0.114, -0.22));
      // Short compact bullpup muzzle
      group.add(makePart(new THREE.CylinderGeometry(0.014, 0.016, 0.12, 10), getMat('gunmetal'), 0, 0.036, -0.35, Math.PI / 2));

      muzzlePosition.set(0, 0.036, -0.43);
      break;
    }

    case 'nova': {
      // Classic pump-action shotgun receiver
      group.add(makePart(new THREE.BoxGeometry(0.048, 0.07, 0.26), getMat('darkSteel'), 0, 0.03, -0.05));
      // Angled wooden shotgun buttstock & grip neck
      group.add(makePart(new THREE.BoxGeometry(0.044, 0.082, 0.25), getMat('wood'), 0, -0.008, 0.18, 0.18, 0, 0));
      group.add(makePart(new THREE.BoxGeometry(0.046, 0.098, 0.024), getMat('matteBlack'), 0, -0.025, 0.305));
      group.add(makePart(new THREE.BoxGeometry(0.038, 0.062, 0.09), getMat('woodDark'), 0, -0.02, 0.05, 0.32, 0, 0));
      // Long upper barrel + parallel full-length under-barrel tubular magazine
      group.add(makePart(new THREE.CylinderGeometry(0.015, 0.016, 0.58, 10), getMat('gunmetal'), 0, 0.052, -0.46, Math.PI / 2));
      group.add(makePart(new THREE.CylinderGeometry(0.013, 0.013, 0.48, 10), getMat('darkSteel'), 0, 0.02, -0.41, Math.PI / 2));
      // Chunky ribbed pump-action forend wrapping mag tube
      group.add(makePart(new THREE.BoxGeometry(0.05, 0.05, 0.21), getMat('matteBlack'), 0, 0.018, -0.34));
      group.add(makePart(new THREE.BoxGeometry(0.054, 0.044, 0.16), getMat('darkSteel'), 0, 0.018, -0.34));
      // Brass bead front sight
      group.add(makePart(new THREE.SphereGeometry(0.007, 6, 6), getMat('brass'), 0, 0.07, -0.73));

      muzzlePosition.set(0, 0.052, -0.77);
      break;
    }

    case 'xm1014': {
      // Tactical auto-shotgun (Benelli M4 style)
      group.add(makePart(new THREE.BoxGeometry(0.05, 0.072, 0.27), getMat('matteBlack'), 0, 0.032, -0.05));
      // Top picatinny rail & ghost-ring tactical sights
      group.add(makePart(new THREE.BoxGeometry(0.028, 0.016, 0.24), getMat('gunmetal'), 0, 0.074, -0.06));
      group.add(makePart(new THREE.BoxGeometry(0.022, 0.024, 0.016), getMat('darkSteel'), 0, 0.088, 0.02));
      group.add(makePart(new THREE.BoxGeometry(0.018, 0.028, 0.016), getMat('darkSteel'), 0, 0.086, -0.66));
      // Collapsible tactical stock + pistol grip
      group.add(makePart(new THREE.CylinderGeometry(0.016, 0.016, 0.22, 8), getMat('gunmetal'), 0, 0.036, 0.17, Math.PI / 2));
      group.add(makePart(new THREE.BoxGeometry(0.044, 0.105, 0.1), getMat('matteBlack'), 0, 0.004, 0.24));
      group.add(makePart(new THREE.BoxGeometry(0.036, 0.105, 0.044), getMat('matteBlack'), 0, -0.048, 0.03, 0.25, 0, 0));
      // Stout twin upper barrel + lower mag tube + tactical ribbed handguard
      group.add(makePart(new THREE.CylinderGeometry(0.016, 0.017, 0.52, 10), getMat('darkSteel'), 0, 0.052, -0.44, Math.PI / 2));
      group.add(makePart(new THREE.CylinderGeometry(0.014, 0.014, 0.44, 10), getMat('gunmetal'), 0, 0.02, -0.4, Math.PI / 2));
      group.add(makePart(new THREE.BoxGeometry(0.054, 0.058, 0.24), getMat('darkSteel'), 0, 0.026, -0.32));
      group.add(makePart(new THREE.BoxGeometry(0.058, 0.016, 0.2), getMat('gunmetal'), 0, 0.032, -0.32));

      muzzlePosition.set(0, 0.052, -0.72);
      break;
    }

    case 'smoke': {
      // Tactical gray cylindrical smoke canister with emerald-green band
      group.add(makePart(new THREE.CylinderGeometry(0.036, 0.036, 0.128, 14), getMat('chrome'), 0, 0.005, 0));
      group.add(makePart(new THREE.CylinderGeometry(0.0375, 0.0375, 0.03, 14), getMat('greenStripe'), 0, 0.008, 0));
      group.add(makePart(new THREE.CylinderGeometry(0.037, 0.037, 0.016, 14), getMat('darkSteel'), 0, 0.06, 0));
      group.add(makePart(new THREE.CylinderGeometry(0.037, 0.037, 0.016, 14), getMat('darkSteel'), 0, -0.05, 0));
      // Fuse head, safety spoon, silver pull-ring
      group.add(makePart(new THREE.CylinderGeometry(0.014, 0.018, 0.024, 10), getMat('gunmetal'), 0, 0.076, 0));
      group.add(makePart(new THREE.BoxGeometry(0.012, 0.075, 0.01), getMat('darkSteel'), 0.038, 0.038, 0, 0, 0, -0.14));
      group.add(makePart(new THREE.BoxGeometry(0.038, 0.009, 0.012), getMat('darkSteel'), 0.016, 0.082, 0));
      group.add(makePart(new THREE.TorusGeometry(0.014, 0.003, 6, 12), getMat('chrome'), -0.022, 0.078, 0, 0, Math.PI / 2));

      muzzlePosition.set(0, 0.06, -0.05);
      break;
    }

    case 'c4': {
      // Olive-tan molded C4 explosive satchel brick with straps, keypad, screen, wires & red LED
      group.add(makePart(new THREE.BoxGeometry(0.18, 0.058, 0.135), getMat('c4Pack'), 0, 0, 0));
      // Heavy black binding straps wrapping brick
      group.add(makePart(new THREE.BoxGeometry(0.022, 0.064, 0.14), getMat('matteBlack'), -0.058, 0, 0));
      group.add(makePart(new THREE.BoxGeometry(0.022, 0.064, 0.14), getMat('matteBlack'), 0.058, 0, 0));
      // Embedded metallic keypad housing + glowing green LCD display
      group.add(makePart(new THREE.BoxGeometry(0.088, 0.018, 0.098), getMat('darkSteel'), 0.005, 0.034, 0.004));
      group.add(makePart(new THREE.BoxGeometry(0.068, 0.006, 0.026), getMat('lcdScreen'), 0.005, 0.044, -0.026));
      // Mini keypad buttons grid (3x3)
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
          group.add(
            makePart(
              new THREE.BoxGeometry(0.014, 0.006, 0.012),
              getMat('chrome'),
              -0.015 + c * 0.02,
              0.044,
              0.004 + r * 0.017,
            ),
          );
        }
      }
      // Coiled detonator wire + armed red LED
      group.add(makePart(new THREE.BoxGeometry(0.06, 0.012, 0.012), getMat('wireRed'), -0.032, 0.036, -0.048, 0, 0.3, 0));
      group.add(makePart(new THREE.BoxGeometry(0.012, 0.012, 0.052), getMat('brass'), -0.064, 0.034, -0.018));
      group.add(makePart(new THREE.SphereGeometry(0.009, 8, 8), getMat('redLed'), 0.038, 0.046, -0.032));

      muzzlePosition.set(0.038, 0.052, -0.032);
      break;
    }
  }

  return { group, muzzlePosition };
}

export function disposeObject3D(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      geometries.add(mesh.geometry);
    }
    if (mesh.material) {
      if (Array.isArray(mesh.material)) {
        for (const m of mesh.material) materials.add(m);
      } else {
        materials.add(mesh.material);
      }
    }
  });

  for (const g of geometries) g.dispose();
  for (const m of materials) m.dispose();
}

interface WeaponPose {
  pos: THREE.Vector3;
  rot: THREE.Euler;
  leftHandTarget: THREE.Vector3 | null;
  rightHandTarget: THREE.Vector3;
}

const WEAPON_POSES: Record<WeaponId, WeaponPose> = {
  ak47: {
    pos: new THREE.Vector3(0.22, -0.22, -0.45),
    rot: new THREE.Euler(0.01, 0.045, 0),
    leftHandTarget: new THREE.Vector3(-0.01, -0.005, -0.27),
    rightHandTarget: new THREE.Vector3(0.005, -0.055, 0.03),
  },
  m4a1: {
    pos: new THREE.Vector3(0.22, -0.22, -0.46),
    rot: new THREE.Euler(0.01, 0.045, 0),
    leftHandTarget: new THREE.Vector3(-0.01, 0.0, -0.29),
    rightHandTarget: new THREE.Vector3(0.005, -0.052, 0.02),
  },
  mp5: {
    pos: new THREE.Vector3(0.21, -0.21, -0.43),
    rot: new THREE.Euler(0.01, 0.05, 0),
    leftHandTarget: new THREE.Vector3(-0.01, 0.0, -0.25),
    rightHandTarget: new THREE.Vector3(0.005, -0.048, 0.025),
  },
  p90: {
    pos: new THREE.Vector3(0.2, -0.21, -0.41),
    rot: new THREE.Euler(0.015, 0.055, 0),
    leftHandTarget: new THREE.Vector3(-0.012, -0.04, -0.23),
    rightHandTarget: new THREE.Vector3(0.006, -0.046, -0.05),
  },
  nova: {
    pos: new THREE.Vector3(0.23, -0.225, -0.47),
    rot: new THREE.Euler(0.01, 0.045, 0),
    leftHandTarget: new THREE.Vector3(-0.01, 0.002, -0.33),
    rightHandTarget: new THREE.Vector3(0.006, -0.034, 0.05),
  },
  xm1014: {
    pos: new THREE.Vector3(0.225, -0.22, -0.46),
    rot: new THREE.Euler(0.01, 0.045, 0),
    leftHandTarget: new THREE.Vector3(-0.01, 0.006, -0.31),
    rightHandTarget: new THREE.Vector3(0.006, -0.05, 0.03),
  },
  awp: {
    pos: new THREE.Vector3(0.23, -0.23, -0.48),
    rot: new THREE.Euler(0.01, 0.04, 0),
    leftHandTarget: new THREE.Vector3(-0.01, -0.012, -0.32),
    rightHandTarget: new THREE.Vector3(0.005, -0.052, 0.035),
  },
  deagle: {
    pos: new THREE.Vector3(0.2, -0.21, -0.42),
    rot: new THREE.Euler(0.02, 0.055, 0),
    leftHandTarget: new THREE.Vector3(-0.022, -0.068, 0.01),
    rightHandTarget: new THREE.Vector3(0.008, -0.055, 0.015),
  },
  usp: {
    pos: new THREE.Vector3(0.195, -0.205, -0.41),
    rot: new THREE.Euler(0.02, 0.055, 0),
    leftHandTarget: new THREE.Vector3(-0.02, -0.062, 0.005),
    rightHandTarget: new THREE.Vector3(0.008, -0.048, 0.01),
  },
  knife: {
    pos: new THREE.Vector3(0.24, -0.22, -0.38),
    rot: new THREE.Euler(0.18, 0.34, 0.18),
    leftHandTarget: null,
    rightHandTarget: new THREE.Vector3(0.0, -0.012, 0.005),
  },
  he: {
    pos: new THREE.Vector3(0.21, -0.2, -0.36),
    rot: new THREE.Euler(0.08, -0.18, 0.08),
    leftHandTarget: null,
    rightHandTarget: new THREE.Vector3(0.0, -0.02, 0.02),
  },
  flash: {
    pos: new THREE.Vector3(0.21, -0.2, -0.36),
    rot: new THREE.Euler(0.08, -0.18, 0.08),
    leftHandTarget: null,
    rightHandTarget: new THREE.Vector3(0.0, -0.02, 0.02),
  },
  smoke: {
    pos: new THREE.Vector3(0.21, -0.2, -0.36),
    rot: new THREE.Euler(0.08, -0.18, 0.08),
    leftHandTarget: null,
    rightHandTarget: new THREE.Vector3(0.0, -0.02, 0.02),
  },
  c4: {
    pos: new THREE.Vector3(0.02, -0.22, -0.36),
    rot: new THREE.Euler(0.55, 0.0, 0.0),
    leftHandTarget: new THREE.Vector3(-0.11, -0.015, 0.02),
    rightHandTarget: new THREE.Vector3(0.11, -0.015, 0.02),
  },
};

interface TeamArmPalette {
  sleeve: string;
  glove: string;
  wrist: string;
}

const TEAM_ARM_PALETTES: Record<Team, TeamArmPalette> = {
  ct: { sleeve: '#2c507d', glove: '#323a48', wrist: '#3f4c5e' },
  t: { sleeve: '#c8a370', glove: '#423d34', wrist: '#d9ac8a' },
  ffa: { sleeve: '#4b5566', glove: '#333a45', wrist: '#424b58' },
  spec: { sleeve: '#4b5566', glove: '#333a45', wrist: '#424b58' },
};

/**
 * First-person weapon viewmodel controller rendered in its own scene/depth pass
 * so weapons never clip into map walls.
 */
export class ViewmodelController {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;

  private readonly rigRoot: THREE.Group;
  private readonly animGroup: THREE.Group;
  private readonly weaponAnchor: THREE.Group;
  private readonly leftArmGroup: THREE.Group;
  private readonly rightArmGroup: THREE.Group;
  private readonly muzzleFlashGroup: THREE.Group;
  private readonly muzzleLight: THREE.PointLight;

  private readonly sleeveMat: THREE.MeshStandardMaterial;
  private readonly gloveMat: THREE.MeshStandardMaterial;
  private readonly wristMat: THREE.MeshStandardMaterial;
  private readonly flashCoreMat: THREE.MeshBasicMaterial;
  private readonly flashFinMat: THREE.MeshBasicMaterial;

  private readonly keyLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;

  private readonly weaponCache = new Map<WeaponId, BuiltWeaponMesh>();
  private activeWeaponId: WeaponId | null = null;
  private activeTeam: Team | null = null;
  private visible = true;

  // Animation states
  private idleTime = 0;
  private bobPhase = 0;
  private bobBlend = 0;
  private equipTimer = 1;
  private equipDuration = 0.45;
  private recoilZ = 0;
  private recoilPitch = 0;
  private recoilRoll = 0;
  private muzzleFlashTimer = 0;
  private slashTimer = 0;
  private throwTimer = 0;
  private boltCycleTimer = 0;
  private inspectTimer = 0;
  private readonly inspectDuration = 2.1;

  constructor(aspect: number) {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(62, Math.max(0.1, aspect), 0.01, 10);

    // Studio 4-point lighting dedicated to viewmodel readability (no envMap crush)
    this.hemiLight = new THREE.HemisphereLight('#ffffff', '#758296', 1.6);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight('#fff7ea', 1.75);
    this.keyLight.position.set(1.6, 2.5, 2.2);
    this.scene.add(this.keyLight);

    const rimLight = new THREE.DirectionalLight('#b8d8f8', 0.95);
    rimLight.position.set(-2.2, 1.3, 0.8);
    this.scene.add(rimLight);

    const frontFillLight = new THREE.DirectionalLight('#dce8f5', 0.62);
    frontFillLight.position.set(0.5, -0.6, 2.0);
    this.scene.add(frontFillLight);

    this.rigRoot = new THREE.Group();
    this.animGroup = new THREE.Group();
    this.weaponAnchor = new THREE.Group();
    this.rigRoot.add(this.animGroup);
    this.animGroup.add(this.weaponAnchor);
    this.scene.add(this.rigRoot);

    this.sleeveMat = new THREE.MeshStandardMaterial({ color: '#1f3a5c', roughness: 0.84, metalness: 0.06 });
    this.gloveMat = new THREE.MeshStandardMaterial({ color: '#1a2029', roughness: 0.72, metalness: 0.14 });
    this.wristMat = new THREE.MeshStandardMaterial({ color: '#26303d', roughness: 0.78, metalness: 0.05 });

    this.rightArmGroup = this.buildArmMesh();
    this.leftArmGroup = this.buildArmMesh();
    this.weaponAnchor.add(this.rightArmGroup);
    this.weaponAnchor.add(this.leftArmGroup);

    // Glowing additive 3D muzzle flash starburst + point light
    this.muzzleFlashGroup = new THREE.Group();
    this.muzzleFlashGroup.visible = false;
    this.flashCoreMat = new THREE.MeshBasicMaterial({
      color: '#fff6c2',
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.flashFinMat = new THREE.MeshBasicMaterial({
      color: '#ff9b2e',
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const core = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 8), this.flashCoreMat);
    this.muzzleFlashGroup.add(core);
    for (let i = 0; i < 3; i++) {
      const fin = new THREE.Mesh(new THREE.PlaneGeometry(0.14, 0.055), this.flashFinMat);
      fin.rotation.z = (i * Math.PI) / 3;
      this.muzzleFlashGroup.add(fin);
    }
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.038, 0.14, 8, 1, true), this.flashFinMat);
    cone.rotation.x = -Math.PI / 2;
    cone.position.z = -0.06;
    this.muzzleFlashGroup.add(cone);
    this.weaponAnchor.add(this.muzzleFlashGroup);

    this.muzzleLight = new THREE.PointLight('#ffaa44', 0, 2.5);
    this.weaponAnchor.add(this.muzzleLight);
  }

  private buildArmMesh(): THREE.Group {
    const arm = new THREE.Group();
    // Forearm sleeve stretching along +Z from wrist back toward shoulder
    const sleeve = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.064, 0.48), this.sleeveMat);
    sleeve.position.set(0, 0, 0.28);
    arm.add(sleeve);

    // Wrist cuff
    const wrist = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.052, 0.048), this.wristMat);
    wrist.position.set(0, 0, 0.045);
    arm.add(wrist);

    // Gloved hand & knuckle block at local origin
    const glove = new THREE.Mesh(new THREE.BoxGeometry(0.058, 0.056, 0.072), this.gloveMat);
    glove.position.set(0, 0, 0.0);
    arm.add(glove);

    return arm;
  }

  private positionArm(
    arm: THREE.Group,
    handTarget: THREE.Vector3,
    shoulderOrigin: THREE.Vector3,
  ): void {
    arm.position.copy(handTarget);
    // Orient arm in weapon-anchor local space so local +Z points from handTarget to shoulderOrigin
    const toShoulder = shoulderOrigin.clone().sub(handTarget);
    if (toShoulder.lengthSq() > 1e-6) {
      toShoulder.normalize();
      arm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), toShoulder);
    }
  }

  setAspect(aspect: number): void {
    this.camera.aspect = Math.max(0.1, aspect);
    this.camera.updateProjectionMatrix();
  }

  syncMapLighting(sunColor: string, ambientColor: string): void {
    this.keyLight.color.set(sunColor).lerp(new THREE.Color('#ffffff'), 0.45);
    this.hemiLight.color.set(ambientColor).lerp(new THREE.Color('#ffffff'), 0.35);
  }

  isVisible(): boolean {
    return this.visible;
  }

  /** Clears transient firing/muzzle/recoil/inspect animation state when leaving a match. */
  resetTransientState(): void {
    this.recoilZ = 0;
    this.recoilPitch = 0;
    this.recoilRoll = 0;
    this.slashTimer = 0;
    this.throwTimer = 0;
    this.boltCycleTimer = 0;
    this.inspectTimer = 0;
    this.muzzleFlashTimer = 0;
    this.muzzleFlashGroup.visible = false;
    this.muzzleLight.intensity = 0;
  }

  /** Trigger smooth CS-style 2.1s weapon showcase/inspect animation. */
  triggerInspect(): void {
    if (!this.visible) return;
    this.inspectTimer = this.inspectDuration;
  }

  private ensureWeapon(weaponId: WeaponId): void {
    if (this.activeWeaponId === weaponId) return;

    for (const built of this.weaponCache.values()) {
      built.group.visible = false;
    }

    let built = this.weaponCache.get(weaponId);
    if (!built) {
      built = createWeaponMesh(weaponId);
      this.weaponCache.set(weaponId, built);
      this.weaponAnchor.add(built.group);
    }

    built.group.visible = true;
    this.activeWeaponId = weaponId;

    // Reset equip animation
    this.equipDuration = Math.max(0.24, WEAPONS[weaponId].deployTimeSec * 0.62);
    this.equipTimer = 0;
    this.recoilZ = 0;
    this.recoilPitch = 0;
    this.recoilRoll = 0;
    this.slashTimer = 0;
    this.throwTimer = 0;
    this.boltCycleTimer = 0;
    this.inspectTimer = 0;
    this.muzzleFlashTimer = 0;
    this.muzzleFlashGroup.visible = false;
    this.muzzleLight.intensity = 0;

    const pose = WEAPON_POSES[weaponId];
    this.rigRoot.position.copy(pose.pos);
    this.rigRoot.rotation.copy(pose.rot);

    this.muzzleFlashGroup.position.copy(built.muzzlePosition);
    this.muzzleLight.position.copy(built.muzzlePosition);

    // Position first-person sleeved arms cleanly onto weapon grip/handguard
    this.positionArm(
      this.rightArmGroup,
      pose.rightHandTarget,
      new THREE.Vector3(0.22, -0.34, 0.38),
    );
    this.rightArmGroup.visible = true;

    if (pose.leftHandTarget) {
      this.leftArmGroup.visible = true;
      this.positionArm(
        this.leftArmGroup,
        pose.leftHandTarget,
        new THREE.Vector3(-0.34, -0.34, 0.24),
      );
    } else {
      this.leftArmGroup.visible = false;
    }
  }

  private ensureTeam(team: Team): void {
    if (this.activeTeam === team) return;
    this.activeTeam = team;
    const palette = TEAM_ARM_PALETTES[team];
    this.sleeveMat.color.set(palette.sleeve);
    this.gloveMat.color.set(palette.glove);
    this.wristMat.color.set(palette.wrist);
  }

  triggerFire(weaponId: WeaponId): void {
    this.ensureWeapon(weaponId);
    // Firing immediately cancels inspect animation
    this.inspectTimer = 0;

    if (weaponId === 'c4') {
      return;
    }

    if (weaponId === 'knife') {
      this.slashTimer = 0.3;
      return;
    }

    if (weaponId === 'he' || weaponId === 'flash' || weaponId === 'smoke') {
      this.throwTimer = 0.34;
      return;
    }

    const isSuppressed = weaponId === 'm4a1' || weaponId === 'usp' || weaponId === 'mp5';
    const isHeavy = weaponId === 'awp' || weaponId === 'deagle' || weaponId === 'nova' || weaponId === 'xm1014';

    if (weaponId === 'awp') {
      this.recoilZ = Math.min(0.14, this.recoilZ + 0.12);
      this.recoilPitch = Math.min(0.32, this.recoilPitch + 0.25);
      this.recoilRoll = (Math.random() - 0.5) * 0.14;
      this.boltCycleTimer = 0.72;
    } else if (weaponId === 'nova') {
      this.recoilZ = Math.min(0.13, this.recoilZ + 0.105);
      this.recoilPitch = Math.min(0.3, this.recoilPitch + 0.23);
      this.recoilRoll = (Math.random() - 0.5) * 0.11;
      this.boltCycleTimer = 0.54;
    } else if (weaponId === 'xm1014') {
      this.recoilZ = Math.min(0.11, this.recoilZ + 0.082);
      this.recoilPitch = Math.min(0.24, this.recoilPitch + 0.16);
      this.recoilRoll = (Math.random() - 0.5) * 0.09;
    } else if (weaponId === 'deagle') {
      this.recoilZ = Math.min(0.11, this.recoilZ + 0.085);
      this.recoilPitch = Math.min(0.3, this.recoilPitch + 0.22);
      this.recoilRoll = (Math.random() - 0.5) * 0.1;
    } else if (weaponId === 'ak47') {
      this.recoilZ = Math.min(0.09, this.recoilZ + 0.052);
      this.recoilPitch = Math.min(0.2, this.recoilPitch + 0.1);
      this.recoilRoll = (Math.random() - 0.5) * 0.07;
    } else if (weaponId === 'm4a1') {
      this.recoilZ = Math.min(0.07, this.recoilZ + 0.036);
      this.recoilPitch = Math.min(0.14, this.recoilPitch + 0.068);
      this.recoilRoll = (Math.random() - 0.5) * 0.045;
    } else if (weaponId === 'mp5') {
      this.recoilZ = Math.min(0.055, this.recoilZ + 0.028);
      this.recoilPitch = Math.min(0.1, this.recoilPitch + 0.048);
      this.recoilRoll = (Math.random() - 0.5) * 0.035;
    } else if (weaponId === 'p90') {
      this.recoilZ = Math.min(0.06, this.recoilZ + 0.032);
      this.recoilPitch = Math.min(0.11, this.recoilPitch + 0.055);
      this.recoilRoll = (Math.random() - 0.5) * 0.05;
    } else {
      // usp
      this.recoilZ = Math.min(0.065, this.recoilZ + 0.04);
      this.recoilPitch = Math.min(0.15, this.recoilPitch + 0.085);
      this.recoilRoll = (Math.random() - 0.5) * 0.04;
    }

    // Muzzle flash
    this.muzzleFlashTimer = isHeavy ? 0.065 : isSuppressed ? 0.032 : 0.048;
    const scale =
      weaponId === 'awp'
        ? 1.55
        : weaponId === 'nova' || weaponId === 'xm1014'
          ? 1.4
          : weaponId === 'deagle'
            ? 1.15
            : isSuppressed
              ? 0.42
              : 0.92;
    this.muzzleFlashGroup.scale.setScalar(scale * (0.85 + Math.random() * 0.3));
    this.muzzleFlashGroup.rotation.z = Math.random() * Math.PI * 2;
    this.flashFinMat.color.set(isSuppressed ? '#9fd4ff' : '#ff9824');
    this.flashCoreMat.color.set(isSuppressed ? '#e6f6ff' : '#fff7c4');
    this.muzzleFlashGroup.visible = true;
    this.muzzleLight.color.set(isSuppressed ? '#90ccff' : '#ffaa38');
    this.muzzleLight.intensity = isSuppressed ? 1.2 : isHeavy ? 4.2 : 2.8;
  }

  update(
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
    const safeDt = clamp(dt, 0, 0.1);
    this.visible = alive && !scoped;
    this.rigRoot.visible = this.visible;

    this.ensureTeam(team);
    this.ensureWeapon(weaponId);

    // Advance timers
    this.idleTime += safeDt;
    if (this.equipTimer < 1) {
      this.equipTimer = Math.min(1, this.equipTimer + safeDt / this.equipDuration);
    }

    // Walk bobbing scaled by ground speed
    const normSpeed = grounded ? clamp(speed / 5.8, 0, 1.2) : 0;
    const bobLerp = 1 - Math.exp(-10 * safeDt);
    this.bobBlend += (normSpeed - this.bobBlend) * bobLerp;
    this.bobPhase += safeDt * (6.2 + normSpeed * 5.2);

    // Exponential recoil recovery
    const recoilDecay = Math.exp(-15 * safeDt);
    this.recoilZ *= recoilDecay;
    this.recoilPitch *= recoilDecay;
    this.recoilRoll *= recoilDecay;

    if (this.slashTimer > 0) {
      this.slashTimer = Math.max(0, this.slashTimer - safeDt);
    }
    if (this.throwTimer > 0) {
      this.throwTimer = Math.max(0, this.throwTimer - safeDt);
    }
    if (this.boltCycleTimer > 0) {
      this.boltCycleTimer = Math.max(0, this.boltCycleTimer - safeDt);
    }

    // Cancel inspect immediately on reload, scope, death, or equip transition
    if (reloading || scoped || !alive || this.equipTimer < 1) {
      this.inspectTimer = 0;
    } else if (this.inspectTimer > 0) {
      this.inspectTimer = Math.max(0, this.inspectTimer - safeDt);
    }

    // Muzzle flash fade
    if (this.muzzleFlashTimer > 0) {
      this.muzzleFlashTimer = Math.max(0, this.muzzleFlashTimer - safeDt);
      if (this.muzzleFlashTimer <= 0) {
        this.muzzleFlashGroup.visible = false;
        this.muzzleLight.intensity = 0;
      } else {
        this.muzzleLight.intensity *= Math.exp(-24 * safeDt);
      }
    }

    // Compose procedural animation offsets on animGroup
    let ox = Math.sin(this.idleTime * 1.55) * 0.0035;
    let oy = Math.sin(this.idleTime * 3.1) * 0.0025;
    let oz = 0;
    let rx = 0;
    let ry = 0;
    let rz = 0;

    // Movement bob
    ox += Math.cos(this.bobPhase) * 0.014 * this.bobBlend;
    oy += -Math.abs(Math.sin(this.bobPhase)) * 0.015 * this.bobBlend;
    rz += Math.cos(this.bobPhase) * 0.028 * this.bobBlend;

    // Equip raise ease-out cubic
    if (this.equipTimer < 1) {
      const inv = 1 - this.equipTimer;
      const ease = inv * inv * inv;
      oy -= ease * 0.25;
      oz += ease * 0.08;
      rx -= ease * 0.62;
    }

    // Recoil kickback & pitch pop
    oz += this.recoilZ;
    rx += this.recoilPitch;
    rz += this.recoilRoll;

    // AWP / Nova subtle bolt/pump cycle tilt after firing
    if ((weaponId === 'awp' || weaponId === 'nova') && this.boltCycleTimer > 0 && this.boltCycleTimer < 0.48) {
      const p = 1 - this.boltCycleTimer / 0.48;
      const wave = Math.sin(p * Math.PI);
      rz += wave * (weaponId === 'nova' ? 0.16 : 0.24);
      oy -= wave * 0.03;
      rx += wave * (weaponId === 'nova' ? 0.11 : 0.06);
      if (weaponId === 'nova') {
        oz += wave * 0.03;
      }
    }

    // Smooth CS-style ~2.1s weapon inspect showcase
    if (this.inspectTimer > 0) {
      const p = 1 - this.inspectTimer / this.inspectDuration; // 0 -> 1
      const smooth = (t: number) => t * t * (3 - 2 * t);
      if (weaponId === 'knife') {
        // Flashy knife wrist flip + side showcase
        const env = Math.sin(p * Math.PI);
        ox -= env * 0.07;
        oy += env * 0.04;
        oz -= env * 0.03;
        rx += env * 0.25 + smooth(clamp(p / 0.7, 0, 1)) * Math.PI * 2;
        ry -= env * 0.55;
        rz += Math.sin(p * Math.PI * 2) * 0.35;
      } else {
        // 3-phase gun tilt: show left profile -> flip to right profile -> ease back
        let lift = 0;
        let yawTilt = 0;
        let rollTilt = 0;
        let pitchTilt = 0;
        if (p < 0.24) {
          const k = smooth(p / 0.24);
          lift = k;
          yawTilt = -0.82 * k;
          rollTilt = 0.36 * k;
          pitchTilt = 0.16 * k;
        } else if (p < 0.62) {
          const k = smooth((p - 0.24) / 0.38);
          lift = 1;
          yawTilt = -0.82 + 1.38 * k;
          rollTilt = 0.36 - 0.72 * k;
          pitchTilt = 0.16 - 0.06 * k;
        } else {
          const k = 1 - smooth((p - 0.62) / 0.38);
          lift = k;
          yawTilt = 0.56 * k;
          rollTilt = -0.36 * k;
          pitchTilt = 0.1 * k;
        }
        ox -= lift * 0.065;
        oy += lift * 0.032;
        oz -= lift * 0.02;
        ry += yawTilt;
        rz += rollTilt;
        rx += pitchTilt;
      }
    }

    // Reload dip & tilt with mid-reload magazine insert bump
    if (reloading) {
      const p = clamp(reloadProgress, 0, 1);
      const envelope = Math.sin(p * Math.PI);
      const magTap = Math.exp(-Math.pow((p - 0.56) / 0.08, 2));
      oy -= envelope * 0.145 - magTap * 0.025;
      ox -= envelope * 0.04;
      rz += envelope * 0.46;
      rx -= envelope * 0.26 - magTap * 0.08;
    }

    // Knife slash arc
    if (this.slashTimer > 0) {
      const t = 1 - this.slashTimer / 0.3;
      const sweep = Math.sin(t * Math.PI);
      const forward = Math.sin(Math.min(1, t * 1.4) * Math.PI);
      ox -= sweep * 0.24;
      oy -= sweep * 0.06;
      oz -= forward * 0.16;
      ry += sweep * 0.95;
      rz += sweep * 0.72;
      rx -= sweep * 0.35;
    }

    // Grenade pull & forward throw motion
    if (this.throwTimer > 0) {
      const t = 1 - this.throwTimer / 0.34;
      if (t < 0.35) {
        const pull = t / 0.35;
        oz += pull * 0.14;
        oy += pull * 0.05;
        rx += pull * 0.35;
      } else {
        const snap = Math.sin(((t - 0.35) / 0.65) * Math.PI);
        oz -= snap * 0.22;
        oy -= snap * 0.08;
        rx -= snap * 0.65;
      }
    }

    this.animGroup.position.set(ox, oy, oz);
    this.animGroup.rotation.set(rx, ry, rz);
  }

  dispose(): void {
    for (const built of this.weaponCache.values()) {
      disposeObject3D(built.group);
    }
    this.weaponCache.clear();
    disposeObject3D(this.leftArmGroup);
    disposeObject3D(this.rightArmGroup);
    disposeObject3D(this.muzzleFlashGroup);
    this.sleeveMat.dispose();
    this.gloveMat.dispose();
    this.wristMat.dispose();
    this.flashCoreMat.dispose();
    this.flashFinMat.dispose();
    this.scene.clear();
  }
}
