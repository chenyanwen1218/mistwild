import * as THREE from 'three';
import { AtmosphereState, PlacedStructure } from '../types/game';

export interface CampfireInstanceVisual {
  id: string;
  group: THREE.Group;
  flameGroup: THREE.Group;
  flameUniforms: {
    uTime: { value: number };
    uIntensity: { value: number };
    uWindDir: { value: THREE.Vector2 };
    uWindSpeed: { value: number };
  };
  emberMat: THREE.MeshStandardMaterial;
  sparks: THREE.Points;
  sparkPositions: Float32Array;
  smokeGroup: THREE.Group;
  smokePuffs: Array<{ mesh: THREE.Mesh; age: number; maxAge: number; driftX: number; driftZ: number; scaleBase: number }>;
  light: THREE.PointLight;
  fuelFactor: number;
  litFactor: number;
}

/**
 * Creates a realistic volumetric GLSL campfire flame tongue shader (3 crossed billowing flame tongues).
 */
function createVolumetricFlameMaterial(
  flameUniforms: CampfireInstanceVisual['flameUniforms'],
  seedOffset: number,
  isCore: boolean
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: flameUniforms.uTime,
      uIntensity: flameUniforms.uIntensity,
      uWindDir: flameUniforms.uWindDir,
      uWindSpeed: flameUniforms.uWindSpeed,
      uSeed: { value: seedOffset },
      uCore: { value: isCore ? 1.0 : 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      uniform float uTime;
      uniform float uSeed;
      uniform float uIntensity;
      uniform vec2 uWindDir;
      uniform float uWindSpeed;

      void main() {
        vUv = uv;
        vec3 pos = position;
        float h = clamp(uv.y, 0.0, 1.0);
        // Volumetric turbulent rising flame waves + wind lean!
        float w1 = sin(uTime * 8.5 + uSeed * 4.3 + pos.y * 7.0) * 0.14 * h;
        float w2 = cos(uTime * 13.2 + uSeed * 2.1 + pos.x * 6.0) * 0.10 * h;
        float taper = mix(1.18, 0.35, h);
        pos.xz *= taper * (0.85 + 0.25 * uIntensity);
        pos.x += w1 + uWindDir.x * uWindSpeed * h * 0.22;
        pos.z += w2 + uWindDir.y * uWindSpeed * h * 0.22;
        pos.y *= (0.82 + 0.28 * uIntensity) * (0.9 + 0.16 * sin(uTime * 11.0 + uSeed * 3.0));
        gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform float uTime;
      uniform float uSeed;
      uniform float uIntensity;
      uniform float uCore;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
      }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }

      void main() {
        if (uIntensity <= 0.01) discard;
        vec2 uv = vUv;
        // Scrolling upward FBM flame turbulence
        float n = noise(vec2(uv.x * 4.5 + uSeed * 5.0, uv.y * 3.2 - uTime * 4.2)) * 0.6
                + noise(vec2(uv.x * 9.0 - uSeed * 3.0, uv.y * 6.5 - uTime * 7.4)) * 0.4;

        float h = uv.y;
        float centerFade = 1.0 - abs(uv.x - 0.5) * 2.0;
        float shape = centerFade * (1.0 - h * 0.85) + (n - 0.45) * (0.55 + h * 0.35);
        float alpha = smoothstep(0.12, 0.55, shape) * (1.0 - smoothstep(0.18, 1.0, h)) * smoothstep(0.0, 0.1, h);
        alpha *= clamp(uIntensity * 1.25, 0.0, 1.0);

        // Physically blackbody-inspired fire ramp (deep orange-red rim -> blazing amber -> bright cream-gold core)
        vec3 outerCol = mix(vec3(3.6, 0.95, 0.12), vec3(1.9, 0.28, 0.03), h);
        vec3 midCol   = mix(vec3(4.4, 2.15, 0.42), vec3(3.5, 0.95, 0.12), h);
        vec3 coreCol  = mix(vec3(5.2, 4.1, 2.2), vec3(4.2, 2.1, 0.5), h * 1.1);

        vec3 col = mix(outerCol, midCol, smoothstep(0.25, 0.75, shape));
        col = mix(col, coreCol, uCore * smoothstep(0.45, 0.92, shape));

        gl_FragColor = vec4(col, alpha * mix(0.76, 0.92, uCore));
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

/**
 * Generates a soft billowing radial smoke sprite texture if none supplied.
 */
export function createSoftSmokeTexture(): THREE.CanvasTexture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 6, 64, 64, 58);
  g.addColorStop(0, 'rgba(255,255,255,0.68)');
  g.addColorStop(0.45, 'rgba(235,235,235,0.34)');
  g.addColorStop(0.8, 'rgba(210,210,210,0.08)');
  g.addColorStop(1, 'rgba(200,200,200,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createCampfireVisual(
  structure: PlacedStructure,
  smokeTex: THREE.Texture,
  sparkTex: THREE.Texture | null,
  stoneMap: THREE.Texture | null,
  barkMap: THREE.Texture | null,
  firePitModel?: THREE.Group | null
): CampfireInstanceVisual {
  const group = new THREE.Group();
  group.name = `Campfire_${structure.id}`;
  group.position.set(structure.x, structure.y, structure.z);
  group.rotation.y = structure.rotationY;

  const stoneMat = new THREE.MeshStandardMaterial({
    color: 0x7b7e7d,
    map: stoneMap,
    roughness: 0.92,
  });
  const charredLogMat = new THREE.MeshStandardMaterial({
    color: 0x241a14,
    map: barkMap,
    roughness: 0.96,
  });

  // 1. Stone hearth ring (uses photoscanned Poly Haven stone_fire_pit GLTF when available, else sculpted stones)
  const hearthLift = firePitModel ? 0.09 : 0.0;
  if (firePitModel) {
    const pitClone = firePitModel.clone(true);
    pitClone.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });
    group.add(pitClone);
  } else {
    const stoneGeo = new THREE.DodecahedronGeometry(0.14, 0);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const r = 0.54 + Math.sin(i * 3.1) * 0.04;
      const st = new THREE.Mesh(stoneGeo, stoneMat);
      st.position.set(Math.cos(a) * r, 0.07 + (i % 2) * 0.02, Math.sin(a) * r);
      st.scale.set(1.15 + (i % 3) * 0.12, 0.72 + (i % 2) * 0.15, 0.95);
      st.rotation.set(i * 0.4, i * 1.1, i * 0.2);
      st.castShadow = true;
      st.receiveShadow = true;
      group.add(st);
    }
  }

  // 2. Charred criss-crossed campfire logs (teepee / star lay)
  const logGeo = new THREE.CylinderGeometry(0.052, 0.068, 0.78, 7);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.3;
    const log = new THREE.Mesh(logGeo, charredLogMat);
    log.position.set(Math.cos(a) * 0.14, 0.13 + hearthLift, Math.sin(a) * 0.14);
    log.rotation.set(0, -a, Math.PI * 0.36);
    log.castShadow = true;
    log.receiveShadow = true;
    group.add(log);
  }

  // 3. Glowing ember bed (dynamic emissive coals pulsing orange-red when lit!)
  const emberMat = new THREE.MeshStandardMaterial({
    color: 0x1c120d,
    emissive: new THREE.Color(0xff4808),
    emissiveIntensity: 3.4,
    roughness: 0.95,
  });
  const emberBed = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.42, 0.11, 12), emberMat);
  emberBed.position.y = 0.07 + hearthLift;
  group.add(emberBed);

  // 4. Volumetric GLSL multi-layered flame group (crossed flickering tongues)
  const flameGroup = new THREE.Group();
  flameGroup.position.y = 0.16 + hearthLift;
  const flameUniforms = {
    uTime: { value: 0 },
    uIntensity: { value: structure.lit ? 1.0 : 0.0 },
    uWindDir: { value: new THREE.Vector2(0.8, 0.6) },
    uWindSpeed: { value: 0.25 },
  };

  // Custom flame plane with base at y=0, top at y=0.82 (clean UV 0..1!)
  const makeFlameGeo = (radiusBottom: number, radiusMid: number, height: number): THREE.BufferGeometry => {
    const segsY = 6;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    for (let iy = 0; iy <= segsY; iy++) {
      const v = iy / segsY;
      const y = v * height;
      const r = v < 0.45 ? THREE.MathUtils.lerp(radiusBottom, radiusMid, v / 0.45) : THREE.MathUtils.lerp(radiusMid, 0.03, (v - 0.45) / 0.55);
      positions.push(-r, y, 0, r, y, 0);
      uvs.push(0, v, 1, v);
    }
    for (let iy = 0; iy < segsY; iy++) {
      const b = iy * 2;
      indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setIndex(indices);
    return g;
  };

  const outerFlameGeo = makeFlameGeo(0.36, 0.28, 1.05);
  const coreFlameGeo = makeFlameGeo(0.22, 0.17, 0.76);

  for (let i = 0; i < 3; i++) {
    const outer = new THREE.Mesh(outerFlameGeo, createVolumetricFlameMaterial(flameUniforms, i * 1.9, false));
    outer.rotation.y = (i * Math.PI) / 3;
    flameGroup.add(outer);
  }
  for (let i = 0; i < 2; i++) {
    const core = new THREE.Mesh(coreFlameGeo, createVolumetricFlameMaterial(flameUniforms, 5.2 + i * 2.3, true));
    core.rotation.y = i * (Math.PI * 0.5) + 0.4;
    flameGroup.add(core);
  }
  group.add(flameGroup);

  // 5. Rising glowing ember sparks
  const sparkCount = 34;
  const sparkPositions = new Float32Array(sparkCount * 3);
  for (let i = 0; i < sparkCount; i++) {
    const ang = Math.random() * Math.PI * 2;
    const r = Math.random() * 0.24;
    sparkPositions[i * 3] = Math.cos(ang) * r;
    sparkPositions[i * 3 + 1] = 0.2 + Math.random() * 2.2;
    sparkPositions[i * 3 + 2] = Math.sin(ang) * r;
  }
  const sparkGeo = new THREE.BufferGeometry();
  sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPositions, 3));
  const sparks = new THREE.Points(
    sparkGeo,
    new THREE.PointsMaterial({
      color: new THREE.Color(4.0, 1.9, 0.38),
      map: sparkTex,
      size: 0.075,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  group.add(sparks);

  // 6. Wind-bent rising smoke column (soft billowing puffs)
  const smokeGroup = new THREE.Group();
  smokeGroup.position.y = 0.52;
  const smokePuffs: CampfireInstanceVisual['smokePuffs'] = [];
  const smokePlane = new THREE.PlaneGeometry(1, 1);
  const puffCount = 10;
  for (let i = 0; i < puffCount; i++) {
    const mat = new THREE.MeshBasicMaterial({
      map: smokeTex,
      color: 0x8a8886,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(smokePlane, mat);
    const maxAge = 3.2 + (i % 3) * 0.6;
    const age = (i / puffCount) * maxAge;
    smokeGroup.add(mesh);
    smokePuffs.push({
      mesh,
      age,
      maxAge,
      driftX: (Math.random() - 0.5) * 0.25,
      driftZ: (Math.random() - 0.5) * 0.25,
      scaleBase: 0.55 + Math.random() * 0.35,
    });
  }
  group.add(smokeGroup);

  // 7. Dynamic flickering shadow-casting warm PointLight (physically-calibrated candela!)
  const light = new THREE.PointLight(0xff7e2e, 22.0, 26, 1.65);
  light.position.set(0, 0.78 + hearthLift, 0);
  light.castShadow = true;
  light.shadow.mapSize.set(512, 512);
  light.shadow.bias = -0.002;
  light.shadow.normalBias = 0.04;
  light.shadow.camera.near = 0.25;
  light.shadow.camera.far = 24;
  group.add(light);

  flameGroup.visible = structure.lit && structure.fuel > 0;
  sparks.visible = structure.lit && structure.fuel > 0;
  light.visible = structure.lit && structure.fuel > 0;

  return {
    id: structure.id,
    group,
    flameGroup,
    flameUniforms,
    emberMat,
    sparks,
    sparkPositions,
    smokeGroup,
    smokePuffs,
    light,
    fuelFactor: Math.max(0, Math.min(1, structure.fuel)),
    litFactor: structure.lit && structure.fuel > 0 ? 1.0 : 0.0,
  };
}

export function updateCampfireVisual(
  cf: CampfireInstanceVisual,
  structure: PlacedStructure,
  dt: number,
  elapsed: number,
  atmo: AtmosphereState,
  cameraPos: THREE.Vector3
): void {
  // Keep position synced if structure moves/updates
  cf.group.position.set(structure.x, structure.y, structure.z);

  const targetLit = structure.lit && structure.fuel > 0 ? 1.0 : 0.0;
  const targetFuel = Math.max(0, Math.min(1, structure.fuel));
  cf.litFactor += (targetLit - cf.litFactor) * Math.min(1, dt * 4.0);
  cf.fuelFactor += (targetFuel - cf.fuelFactor) * Math.min(1, dt * 3.0);

  const intensity = cf.litFactor * (0.38 + cf.fuelFactor * 0.68);
  cf.flameUniforms.uTime.value = elapsed;
  cf.flameUniforms.uIntensity.value = intensity;
  cf.flameUniforms.uWindDir.value.set(atmo.windDirX, atmo.windDirZ);
  cf.flameUniforms.uWindSpeed.value = atmo.windSpeed;

  const isBurning = cf.litFactor > 0.02 && cf.fuelFactor > 0.005;
  cf.flameGroup.visible = isBurning;
  cf.sparks.visible = isBurning;

  // Glowing pulsing coal bed
  const emberPulse = 0.78 + 0.22 * Math.sin(elapsed * 6.5 + structure.x) * Math.cos(elapsed * 3.7);
  cf.emberMat.emissiveIntensity = isBurning ? (2.2 + intensity * 2.8) * emberPulse : 0.12;

  // Flickering warm shadow-casting PointLight (subtle higher visibility at night!)
  const distToCam = Math.hypot(structure.x - cameraPos.x, structure.z - cameraPos.z);
  cf.light.castShadow = isBurning && distToCam < 32;
  cf.light.visible = isBurning;
  if (isBurning) {
    const flick =
      0.86 +
      0.14 * Math.sin(elapsed * 19.3 + structure.z) +
      0.09 * Math.cos(elapsed * 31.7 + structure.x) +
      0.06 * Math.sin(elapsed * 11.4);
    const nightMult = atmo.isNight ? 1.52 : 1.05;
    const rainDamp = 1.0 - atmo.rainIntensity * 0.16;
    cf.light.intensity = (14.0 + intensity * 13.0) * flick * nightMult * rainDamp;
    cf.light.position.set(
      Math.sin(elapsed * 13.1) * 0.04,
      0.68 + Math.sin(elapsed * 17.9) * 0.05,
      Math.cos(elapsed * 15.3) * 0.04
    );
  }

  // Rising glowing ember sparks bent by wind
  if (isBurning) {
    const posAttr = cf.sparks.geometry.attributes.position as THREE.BufferAttribute;
    const windX = atmo.windDirX * (0.22 + atmo.windSpeed * 0.75);
    const windZ = atmo.windDirZ * (0.22 + atmo.windSpeed * 0.75);
    const rainDouse = 1.0 - atmo.rainIntensity * 0.55;
    for (let i = 0; i < posAttr.count; i++) {
      let sx = posAttr.getX(i);
      let sy = posAttr.getY(i);
      let sz = posAttr.getZ(i);
      sy += dt * (0.85 + (i % 4) * 0.22) * intensity * rainDouse;
      sx += (windX + Math.sin(elapsed * 4.5 + i * 2.1) * 0.16) * dt;
      sz += (windZ + Math.cos(elapsed * 3.9 + i * 1.7) * 0.16) * dt;
      if (sy > 2.4 + (i % 3) * 0.4) {
        const a = (i * 2.39996 + elapsed) % (Math.PI * 2);
        const r = 0.08 + (i % 5) * 0.04;
        sx = Math.cos(a) * r;
        sy = 0.32 + Math.random() * 0.25;
        sz = Math.sin(a) * r;
      }
      posAttr.setXYZ(i, sx, sy, sz);
    }
    posAttr.needsUpdate = true;
  }

  // Wind-bent rising smoke column (billows richly when burning, faint wisps when recently extinguished)
  const smokeOpacityMult = isBurning ? 1.0 : 0.25;
  const windX = atmo.windDirX * (0.45 + atmo.windSpeed * 1.45);
  const windZ = atmo.windDirZ * (0.45 + atmo.windSpeed * 1.45);

  for (const puff of cf.smokePuffs) {
    puff.age += dt * (isBurning ? 1.0 : 0.55);
    if (puff.age >= puff.maxAge) {
      puff.age -= puff.maxAge;
      puff.driftX = (Math.random() - 0.5) * 0.22;
      puff.driftZ = (Math.random() - 0.5) * 0.22;
    }
    const t = puff.age / puff.maxAge;
    const riseY = t * (isBurning ? 4.4 : 2.2);
    const horiz = t * t;
    puff.mesh.position.set(
      puff.driftX + windX * horiz * 2.1 + Math.sin(elapsed * 1.8 + puff.age * 2.4) * 0.14 * t,
      riseY,
      puff.driftZ + windZ * horiz * 2.1 + Math.cos(elapsed * 1.5 + puff.age * 2.1) * 0.14 * t
    );
    const sc = puff.scaleBase * (0.45 + t * 2.85) * (0.75 + intensity * 0.45);
    puff.mesh.scale.set(sc, sc, 1);
    puff.mesh.lookAt(cameraPos.x - structure.x, cameraPos.y - structure.y, cameraPos.z - structure.z);
    puff.mesh.rotation.z += elapsed * 0.25;

    const fadeIn = Math.min(1, t * 4.0);
    const fadeOut = Math.max(0, 1.0 - t);
    const mat = puff.mesh.material as THREE.MeshBasicMaterial;
    mat.opacity = fadeIn * fadeOut * (isBurning ? 0.24 + intensity * 0.14 : 0.08) * smokeOpacityMult;
    if (atmo.isNight) {
      mat.color.setHex(0x4e5868);
    } else if (atmo.rainIntensity > 0.4) {
      mat.color.setHex(0x666b70);
    } else {
      mat.color.setHex(0xa9a39b);
    }
  }
}

export function disposeCampfireVisual(cf: CampfireInstanceVisual): void {
  cf.group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry.dispose();
      if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
      else obj.material.dispose();
    } else if (obj instanceof THREE.Points) {
      obj.geometry.dispose();
      (obj.material as THREE.Material).dispose();
    }
  });
}
