import * as THREE from 'three';
import type { BombSiteZone, MapDef } from '../../shared/maps';
import { applyWorldBoxUVs, getProceduralMaterial } from './textures';

export interface BuildMapOptions {
  /** Directional sun shadow map resolution (2048 desktop, 1024 mobile). */
  shadowMapSize?: number;
}

export interface BuiltMap {
  mapId: MapDef['id'];
  group: THREE.Group;
  fog: THREE.Fog;
  backgroundColor: THREE.Color;
  dispose: () => void;
}

function createBombSiteDecal(site: BombSiteZone): {
  mesh: THREE.Mesh;
  geometry: THREE.PlaneGeometry;
  material: THREE.MeshBasicMaterial;
  texture: THREE.CanvasTexture;
} {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    const isA = site.id === 'A';
    const primary = isA ? '#ef4444' : '#f59e0b';
    const glowFill = isA ? 'rgba(239, 68, 68, 0.12)' : 'rgba(245, 158, 11, 0.12)';
    const borderInk = isA ? 'rgba(239, 68, 68, 0.86)' : 'rgba(245, 158, 11, 0.86)';
    const stripeDark = 'rgba(24, 24, 28, 0.72)';

    // Subtle tinted floor wash
    ctx.fillStyle = glowFill;
    ctx.fillRect(10, 10, size - 20, size - 20);

    // Outer hazard striped tactical frame
    const band = 22;
    ctx.save();
    ctx.beginPath();
    ctx.rect(8, 8, size - 16, size - 16);
    ctx.rect(8 + band, 8 + band, size - 16 - band * 2, size - 16 - band * 2);
    ctx.clip('evenodd');

    ctx.fillStyle = borderInk;
    ctx.fillRect(0, 0, size, size);

    ctx.fillStyle = stripeDark;
    for (let x = -size; x < size * 2; x += 48) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + 22, 0);
      ctx.lineTo(x - size + 22, size);
      ctx.lineTo(x - size, size);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // Inner crisp tactical border
    ctx.strokeStyle = primary;
    ctx.lineWidth = 4;
    ctx.strokeRect(38, 38, size - 76, size - 76);

    // Corner brackets + compact corner site badges (stay legible even when crates cover center)
    const corners: Array<[number, number]> = [
      [82, 82],
      [size - 82, 82],
      [82, size - 82],
      [size - 82, size - 82],
    ];
    ctx.fillStyle = 'rgba(20, 22, 26, 0.58)';
    for (const [cx, cy] of corners) {
      ctx.beginPath();
      ctx.arc(cx, cy, 28, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = primary;
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.fillStyle = primary;
      ctx.font = 'bold 34px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(site.id, cx, cy + 2);
      ctx.fillStyle = 'rgba(20, 22, 26, 0.58)';
    }

    // Large central stencil letter + BOMB SITE label
    ctx.save();
    ctx.fillStyle = isA ? 'rgba(239, 68, 68, 0.72)' : 'rgba(245, 158, 11, 0.72)';
    ctx.strokeStyle = 'rgba(18, 20, 24, 0.75)';
    ctx.lineWidth = 10;
    ctx.font = '900 220px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.strokeText(site.id, size * 0.5, size * 0.47);
    ctx.fillText(site.id, size * 0.5, size * 0.47);

    ctx.font = 'bold 34px sans-serif';
    ctx.lineWidth = 5;
    ctx.strokeText(`BOMB SITE ${site.id}`, size * 0.5, size * 0.76);
    ctx.fillStyle = 'rgba(255, 250, 240, 0.88)';
    ctx.fillText(`BOMB SITE ${site.id}`, size * 0.5, size * 0.76);
    ctx.restore();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;

  const width = Math.max(2.0, site.max.x - site.min.x);
  const depth = Math.max(2.0, site.max.z - site.min.z);
  const geometry = new THREE.PlaneGeometry(width, depth);
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = `bombsite_decal_${site.id}`;
  mesh.rotation.x = -Math.PI / 2;
  const floorY = Math.max(site.min.y, site.center.y);
  mesh.position.set(
    (site.min.x + site.max.x) * 0.5,
    floorY + 0.025,
    (site.min.z + site.max.z) * 0.5,
  );
  mesh.renderOrder = 2;

  return { mesh, geometry, material, texture };
}

function createSkyDome(map: MapDef, sunDirection: THREE.Vector3): {
  mesh: THREE.Mesh;
  geometry: THREE.SphereGeometry;
  material: THREE.ShaderMaterial;
} {
  const skyTop = new THREE.Color(map.skyColor).multiplyScalar(0.76);
  const skyMid = new THREE.Color(map.skyColor);
  const horizon = new THREE.Color(map.fogColor).lerp(skyMid, 0.22);
  const groundHaze = new THREE.Color(map.fogColor).multiplyScalar(0.75);
  const sunCol = new THREE.Color(map.sunColor).lerp(new THREE.Color('#ffffff'), 0.35);

  const geometry = new THREE.SphereGeometry(220, 28, 18);
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTopColor: { value: skyTop },
      uMidColor: { value: skyMid },
      uHorizonColor: { value: horizon },
      uGroundColor: { value: groundHaze },
      uSunColor: { value: sunCol },
      uSunDir: { value: sunDirection.clone().normalize() },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uTopColor;
      uniform vec3 uMidColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uGroundColor;
      uniform vec3 uSunColor;
      uniform vec3 uSunDir;
      varying vec3 vWorldDir;

      void main() {
        vec3 dir = normalize(vWorldDir);
        float h = dir.y;
        vec3 col;
        if (h >= 0.0) {
          float midBlend = smoothstep(0.0, 0.32, h);
          float topBlend = smoothstep(0.22, 0.88, h);
          col = mix(uHorizonColor, uMidColor, midBlend);
          col = mix(col, uTopColor, topBlend);
        } else {
          col = mix(uHorizonColor, uGroundColor, smoothstep(0.0, -0.35, h));
        }

        // Subtle atmospheric sun halo & crisp solar disc
        float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
        float halo = pow(sunDot, 14.0) * 0.28;
        float core = smoothstep(0.9965, 0.9992, sunDot) * 0.95;
        col += uSunColor * (halo + core);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'sky_dome';
  mesh.frustumCulled = false;
  return { mesh, geometry, material };
}

export function buildMap(
  map: MapDef,
  maxAnisotropy = 4,
  options?: BuildMapOptions,
): BuiltMap {
  const shadowMapSize = options?.shadowMapSize ?? 2048;
  const group = new THREE.Group();
  group.name = `map_${map.id}`;

  const geometriesToDispose: THREE.BufferGeometry[] = [];
  const materialsToDispose: THREE.Material[] = [];
  const texturesToDispose: THREE.Texture[] = [];

  // Map box geometry
  for (let i = 0; i < map.boxes.length; i++) {
    const b = map.boxes[i];
    const width = Math.max(0.01, b.max.x - b.min.x);
    const height = Math.max(0.01, b.max.y - b.min.y);
    const depth = Math.max(0.01, b.max.z - b.min.z);

    const geom = new THREE.BoxGeometry(width, height, depth);
    applyWorldBoxUVs(geom, width, height, depth, b.material);
    geometriesToDispose.push(geom);

    const mat = getProceduralMaterial(b.material, maxAnisotropy);
    const mesh = new THREE.Mesh(geom, mat);
    mesh.name = b.id;
    mesh.position.set(
      (b.min.x + b.max.x) * 0.5,
      (b.min.y + b.max.y) * 0.5,
      (b.min.z + b.max.z) * 0.5,
    );

    const isGround = b.id === 'ground' || b.max.y <= 0.02;
    mesh.castShadow = !isGround;
    mesh.receiveShadow = true;

    group.add(mesh);
  }

  // 3D Bomb Site ground tactical markings (A / B painted floor boxes)
  if (map.bombSites && map.bombSites.length > 0) {
    for (let i = 0; i < map.bombSites.length; i++) {
      const decal = createBombSiteDecal(map.bombSites[i]);
      geometriesToDispose.push(decal.geometry);
      materialsToDispose.push(decal.material);
      texturesToDispose.push(decal.texture);
      group.add(decal.mesh);
    }
  }

  // Lighting setup aligned with MapDef bounds & palette
  const centerX = (map.bounds.minX + map.bounds.maxX) * 0.5;
  const centerZ = (map.bounds.minZ + map.bounds.maxZ) * 0.5;
  const halfSpanX = (map.bounds.maxX - map.bounds.minX) * 0.5;
  const halfSpanZ = (map.bounds.maxZ - map.bounds.minZ) * 0.5;
  const shadowExtent = Math.max(halfSpanX, halfSpanZ) + 8;

  const sunDir = new THREE.Vector3(map.sunDir.x, map.sunDir.y, map.sunDir.z);
  if (sunDir.lengthSq() < 1e-6) {
    sunDir.set(0.4, 0.85, 0.35);
  }
  sunDir.normalize();

  // Primary directional sunlight casting crisp PCF soft shadows
  const isWarehouse = map.id === 'mini_warehouse';
  const isInferno = map.id === 'mini_inferno';
  const isAwpArena = map.id === 'mini_awp_arena';

  const sunIntensity = isInferno ? 1.92 : isAwpArena ? 1.88 : 1.85;
  const sunLight = new THREE.DirectionalLight(map.sunColor, sunIntensity);
  sunLight.position.set(
    centerX + sunDir.x * 65,
    sunDir.y * 65,
    centerZ + sunDir.z * 65,
  );
  sunLight.target.position.set(centerX, 0, centerZ);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(shadowMapSize, shadowMapSize);
  sunLight.shadow.camera.near = 10;
  sunLight.shadow.camera.far = 150;
  sunLight.shadow.camera.left = -shadowExtent;
  sunLight.shadow.camera.right = shadowExtent;
  sunLight.shadow.camera.top = shadowExtent;
  sunLight.shadow.camera.bottom = -shadowExtent;
  sunLight.shadow.bias = -0.0005;
  sunLight.shadow.normalBias = 0.035;
  group.add(sunLight);
  group.add(sunLight.target);

  // Sky / bounced-ground hemisphere fill light tuned per map theme
  const skyFill = isWarehouse ? '#e4eef8' : map.ambientColor;
  const groundBounce = isWarehouse
    ? '#6d7b8c'
    : isInferno
      ? '#cfa67e'
      : isAwpArena
        ? '#ccb48e'
        : '#cbb082';
  const hemiIntensity = isWarehouse ? 1.38 : isInferno ? 1.24 : isAwpArena ? 1.26 : 1.18;
  const hemiLight = new THREE.HemisphereLight(skyFill, groundBounce, hemiIntensity);
  hemiLight.position.set(centerX, map.bounds.maxY + 12, centerZ);
  group.add(hemiLight);

  // Counter-fill directional light (no shadow) so backlit walls, arches & crates stay crisp
  const rimColor = isWarehouse ? '#bdd6f0' : isInferno ? '#d2e5f8' : '#c6e0f8';
  const fillIntensity = isWarehouse ? 0.72 : isInferno ? 0.6 : isAwpArena ? 0.62 : 0.56;
  const fillLight = new THREE.DirectionalLight(rimColor, fillIntensity);
  fillLight.position.set(
    centerX - sunDir.x * 45,
    24,
    centerZ - sunDir.z * 45,
  );
  fillLight.target.position.set(centerX, 0, centerZ);
  group.add(fillLight);
  group.add(fillLight.target);

  if (isWarehouse) {
    // Orthogonal industrial skylight fill so all 4 warehouse wall orientations remain sculpted
    const crossFill = new THREE.DirectionalLight('#e6eef7', 0.45);
    crossFill.position.set(centerX - sunDir.z * 38, 22, centerZ + sunDir.x * 38);
    crossFill.target.position.set(centerX, 0, centerZ);
    group.add(crossFill);
    group.add(crossFill.target);
  }

  // Gradient atmospheric sky dome
  const sky = createSkyDome(map, sunDir);
  geometriesToDispose.push(sky.geometry);
  materialsToDispose.push(sky.material);
  group.add(sky.mesh);

  const fog = new THREE.Fog(map.fogColor, map.fogNear, map.fogFar);
  const backgroundColor = new THREE.Color(map.fogColor);

  const dispose = (): void => {
    if (sunLight.shadow.map) {
      sunLight.shadow.map.dispose();
    }
    for (let i = 0; i < geometriesToDispose.length; i++) {
      geometriesToDispose[i].dispose();
    }
    for (let i = 0; i < materialsToDispose.length; i++) {
      materialsToDispose[i].dispose();
    }
    for (let i = 0; i < texturesToDispose.length; i++) {
      texturesToDispose[i].dispose();
    }
    group.clear();
  };

  return {
    mapId: map.id,
    group,
    fog,
    backgroundColor,
    dispose,
  };
}
