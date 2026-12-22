import * as THREE from 'three';
import type { MapDef } from '../../shared/maps';
import { applyWorldBoxUVs, getProceduralMaterial } from './textures';

export interface BuiltMap {
  mapId: MapDef['id'];
  group: THREE.Group;
  fog: THREE.Fog;
  backgroundColor: THREE.Color;
  dispose: () => void;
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

export function buildMap(map: MapDef, maxAnisotropy = 4): BuiltMap {
  const group = new THREE.Group();
  group.name = `map_${map.id}`;

  const geometriesToDispose: THREE.BufferGeometry[] = [];
  const materialsToDispose: THREE.Material[] = [];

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

  // Visual-only bombsite painted pads (drawn from map.bombSites; not part of collision boxes)
  if (map.bombSites) {
    for (const site of map.bombSites) {
      const width = site.maxX - site.minX;
      const depth = site.maxZ - site.minZ;
      const matName = site.name === 'A' ? 'site_mark_a' : 'site_mark_b';
      const geom = new THREE.BoxGeometry(width, 0.02, depth);
      applyWorldBoxUVs(geom, width, 0.02, depth, matName);
      geometriesToDispose.push(geom);
      const mesh = new THREE.Mesh(geom, getProceduralMaterial(matName, maxAnisotropy));
      mesh.name = `bombsite_pad_${site.name}`;
      mesh.position.set((site.minX + site.maxX) * 0.5, 0.015, (site.minZ + site.maxZ) * 0.5);
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      group.add(mesh);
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
  const sunLight = new THREE.DirectionalLight(map.sunColor, 1.85);
  sunLight.position.set(
    centerX + sunDir.x * 65,
    sunDir.y * 65,
    centerZ + sunDir.z * 65,
  );
  sunLight.target.position.set(centerX, 0, centerZ);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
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

  // Sky / bounced-ground hemisphere fill light (lifted so shadows & overhangs stay readable)
  const isWarehouse = map.id === 'mini_warehouse';
  const skyFill = isWarehouse ? '#e4eef8' : map.ambientColor;
  const groundBounce = isWarehouse ? '#6d7b8c' : '#cbb082';
  const hemiLight = new THREE.HemisphereLight(skyFill, groundBounce, isWarehouse ? 1.38 : 1.18);
  hemiLight.position.set(centerX, map.bounds.maxY + 12, centerZ);
  group.add(hemiLight);

  // Counter-fill directional light (no shadow) so backlit walls, lintels & crates stay crisp
  const rimColor = isWarehouse ? '#bdd6f0' : '#c6e0f8';
  const fillLight = new THREE.DirectionalLight(rimColor, isWarehouse ? 0.72 : 0.56);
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

  // Indoor warm point lights (B tunnels / catwalk / lower tunnels) — dimmer than daylight
  if (map.indoorLights && map.indoorLights.length > 0) {
    for (const def of map.indoorLights) {
      const light = new THREE.PointLight(def.color, def.intensity, def.distance, 2);
      light.position.set(def.x, def.y, def.z);
      group.add(light);
    }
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
