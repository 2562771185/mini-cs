import * as THREE from 'three';
import type { Team } from '../../shared/protocol';
import { WEAPONS, getKnifeSkinById, getWeaponCategory, type WeaponCategory, type WeaponId } from '../../shared/weapons';

export interface BuiltWeaponMesh {
  group: THREE.Group;
  muzzlePosition: THREE.Vector3;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function weaponHash(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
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

/**
 * Creates a recognizable low-poly 3D weapon mesh oriented with barrel pointing along -Z
 * and grip anchored near origin (0, 0, 0). Used by both first-person viewmodels and
 * third-person character models.
 */
export function createWeaponMesh(weaponId: WeaponId, opts?: { knifeSkin?: string }): BuiltWeaponMesh {
  const group = new THREE.Group();
  group.name = `weapon_${weaponId}`;

  const darkSteel = new THREE.MeshStandardMaterial({
    color: '#4a5462',
    roughness: 0.44,
    metalness: 0.28,
  });
  const gunmetal = new THREE.MeshStandardMaterial({
    color: '#697788',
    roughness: 0.38,
    metalness: 0.34,
  });
  const matteBlack = new THREE.MeshStandardMaterial({
    color: '#373f4b',
    roughness: 0.62,
    metalness: 0.16,
  });
  const wood = new THREE.MeshStandardMaterial({
    color: '#9c6030',
    roughness: 0.7,
    metalness: 0.05,
  });
  const woodDark = new THREE.MeshStandardMaterial({
    color: '#7a4822',
    roughness: 0.74,
    metalness: 0.04,
  });
  const chrome = new THREE.MeshStandardMaterial({
    color: '#dce4ec',
    roughness: 0.26,
    metalness: 0.36,
  });
  const olive = new THREE.MeshStandardMaterial({
    color: '#5b7246',
    roughness: 0.62,
    metalness: 0.12,
  });
  const brass = new THREE.MeshStandardMaterial({
    color: '#cfa852',
    roughness: 0.36,
    metalness: 0.32,
  });
  const scopeLens = new THREE.MeshStandardMaterial({
    color: '#2665a0',
    emissive: '#143b63',
    roughness: 0.18,
    metalness: 0.34,
  });
  const blueStripe = new THREE.MeshStandardMaterial({
    color: '#2e7eed',
    roughness: 0.45,
    metalness: 0.16,
  });

  const muzzlePosition = new THREE.Vector3(0, 0.05, -0.5);

  switch (weaponId) {
    case 'ak47': {
      // Stamped steel receiver + dust cover
      group.add(makePart(new THREE.BoxGeometry(0.048, 0.068, 0.26), darkSteel, 0, 0.032, -0.06));
      group.add(makePart(new THREE.BoxGeometry(0.042, 0.022, 0.24), gunmetal, 0, 0.072, -0.055));

      // Wooden buttstock angled slightly down
      group.add(makePart(new THREE.BoxGeometry(0.044, 0.068, 0.22), wood, 0, 0.008, 0.17, 0.12, 0, 0));
      group.add(makePart(new THREE.BoxGeometry(0.046, 0.09, 0.024), matteBlack, 0, -0.006, 0.275));

      // Wooden pistol grip
      group.add(makePart(new THREE.BoxGeometry(0.036, 0.11, 0.044), woodDark, 0, -0.048, 0.03, 0.28, 0, 0));

      // Wooden upper & lower handguard
      group.add(makePart(new THREE.BoxGeometry(0.046, 0.044, 0.19), wood, 0, 0.022, -0.28));
      group.add(makePart(new THREE.BoxGeometry(0.04, 0.028, 0.16), woodDark, 0, 0.055, -0.27));

      // Gas tube + exposed steel barrel + slant muzzle brake
      const barrel = makePart(
        new THREE.CylinderGeometry(0.011, 0.011, 0.26, 8),
        darkSteel,
        0,
        0.042,
        -0.48,
        Math.PI / 2,
      );
      group.add(barrel);
      const gasTube = makePart(
        new THREE.CylinderGeometry(0.0085, 0.0085, 0.16, 8),
        gunmetal,
        0,
        0.066,
        -0.36,
        Math.PI / 2,
      );
      group.add(gasTube);
      // Front sight post
      group.add(makePart(new THREE.BoxGeometry(0.018, 0.044, 0.018), darkSteel, 0, 0.068, -0.54));
      group.add(makePart(new THREE.CylinderGeometry(0.013, 0.012, 0.045, 8), gunmetal, 0, 0.042, -0.615, Math.PI / 2));

      // Iconic curved banana magazine (3 angled segments)
      group.add(makePart(new THREE.BoxGeometry(0.032, 0.085, 0.058), matteBlack, 0, -0.036, -0.145, -0.18, 0, 0));
      group.add(makePart(new THREE.BoxGeometry(0.031, 0.085, 0.056), matteBlack, 0, -0.105, -0.168, -0.4, 0, 0));
      group.add(makePart(new THREE.BoxGeometry(0.03, 0.075, 0.054), darkSteel, 0, -0.165, -0.205, -0.62, 0, 0));

      // Charging handle on right
      group.add(makePart(new THREE.BoxGeometry(0.028, 0.014, 0.02), gunmetal, 0.032, 0.054, -0.1));

      muzzlePosition.set(0, 0.042, -0.64);
      break;
    }

    case 'm4a1': {
      // Matte black upper & lower receiver
      group.add(makePart(new THREE.BoxGeometry(0.048, 0.072, 0.25), matteBlack, 0, 0.032, -0.06));
      // Top picatinny tactical rail + flip sights
      group.add(makePart(new THREE.BoxGeometry(0.028, 0.016, 0.38), darkSteel, 0, 0.074, -0.15));
      group.add(makePart(new THREE.BoxGeometry(0.026, 0.032, 0.024), gunmetal, 0, 0.09, 0.01));
      group.add(makePart(new THREE.BoxGeometry(0.016, 0.036, 0.02), gunmetal, 0, 0.092, -0.4));

      // Collapsible buffer tube & tactical stock
      group.add(makePart(new THREE.CylinderGeometry(0.016, 0.016, 0.21, 8), darkSteel, 0, 0.044, 0.16, Math.PI / 2));
      group.add(makePart(new THREE.BoxGeometry(0.042, 0.1, 0.11), matteBlack, 0, 0.015, 0.23));

      // Ergonomic grip
      group.add(makePart(new THREE.BoxGeometry(0.036, 0.105, 0.042), matteBlack, 0, -0.048, 0.02, 0.24, 0, 0));

      // Tactical vented quad handguard
      group.add(makePart(new THREE.BoxGeometry(0.046, 0.052, 0.23), darkSteel, 0, 0.038, -0.3));
      // Side rail strips
      group.add(makePart(new THREE.BoxGeometry(0.054, 0.016, 0.2), gunmetal, 0, 0.038, -0.3));

      // Straight tactical magazine
      group.add(makePart(new THREE.BoxGeometry(0.03, 0.155, 0.056), gunmetal, 0, -0.07, -0.14, -0.08, 0, 0));

      // Exposed barrel neck + iconic cylindrical suppressor
      group.add(makePart(new THREE.CylinderGeometry(0.011, 0.011, 0.08, 8), darkSteel, 0, 0.042, -0.45, Math.PI / 2));
      group.add(makePart(new THREE.CylinderGeometry(0.02, 0.02, 0.22, 12), matteBlack, 0, 0.042, -0.59, Math.PI / 2));
      group.add(makePart(new THREE.CylinderGeometry(0.021, 0.021, 0.02, 12), gunmetal, 0, 0.042, -0.49, Math.PI / 2));

      muzzlePosition.set(0, 0.042, -0.71);
      break;
    }

    case 'awp': {
      // Signature olive-drab chassis + thumbhole buttstock
      group.add(makePart(new THREE.BoxGeometry(0.052, 0.068, 0.48), olive, 0, 0.02, -0.15));
      group.add(makePart(new THREE.BoxGeometry(0.048, 0.095, 0.22), olive, 0, 0.002, 0.18));
      // Cheek rest + black buttpad
      group.add(makePart(new THREE.BoxGeometry(0.05, 0.024, 0.11), matteBlack, 0, 0.056, 0.17));
      group.add(makePart(new THREE.BoxGeometry(0.05, 0.098, 0.022), matteBlack, 0, 0.002, 0.295));
      // Grip & box magazine
      group.add(makePart(new THREE.BoxGeometry(0.038, 0.105, 0.044), olive, 0, -0.046, 0.035, 0.22, 0, 0));
      group.add(makePart(new THREE.BoxGeometry(0.034, 0.07, 0.07), matteBlack, 0, -0.032, -0.12));

      // Bolt-action steel receiver & bolt handle on right
      group.add(makePart(new THREE.BoxGeometry(0.044, 0.034, 0.24), darkSteel, 0, 0.06, -0.07));
      group.add(makePart(new THREE.CylinderGeometry(0.007, 0.007, 0.055, 8), gunmetal, 0.034, 0.06, -0.02, 0, 0, Math.PI / 2));
      group.add(makePart(new THREE.SphereGeometry(0.012, 8, 8), matteBlack, 0.062, 0.058, -0.02));

      // Long fluted sniper barrel + heavy muzzle brake
      group.add(makePart(new THREE.CylinderGeometry(0.013, 0.016, 0.48, 10), darkSteel, 0, 0.052, -0.61, Math.PI / 2));
      group.add(makePart(new THREE.BoxGeometry(0.034, 0.03, 0.065), gunmetal, 0, 0.052, -0.855));

      // Folded bipod legs beneath forend
      group.add(makePart(new THREE.CylinderGeometry(0.007, 0.007, 0.2, 6), matteBlack, -0.022, -0.022, -0.44, Math.PI / 2));
      group.add(makePart(new THREE.CylinderGeometry(0.007, 0.007, 0.2, 6), matteBlack, 0.022, -0.022, -0.44, Math.PI / 2));

      // Tall telescopic sniper scope + mount rings + turrets + tinted lens
      group.add(makePart(new THREE.BoxGeometry(0.026, 0.042, 0.02), matteBlack, 0, 0.092, -0.04));
      group.add(makePart(new THREE.BoxGeometry(0.026, 0.042, 0.02), matteBlack, 0, 0.092, -0.18));
      group.add(makePart(new THREE.CylinderGeometry(0.018, 0.018, 0.28, 12), matteBlack, 0, 0.122, -0.11, Math.PI / 2));
      // Eyepiece bell (back) & wide objective bell (front)
      group.add(makePart(new THREE.CylinderGeometry(0.024, 0.02, 0.06, 12), darkSteel, 0, 0.122, 0.045, Math.PI / 2));
      group.add(makePart(new THREE.CylinderGeometry(0.029, 0.02, 0.075, 12), darkSteel, 0, 0.122, -0.275, Math.PI / 2));
      group.add(makePart(new THREE.CylinderGeometry(0.025, 0.025, 0.008, 12), scopeLens, 0, 0.122, -0.312, Math.PI / 2));
      group.add(makePart(new THREE.CylinderGeometry(0.019, 0.019, 0.008, 12), scopeLens, 0, 0.122, 0.075, Math.PI / 2));
      // Top & side scope turrets
      group.add(makePart(new THREE.CylinderGeometry(0.009, 0.009, 0.024, 8), gunmetal, 0, 0.146, -0.11));
      group.add(makePart(new THREE.CylinderGeometry(0.009, 0.009, 0.024, 8), gunmetal, 0.022, 0.122, -0.11, 0, 0, Math.PI / 2));

      muzzlePosition.set(0, 0.052, -0.895);
      break;
    }

    case 'deagle': {
      // Heavy brushed-chrome Desert Eagle slide & chunky barrel shroud
      group.add(makePart(new THREE.BoxGeometry(0.04, 0.052, 0.28), chrome, 0, 0.048, -0.11));
      // Top raised rail & sights
      group.add(makePart(new THREE.BoxGeometry(0.022, 0.012, 0.24), gunmetal, 0, 0.078, -0.11));
      group.add(makePart(new THREE.BoxGeometry(0.014, 0.012, 0.014), matteBlack, 0, 0.088, -0.235));
      // Lower chrome frame dust cover
      group.add(makePart(new THREE.BoxGeometry(0.036, 0.026, 0.24), gunmetal, 0, 0.012, -0.095));
      // Dark textured grip
      group.add(makePart(new THREE.BoxGeometry(0.037, 0.12, 0.054), matteBlack, 0, -0.052, 0.012, 0.24, 0, 0));
      // Trigger guard & hammer
      group.add(makePart(new THREE.BoxGeometry(0.018, 0.034, 0.056), darkSteel, 0, -0.015, -0.052));
      group.add(makePart(new THREE.BoxGeometry(0.014, 0.02, 0.018), darkSteel, 0, 0.046, 0.036, -0.35, 0, 0));

      muzzlePosition.set(0, 0.052, -0.26);
      break;
    }

    case 'usp': {
      // Compact matte black tactical pistol
      group.add(makePart(new THREE.BoxGeometry(0.033, 0.04, 0.195), darkSteel, 0, 0.045, -0.075));
      group.add(makePart(new THREE.BoxGeometry(0.03, 0.022, 0.18), matteBlack, 0, 0.016, -0.07));
      // Ejection port accent
      group.add(makePart(new THREE.BoxGeometry(0.035, 0.014, 0.044), gunmetal, 0, 0.052, -0.055));
      // Grip
      group.add(makePart(new THREE.BoxGeometry(0.031, 0.105, 0.044), matteBlack, 0, -0.045, 0.005, 0.22, 0, 0));
      // Trigger guard
      group.add(makePart(new THREE.BoxGeometry(0.016, 0.028, 0.046), matteBlack, 0, -0.01, -0.052));
      // Iconic cylindrical USP-S suppressor
      group.add(makePart(new THREE.CylinderGeometry(0.016, 0.016, 0.175, 12), matteBlack, 0, 0.045, -0.26, Math.PI / 2));
      group.add(makePart(new THREE.CylinderGeometry(0.017, 0.017, 0.016, 12), gunmetal, 0, 0.045, -0.18, Math.PI / 2));

      muzzlePosition.set(0, 0.045, -0.355);
      break;
    }

    case 'knife': {
      const skin = getKnifeSkinById(opts?.knifeSkin);
      if (skin) {
        const bladeMat = new THREE.MeshStandardMaterial({ color: skin.blade, roughness: 0.26, metalness: 0.58 });
        const handleMat = new THREE.MeshStandardMaterial({ color: skin.handle, roughness: 0.62, metalness: 0.2 });
        const accentMat = new THREE.MeshStandardMaterial({ color: skin.accent, roughness: 0.32, metalness: 0.45 });
        const curved = skin.model === 'karambit';
        const long =
          skin.model === 'm9' ||
          skin.model === 'bayonet' ||
          skin.model === 'bowie' ||
          skin.model === 'stiletto' ||
          skin.model === 'kukri';
        const dual = skin.model === 'shadow';
        const bladeLen = long ? 0.2 : 0.145;
        group.add(makePart(new THREE.CylinderGeometry(0.016, 0.019, 0.125, 8), handleMat, 0, -0.01, 0.0, Math.PI / 2 - 0.15));
        group.add(makePart(new THREE.BoxGeometry(0.024, 0.062, 0.016), accentMat, 0, 0.004, -0.065));
        group.add(makePart(new THREE.CylinderGeometry(0.018, 0.016, 0.018, 8), accentMat, 0, -0.02, 0.068, Math.PI / 2 - 0.15));
        if (curved) {
          group.add(makePart(new THREE.BoxGeometry(0.007, 0.034, 0.11), bladeMat, 0, 0.014, -0.12, -0.06, 0, 0));
          group.add(makePart(new THREE.BoxGeometry(0.006, 0.026, 0.085), bladeMat, -0.018, 0.03, -0.2, -0.4, 0.25, 0));
        } else {
          group.add(makePart(new THREE.BoxGeometry(0.007, 0.034, bladeLen), bladeMat, 0, 0.014, -0.06 - bladeLen * 0.5, -0.05, 0, 0));
          group.add(makePart(new THREE.BoxGeometry(0.006, 0.022, bladeLen * 0.4), bladeMat, 0, 0.025, -0.06 - bladeLen * 1.12, -0.3, 0, 0));
        }
        group.add(makePart(new THREE.BoxGeometry(0.009, 0.008, bladeLen * 0.8), accentMat, 0, 0.023, -0.06 - bladeLen * 0.45, -0.05, 0, 0));
        if (dual) {
          group.add(makePart(new THREE.BoxGeometry(0.007, 0.03, 0.115), bladeMat, 0.055, 0.014, -0.1, -0.05, 0, 0.35));
          group.add(makePart(new THREE.CylinderGeometry(0.014, 0.016, 0.11, 8), handleMat, 0.045, -0.01, 0.01, Math.PI / 2 - 0.15));
        }
        muzzlePosition.set(0, 0.036, -0.28);
        break;
      }
      // Ergonomic dark combat handle
      group.add(makePart(new THREE.CylinderGeometry(0.016, 0.019, 0.125, 8), matteBlack, 0, -0.01, 0.0, Math.PI / 2 - 0.15));
      // Steel crossguard
      group.add(makePart(new THREE.BoxGeometry(0.024, 0.064, 0.016), darkSteel, 0, 0.004, -0.065));
      // Pommel
      group.add(makePart(new THREE.CylinderGeometry(0.018, 0.016, 0.018, 8), gunmetal, 0, -0.02, 0.068, Math.PI / 2 - 0.15));
      // Sleek curved metallic combat blade (two angled tapering segments)
      group.add(makePart(new THREE.BoxGeometry(0.007, 0.034, 0.125), chrome, 0, 0.014, -0.132, -0.06, 0, 0));
      group.add(makePart(new THREE.BoxGeometry(0.006, 0.024, 0.088), chrome, 0, 0.028, -0.225, -0.28, 0, 0));
      // Dark fuller groove along spine
      group.add(makePart(new THREE.BoxGeometry(0.009, 0.009, 0.105), gunmetal, 0, 0.024, -0.13, -0.06, 0, 0));

      muzzlePosition.set(0, 0.036, -0.27);
      break;
    }

    case 'he': {
      // Olive grooved frag grenade body
      group.add(makePart(new THREE.SphereGeometry(0.046, 12, 10), olive, 0, 0.01, 0));
      // Horizontal segmentation grooves
      group.add(makePart(new THREE.TorusGeometry(0.045, 0.004, 6, 14), matteBlack, 0, 0.026, 0, Math.PI / 2));
      group.add(makePart(new THREE.TorusGeometry(0.047, 0.004, 6, 14), matteBlack, 0, 0.01, 0, Math.PI / 2));
      group.add(makePart(new THREE.TorusGeometry(0.044, 0.004, 6, 14), matteBlack, 0, -0.006, 0, Math.PI / 2));
      // Brass fuse cap
      group.add(makePart(new THREE.CylinderGeometry(0.016, 0.02, 0.03, 10), brass, 0, 0.062, 0));
      // Steel safety spoon lever
      group.add(makePart(new THREE.BoxGeometry(0.014, 0.068, 0.012), gunmetal, 0.038, 0.03, 0, 0, 0, -0.22));
      group.add(makePart(new THREE.BoxGeometry(0.038, 0.01, 0.014), gunmetal, 0.015, 0.072, 0));
      // Pull-ring pin
      group.add(makePart(new THREE.TorusGeometry(0.015, 0.003, 6, 12), chrome, -0.024, 0.068, 0, 0, Math.PI / 2));

      muzzlePosition.set(0, 0.06, -0.05);
      break;
    }

    case 'flash': {
      // Cylindrical metallic stun grenade canister with bright blue identification stripe
      group.add(makePart(new THREE.CylinderGeometry(0.034, 0.034, 0.118, 14), gunmetal, 0, 0.005, 0));
      group.add(makePart(new THREE.CylinderGeometry(0.0355, 0.0355, 0.026, 14), blueStripe, 0, 0.005, 0));
      // Top & bottom perforated dark rims
      group.add(makePart(new THREE.CylinderGeometry(0.036, 0.036, 0.018, 14), matteBlack, 0, 0.055, 0));
      group.add(makePart(new THREE.CylinderGeometry(0.036, 0.036, 0.018, 14), matteBlack, 0, -0.046, 0));
      // Fuse head, safety lever, silver pin ring
      group.add(makePart(new THREE.CylinderGeometry(0.014, 0.018, 0.024, 10), chrome, 0, 0.072, 0));
      group.add(makePart(new THREE.BoxGeometry(0.012, 0.072, 0.01), darkSteel, 0.036, 0.036, 0, 0, 0, -0.14));
      group.add(makePart(new THREE.BoxGeometry(0.036, 0.009, 0.012), darkSteel, 0.015, 0.078, 0));
      group.add(makePart(new THREE.TorusGeometry(0.014, 0.003, 6, 12), chrome, -0.022, 0.076, 0, 0, Math.PI / 2));

      muzzlePosition.set(0, 0.06, -0.05);
      break;
    }

    default: {
      const cat = getWeaponCategory(weaponId);
      if (cat === 'grenade') {
        const bodyColor =
          weaponId === 'smoke'
            ? '#7f8c8d'
            : weaponId === 'molotov'
              ? '#8a5a2b'
              : weaponId === 'incendiary'
                ? '#b4532a'
                : '#4f5b66';
        const bandColor =
          weaponId === 'smoke'
            ? '#e8edf0'
            : weaponId === 'molotov'
              ? '#c73b2c'
              : weaponId === 'incendiary'
                ? '#ffb347'
                : '#d9c34a';
        const bodyMat = new THREE.MeshStandardMaterial({
          color: bodyColor,
          roughness: 0.6,
          metalness: weaponId === 'molotov' ? 0.02 : 0.25,
        });
        const bandMat = new THREE.MeshStandardMaterial({ color: bandColor, roughness: 0.5, metalness: 0.15 });
        group.add(makePart(new THREE.CylinderGeometry(0.033, 0.033, 0.12, 12), bodyMat, 0, 0.005, 0));
        group.add(makePart(new THREE.CylinderGeometry(0.0345, 0.0345, 0.028, 12), bandMat, 0, 0.015, 0));
        group.add(makePart(new THREE.CylinderGeometry(0.014, 0.018, 0.024, 10), chrome, 0, 0.074, 0));
        group.add(makePart(new THREE.BoxGeometry(0.012, 0.07, 0.01), darkSteel, 0.036, 0.036, 0, 0, 0, -0.14));
        muzzlePosition.set(0, 0.06, -0.05);
        break;
      }
      // Generic low-poly gun mesh by weapon class; proportions & colour vary per weapon id
      const bodyMat =
        cat === 'sniper'
          ? olive
          : cat === 'shotgun'
            ? wood
            : cat === 'lmg'
              ? olive
              : cat === 'pistol'
                ? chrome
                : cat === 'smg'
                  ? gunmetal
                  : weaponHash(weaponId) % 2 === 0
                    ? darkSteel
                    : matteBlack;
      const isPistol = cat === 'pistol';
      const bodyLen = isPistol ? 0.19 : cat === 'smg' ? 0.28 : cat === 'sniper' || cat === 'lmg' ? 0.38 : cat === 'shotgun' ? 0.32 : 0.34;
      const barrelLen = isPistol ? 0.05 : cat === 'smg' ? 0.12 : cat === 'sniper' ? 0.45 : cat === 'shotgun' || cat === 'lmg' ? 0.32 : 0.25;
      group.add(makePart(new THREE.BoxGeometry(0.045, isPistol ? 0.048 : 0.066, bodyLen), bodyMat, 0, 0.035, -0.07));
      group.add(makePart(new THREE.BoxGeometry(0.034, 0.1, 0.042), matteBlack, 0, -0.048, isPistol ? 0.01 : 0.03, 0.24, 0, 0));
      group.add(
        makePart(
          new THREE.CylinderGeometry(0.010, 0.010, barrelLen, 8),
          darkSteel,
          0,
          0.045,
          -bodyLen * 0.5 - 0.08 - barrelLen * 0.5,
          Math.PI / 2,
        ),
      );
      if (!isPistol) {
        group.add(makePart(new THREE.BoxGeometry(0.042, 0.075, 0.18), cat === 'shotgun' || cat === 'lmg' ? wood : matteBlack, 0, 0.012, 0.14, 0.08, 0, 0));
        if (cat !== 'shotgun') {
          group.add(makePart(new THREE.BoxGeometry(0.032, 0.11, 0.055), matteBlack, 0, -0.055, -0.07, -0.15, 0, 0));
        }
      }
      if (WEAPONS[weaponId]?.canScope) {
        group.add(makePart(new THREE.CylinderGeometry(0.017, 0.017, 0.22, 10), matteBlack, 0, 0.1, -0.08, Math.PI / 2));
        group.add(makePart(new THREE.CylinderGeometry(0.024, 0.024, 0.008, 10), scopeLens, 0, 0.1, -0.19, Math.PI / 2));
      }
      if (cat === 'shotgun') {
        group.add(makePart(new THREE.BoxGeometry(0.04, 0.036, 0.12), wood, 0, 0.02, -0.22));
      }
      if (cat === 'lmg') {
        group.add(makePart(new THREE.BoxGeometry(0.075, 0.1, 0.12), olive, 0, -0.03, -0.05));
        group.add(makePart(new THREE.CylinderGeometry(0.007, 0.007, 0.2, 6), matteBlack, -0.022, -0.02, -0.34, Math.PI / 2));
      }
      muzzlePosition.set(0, 0.045, -bodyLen * 0.5 - 0.08 - barrelLen);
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

const WEAPON_POSES: Partial<Record<WeaponId, WeaponPose>> = {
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
};

const CATEGORY_POSES: Record<WeaponCategory, WeaponPose> = {
  pistol: {
    pos: new THREE.Vector3(0.195, -0.205, -0.41),
    rot: new THREE.Euler(0.02, 0.055, 0),
    leftHandTarget: new THREE.Vector3(-0.02, -0.062, 0.005),
    rightHandTarget: new THREE.Vector3(0.008, -0.048, 0.01),
  },
  smg: {
    pos: new THREE.Vector3(0.21, -0.215, -0.43),
    rot: new THREE.Euler(0.015, 0.05, 0),
    leftHandTarget: new THREE.Vector3(-0.01, -0.03, -0.2),
    rightHandTarget: new THREE.Vector3(0.005, -0.052, 0.03),
  },
  rifle: {
    pos: new THREE.Vector3(0.22, -0.22, -0.45),
    rot: new THREE.Euler(0.01, 0.045, 0),
    leftHandTarget: new THREE.Vector3(-0.01, -0.005, -0.27),
    rightHandTarget: new THREE.Vector3(0.005, -0.055, 0.03),
  },
  sniper: {
    pos: new THREE.Vector3(0.23, -0.23, -0.48),
    rot: new THREE.Euler(0.01, 0.04, 0),
    leftHandTarget: new THREE.Vector3(-0.01, -0.012, -0.32),
    rightHandTarget: new THREE.Vector3(0.005, -0.052, 0.035),
  },
  shotgun: {
    pos: new THREE.Vector3(0.22, -0.22, -0.46),
    rot: new THREE.Euler(0.01, 0.045, 0),
    leftHandTarget: new THREE.Vector3(-0.01, -0.02, -0.24),
    rightHandTarget: new THREE.Vector3(0.005, -0.055, 0.03),
  },
  lmg: {
    pos: new THREE.Vector3(0.23, -0.235, -0.47),
    rot: new THREE.Euler(0.01, 0.04, 0),
    leftHandTarget: new THREE.Vector3(-0.01, -0.03, -0.22),
    rightHandTarget: new THREE.Vector3(0.005, -0.055, 0.03),
  },
  knife: {
    pos: new THREE.Vector3(0.24, -0.22, -0.38),
    rot: new THREE.Euler(0.18, 0.34, 0.18),
    leftHandTarget: null,
    rightHandTarget: new THREE.Vector3(0.0, -0.012, 0.005),
  },
  grenade: {
    pos: new THREE.Vector3(0.21, -0.2, -0.36),
    rot: new THREE.Euler(0.08, -0.18, 0.08),
    leftHandTarget: null,
    rightHandTarget: new THREE.Vector3(0.0, -0.02, 0.02),
  },
};

function getWeaponPose(weaponId: WeaponId): WeaponPose {
  return WEAPON_POSES[weaponId] ?? CATEGORY_POSES[getWeaponCategory(weaponId)];
}

interface TeamArmPalette {
  sleeve: string;
  glove: string;
  wrist: string;
}

const TEAM_ARM_PALETTES: Record<Team, TeamArmPalette> = {
  ct: { sleeve: '#2c507d', glove: '#323a48', wrist: '#3f4c5e' },
  t: { sleeve: '#c8a370', glove: '#423d34', wrist: '#d9ac8a' },
  ffa: { sleeve: '#4b5566', glove: '#333a45', wrist: '#424b58' },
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

  private readonly weaponCache = new Map<string, BuiltWeaponMesh>();
  private activeWeaponId: WeaponId | null = null;
  private activeWeaponKey = '';
  private currentKnifeSkin = 'default';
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

  /** Clears transient firing/muzzle/recoil animation state when leaving a match. */
  resetTransientState(): void {
    this.recoilZ = 0;
    this.recoilPitch = 0;
    this.recoilRoll = 0;
    this.slashTimer = 0;
    this.throwTimer = 0;
    this.boltCycleTimer = 0;
    this.muzzleFlashTimer = 0;
    this.muzzleFlashGroup.visible = false;
    this.muzzleLight.intensity = 0;
  }

  private ensureWeapon(weaponId: WeaponId, knifeSkin?: string): void {
    const skin = knifeSkin ?? this.currentKnifeSkin;
    const cacheKey = weaponId === 'knife' ? `knife:${skin}` : weaponId;
    if (this.activeWeaponId === weaponId && this.activeWeaponKey === cacheKey) return;
    if (weaponId !== 'knife') this.currentKnifeSkin = skin;

    for (const built of this.weaponCache.values()) {
      built.group.visible = false;
    }

    let built = this.weaponCache.get(cacheKey);
    if (!built) {
      built = createWeaponMesh(weaponId, { knifeSkin: skin });
      this.weaponCache.set(cacheKey, built);
      this.weaponAnchor.add(built.group);
    }

    built.group.visible = true;
    this.activeWeaponId = weaponId;
    this.activeWeaponKey = cacheKey;

    // Reset equip animation
    this.equipDuration = Math.max(0.24, WEAPONS[weaponId].deployTimeSec * 0.62);
    this.equipTimer = 0;
    this.recoilZ = 0;
    this.recoilPitch = 0;
    this.recoilRoll = 0;
    this.slashTimer = 0;
    this.throwTimer = 0;
    this.boltCycleTimer = 0;
    this.muzzleFlashTimer = 0;
    this.muzzleFlashGroup.visible = false;
    this.muzzleLight.intensity = 0;

    const pose = getWeaponPose(weaponId);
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
    this.ensureWeapon(weaponId, this.currentKnifeSkin);
    const fireCat = getWeaponCategory(weaponId);

    if (weaponId === 'knife') {
      this.slashTimer = 0.3;
      return;
    }

    if (fireCat === 'grenade') {
      this.throwTimer = 0.34;
      return;
    }

    const isSuppressed = weaponId === 'm4a1' || weaponId === 'usp' || weaponId === 'mp5sd';
    const isHeavy = fireCat === 'sniper' || weaponId === 'deagle';

    if (weaponId === 'awp') {
      this.recoilZ = Math.min(0.14, this.recoilZ + 0.12);
      this.recoilPitch = Math.min(0.32, this.recoilPitch + 0.25);
      this.recoilRoll = (Math.random() - 0.5) * 0.14;
      this.boltCycleTimer = 0.72;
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
    } else if (fireCat === 'sniper') {
      this.recoilZ = Math.min(0.13, this.recoilZ + 0.1);
      this.recoilPitch = Math.min(0.3, this.recoilPitch + 0.22);
      this.recoilRoll = (Math.random() - 0.5) * 0.12;
      if (!WEAPONS[weaponId]?.automatic) this.boltCycleTimer = 0.72;
    } else if (fireCat === 'shotgun' || fireCat === 'lmg') {
      this.recoilZ = Math.min(0.1, this.recoilZ + 0.06);
      this.recoilPitch = Math.min(0.24, this.recoilPitch + 0.14);
      this.recoilRoll = (Math.random() - 0.5) * 0.08;
    } else if (fireCat === 'pistol') {
      this.recoilZ = Math.min(0.085, this.recoilZ + 0.05);
      this.recoilPitch = Math.min(0.22, this.recoilPitch + 0.12);
      this.recoilRoll = (Math.random() - 0.5) * 0.05;
    } else {
      // SMG / other automatic
      this.recoilZ = Math.min(0.065, this.recoilZ + 0.04);
      this.recoilPitch = Math.min(0.16, this.recoilPitch + 0.085);
      this.recoilRoll = (Math.random() - 0.5) * 0.045;
    }

    // Muzzle flash
    this.muzzleFlashTimer = isHeavy ? 0.065 : isSuppressed ? 0.032 : 0.048;
    const scale = fireCat === 'sniper' ? 1.55 : fireCat === 'pistol' ? 1.1 : fireCat === 'shotgun' || fireCat === 'lmg' ? 1.2 : isSuppressed ? 0.42 : 0.95;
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
    knifeSkin?: string,
  ): void {
    const safeDt = clamp(dt, 0, 0.1);
    this.visible = alive && !scoped;
    this.rigRoot.visible = this.visible;

    this.currentKnifeSkin = knifeSkin ?? 'default';
    this.ensureTeam(team);
    this.ensureWeapon(weaponId, knifeSkin);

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

    // AWP subtle bolt-cycle tilt after firing
    if (weaponId === 'awp' && this.boltCycleTimer > 0 && this.boltCycleTimer < 0.48) {
      const p = 1 - this.boltCycleTimer / 0.48;
      const wave = Math.sin(p * Math.PI);
      rz += wave * 0.24;
      oy -= wave * 0.03;
      rx += wave * 0.06;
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
