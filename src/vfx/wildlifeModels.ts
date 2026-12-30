import * as THREE from 'three';
import {
  AtmosphereState,
  Vec3,
  WildlifeEntity,
  WORLD_CONFIG,
} from '../types/game';
import type { ITerrainSystem } from '../world/TerrainSystem';

export interface DeerRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  neckGroup: THREE.Group;
  headGroup: THREE.Group;
  earL: THREE.Mesh;
  earR: THREE.Mesh;
  tail: THREE.Mesh;
  legs: Array<{ upper: THREE.Group; lower: THREE.Group; phaseOffset: number; side: number; isFront: boolean }>;
  fleeTargetAngle: number;
  wanderTimer: number;
  alertTimer: number;
  turnRate: number;
  isBuck: boolean;
}

export interface BirdRig {
  root: THREE.Group;
  wingL: THREE.Group;
  wingR: THREE.Group;
  orbitCenterX: number;
  orbitCenterZ: number;
  orbitRadius: number;
  orbitAltitude: number;
  orbitSpeed: number;
  orbitPhase: number;
  startleTimer: number;
  flapSpeed: number;
}

export interface FishRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  tailGroup: THREE.Group;
  orbitRadiusX: number;
  orbitRadiusZ: number;
  centerX: number;
  centerZ: number;
  depthOffset: number;
  swimSpeed: number;
  swimPhase: number;
  nextRippleTimer: number;
}

export interface WildlifeRuntime {
  entity: WildlifeEntity;
  deer?: DeerRig;
  bird?: BirdRig;
  fish?: FishRig;
}

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Builds a sculpted articulated 3D Alpine Deer (buck or doe) with 4 articulated jointed legs,
 * grazing neck/head articulation, alert ears, white-tailed rump, and branching alpine antlers!
 */
export function createAlpineDeer(
  entity: WildlifeEntity,
  rng: () => number,
  palette: { coat: THREE.MeshStandardMaterial; belly: THREE.MeshStandardMaterial; antler: THREE.MeshStandardMaterial; dark: THREE.MeshStandardMaterial }
): { group: THREE.Group; rig: DeerRig } {
  const root = new THREE.Group();
  root.name = `Deer_${entity.id}`;

  const isBuck = rng() > 0.45;
  const scale = isBuck ? 1.04 + rng() * 0.08 : 0.88 + rng() * 0.08;
  root.scale.setScalar(scale);

  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  // Sculpted anatomical torso (chest, barrel, hindquarters)
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 0.62, 8, 12), palette.coat);
  torso.rotation.x = Math.PI / 2;
  torso.position.set(0, 0.88, 0);

  const chest = new THREE.Mesh(new THREE.SphereGeometry(0.25, 10, 8), palette.coat);
  chest.scale.set(0.95, 1.05, 1.08);
  chest.position.set(0, 0.9, 0.34);

  const hind = new THREE.Mesh(new THREE.SphereGeometry(0.25, 10, 8), palette.coat);
  hind.scale.set(0.98, 1.02, 1.04);
  hind.position.set(0, 0.91, -0.34);

  // Pale cream underbelly & iconic white alpine deer rump patch
  const belly = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.52, 6, 10), palette.belly);
  belly.rotation.x = Math.PI / 2;
  belly.scale.set(1.0, 0.85, 1.0);
  belly.position.set(0, 0.76, 0);

  const rumpPatch = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 8), palette.belly);
  rumpPatch.scale.set(1.05, 0.95, 0.5);
  rumpPatch.position.set(0, 0.94, -0.52);

  // Short expressive white-flagged tail
  const tail = new THREE.Mesh(new THREE.ConeGeometry(0.065, 0.22, 6), palette.belly);
  tail.rotation.x = 0.65;
  tail.position.set(0, 1.03, -0.58);

  bodyGroup.add(torso, chest, hind, belly, rumpPatch, tail);

  // Articulated neck & sculpted head
  const neckGroup = new THREE.Group();
  neckGroup.position.set(0, 1.02, 0.44);
  bodyGroup.add(neckGroup);

  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.15, 0.56, 9), palette.coat);
  neck.position.set(0, 0.22, 0.12);
  neck.rotation.x = 0.38;
  neckGroup.add(neck);

  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.46, 0.25);
  neckGroup.add(headGroup);

  const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.135, 10, 8), palette.coat);
  cranium.scale.set(0.95, 0.92, 1.25);
  const muzzle = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.095, 0.26, 8), palette.coat);
  muzzle.rotation.x = Math.PI / 2;
  muzzle.position.set(0, -0.02, 0.19);
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.045, 7, 6), palette.dark);
  nose.position.set(0, -0.02, 0.32);

  // Expressive dark eyes
  const eyeGeo = new THREE.SphereGeometry(0.025, 6, 6);
  const eyeL = new THREE.Mesh(eyeGeo, palette.dark);
  eyeL.position.set(-0.115, 0.03, 0.06);
  const eyeR = new THREE.Mesh(eyeGeo, palette.dark);
  eyeR.position.set(0.115, 0.03, 0.06);

  // Tall alert alpine deer ears
  const earGeo = new THREE.ConeGeometry(0.055, 0.18, 6);
  const earL = new THREE.Mesh(earGeo, palette.coat);
  earL.position.set(-0.12, 0.14, -0.04);
  earL.rotation.set(-0.25, 0, 0.55);
  const earR = new THREE.Mesh(earGeo, palette.coat);
  earR.position.set(0.12, 0.14, -0.04);
  earR.rotation.set(-0.25, 0, -0.55);

  headGroup.add(cranium, muzzle, nose, eyeL, eyeR, earL, earR);

  // Sculpted branching alpine antlers for bucks
  if (isBuck) {
    for (const s of [-1, 1]) {
      const mainBeam = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.028, 0.52, 6), palette.antler);
      mainBeam.position.set(s * 0.13, 0.28, -0.06);
      mainBeam.rotation.set(-0.32, 0, -s * 0.38);
      headGroup.add(mainBeam);

      // 2 branching tines per antler
      const tine1 = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.018, 0.24, 5), palette.antler);
      tine1.position.set(s * 0.21, 0.34, 0.08);
      tine1.rotation.set(0.55, 0, -s * 0.22);
      const tine2 = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.016, 0.22, 5), palette.antler);
      tine2.position.set(s * 0.25, 0.46, -0.06);
      tine2.rotation.set(0.18, 0, -s * 0.35);
      headGroup.add(tine1, tine2);
    }
  }

  // 4 articulated 2-segment jointed legs (upper thigh + lower shin + dark hoof)
  const legConfigs = [
    { x: -0.17, y: 0.82, z: 0.34, phase: 0, side: -1, isFront: true },
    { x: 0.17, y: 0.82, z: 0.34, phase: Math.PI, side: 1, isFront: true },
    { x: -0.17, y: 0.84, z: -0.36, phase: Math.PI * 0.5, side: -1, isFront: false },
    { x: 0.17, y: 0.84, z: -0.36, phase: Math.PI * 1.5, side: 1, isFront: false },
  ];
  const legs: DeerRig['legs'] = [];
  for (const lc of legConfigs) {
    const upper = new THREE.Group();
    upper.position.set(lc.x, lc.y, lc.z);
    bodyGroup.add(upper);

    const thighLen = lc.isFront ? 0.4 : 0.42;
    const upperMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(lc.isFront ? 0.062 : 0.088, 0.044, thighLen, 7),
      palette.coat
    );
    upperMesh.position.y = -thighLen * 0.46;
    upper.add(upperMesh);

    const lower = new THREE.Group();
    lower.position.y = -thighLen;
    upper.add(lower);

    const shinLen = lc.isFront ? 0.41 : 0.4;
    const shinMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.028, shinLen, 6), palette.coat);
    shinMesh.position.y = -shinLen * 0.48;
    const hoof = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.044, 0.075, 6), palette.dark);
    hoof.position.y = -shinLen + 0.01;
    lower.add(shinMesh, hoof);

    legs.push({ upper, lower, phaseOffset: lc.phase, side: lc.side, isFront: lc.isFront });
  }

  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });

  const rig: DeerRig = {
    root,
    bodyGroup,
    neckGroup,
    headGroup,
    earL,
    earR,
    tail,
    legs,
    fleeTargetAngle: entity.rotationY,
    wanderTimer: 2 + rng() * 5,
    alertTimer: 0,
    turnRate: 0,
    isBuck,
  };

  return { group: root, rig };
}

/**
 * Builds an articulated Soaring Mountain Bird (alpine hawk/eagle or woodland crow) with flapping swept wings!
 */
export function createMountainBird(
  entity: WildlifeEntity,
  index: number,
  terrain: ITerrainSystem,
  rng: () => number
): { group: THREE.Group; rig: BirdRig } {
  const root = new THREE.Group();
  root.name = `Bird_${entity.id}`;

  const isEagle = index < 4;
  const size = isEagle ? 1.15 : 0.78;
  root.scale.setScalar(size);

  const plumageMat = new THREE.MeshStandardMaterial({
    color: isEagle ? 0x3b2b21 : 0x1e2328,
    roughness: 0.82,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: isEagle ? 0xd9cfc0 : 0x2f363d,
    roughness: 0.78,
  });
  const beakMat = new THREE.MeshStandardMaterial({
    color: isEagle ? 0xd9a032 : 0x262626,
    roughness: 0.5,
  });

  // Streamlined avian torso
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.28, 6, 8), plumageMat);
  body.rotation.x = Math.PI / 2;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.065, 8, 6), accentMat);
  head.position.set(0, 0.05, 0.21);
  const beak = new THREE.Mesh(new THREE.ConeGeometry(0.025, 0.1, 5), beakMat);
  beak.rotation.x = Math.PI / 2;
  beak.position.set(0, 0.04, 0.3);
  const tail = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.02, 0.22), accentMat);
  tail.position.set(0, 0.02, -0.24);
  root.add(body, head, beak, tail);

  // Articulated flapping swept wings (left & right)
  const makeWing = (side: number): THREE.Group => {
    const wg = new THREE.Group();
    wg.position.set(side * 0.06, 0.03, 0.04);

    const inner = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.022, 0.22), plumageMat);
    inner.position.set(side * 0.19, 0, -0.02);
    inner.rotation.y = side * -0.15;

    const tip = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.018, 0.16), plumageMat);
    tip.position.set(side * 0.46, 0, -0.07);
    tip.rotation.y = side * -0.28;

    wg.add(inner, tip);
    return wg;
  };

  const wingL = makeWing(-1);
  const wingR = makeWing(1);
  root.add(wingL, wingR);

  // Circle thermals around Mirrorwater Tarn, Frostspire Summit & valley ridges
  const anchors = [
    { cx: WORLD_CONFIG.LAKE_CENTER.x, cz: WORLD_CONFIG.LAKE_CENTER.z, alt: 26 + rng() * 10, r: 24 + rng() * 18 },
    { cx: -64, cz: -78, alt: 48 + rng() * 14, r: 22 + rng() * 18 }, // Circling Frostspire Summit!
    { cx: -20, cz: -10, alt: 22 + rng() * 12, r: 28 + rng() * 20 },
    { cx: 42, cz: -34, alt: 24 + rng() * 10, r: 20 + rng() * 16 },
    { cx: 12, cz: 16, alt: 14 + rng() * 8, r: 18 + rng() * 12 },
  ];
  const anchor = anchors[index % anchors.length];
  const orbitPhase = rng() * Math.PI * 2;
  const groundY = terrain.getHeight(anchor.cx, anchor.cz);
  const startX = anchor.cx + Math.cos(orbitPhase) * anchor.r;
  const startZ = anchor.cz + Math.sin(orbitPhase) * anchor.r;
  const startY = Math.max(groundY + 8, anchor.alt);

  entity.x = startX;
  entity.y = startY;
  entity.z = startZ;
  entity.rotationY = -orbitPhase;

  root.position.set(startX, startY, startZ);

  const rig: BirdRig = {
    root,
    wingL,
    wingR,
    orbitCenterX: anchor.cx,
    orbitCenterZ: anchor.cz,
    orbitRadius: anchor.r,
    orbitAltitude: Math.max(groundY + 7, anchor.alt),
    orbitSpeed: (0.24 + rng() * 0.16) * (rng() > 0.5 ? 1 : -1),
    orbitPhase,
    startleTimer: 0,
    flapSpeed: 6.5 + rng() * 2.5,
  };

  return { group: root, rig };
}

/**
 * Builds a sculpted alpine lake trout swimming in Mirrorwater Tarn crystal-clear shallows!
 */
export function createLakeFish(
  entity: WildlifeEntity,
  index: number,
  rng: () => number
): { group: THREE.Group; rig: FishRig } {
  const root = new THREE.Group();
  root.name = `Fish_${entity.id}`;

  const troutMat = new THREE.MeshStandardMaterial({
    color: index % 2 === 0 ? 0x6f7d68 : 0x7e8a82,
    roughness: 0.32,
    metalness: 0.25,
  });
  const bellyMat = new THREE.MeshStandardMaterial({
    color: 0xd9dcd6,
    roughness: 0.4,
    metalness: 0.15,
  });
  const finMat = new THREE.MeshStandardMaterial({
    color: 0x8a634e,
    roughness: 0.55,
    side: THREE.DoubleSide,
  });

  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  // Streamlined trout body
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.26, 6, 8), troutMat);
  body.rotation.x = Math.PI / 2;
  body.scale.set(0.68, 1.15, 1.0);
  const belly = new THREE.Mesh(new THREE.CapsuleGeometry(0.06, 0.24, 5, 6), bellyMat);
  belly.rotation.x = Math.PI / 2;
  belly.scale.set(0.62, 0.85, 0.95);
  belly.position.y = -0.035;

  const dorsal = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.12, 4), finMat);
  dorsal.position.set(0, 0.11, -0.02);
  dorsal.scale.set(0.3, 1.0, 1.4);
  dorsal.rotation.y = Math.PI / 2;

  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.065, 0.14, 6), troutMat);
  nose.rotation.x = Math.PI / 2;
  nose.scale.set(0.65, 1.0, 1.0);
  nose.position.set(0, 0, 0.24);

  bodyGroup.add(body, belly, dorsal, nose);

  // Articulated oscillating forked caudal tail fin
  const tailGroup = new THREE.Group();
  tailGroup.position.set(0, 0, -0.24);
  const peduncle = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.018, 0.12, 5), troutMat);
  peduncle.rotation.x = Math.PI / 2;
  peduncle.position.z = -0.05;
  const finUpper = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.14, 4), finMat);
  finUpper.rotation.x = -Math.PI * 0.62;
  finUpper.scale.set(0.25, 1.0, 1.0);
  finUpper.position.set(0, 0.045, -0.13);
  const finLower = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.14, 4), finMat);
  finLower.rotation.x = Math.PI * 0.62;
  finLower.scale.set(0.25, 1.0, 1.0);
  finLower.position.set(0, -0.045, -0.13);
  tailGroup.add(peduncle, finUpper, finLower);
  bodyGroup.add(tailGroup);

  // Place 8 fish in Mirrorwater Tarn crystal-clear shallow margins!
  const shallowAngle = (index / 8) * Math.PI * 2 + rng() * 0.45;
  const shallowDist = 0.45 + rng() * 0.34;
  const centerX = WORLD_CONFIG.LAKE_CENTER.x + Math.cos(shallowAngle) * WORLD_CONFIG.LAKE_RADIUS_X * shallowDist;
  const centerZ = WORLD_CONFIG.LAKE_CENTER.z + Math.sin(shallowAngle) * WORLD_CONFIG.LAKE_RADIUS_Z * shallowDist;
  const depthOffset = -(0.16 + rng() * 0.26);
  const orbitRadiusX = 2.6 + rng() * 4.2;
  const orbitRadiusZ = 2.0 + rng() * 3.4;
  const swimPhase = rng() * Math.PI * 2;

  const x = centerX + Math.cos(swimPhase) * orbitRadiusX;
  const z = centerZ + Math.sin(swimPhase) * orbitRadiusZ;
  const y = WORLD_CONFIG.LAKE_LEVEL + depthOffset;

  entity.x = x;
  entity.y = y;
  entity.z = z;
  entity.rotationY = -swimPhase;

  root.position.set(x, y, z);

  const rig: FishRig = {
    root,
    bodyGroup,
    tailGroup,
    orbitRadiusX,
    orbitRadiusZ,
    centerX,
    centerZ,
    depthOffset,
    swimSpeed: 0.45 + rng() * 0.42,
    swimPhase,
    nextRippleTimer: 3.0 + rng() * 6.0,
  };

  return { group: root, rig };
}

export function updateWildlifeRuntime(
  wr: WildlifeRuntime,
  dt: number,
  elapsed: number,
  atmo: AtmosphereState,
  playerPos: Vec3,
  playerSpeed: number,
  terrain: ITerrainSystem,
  onFishRipple: (pos: Vec3) => void
): void {
  const e = wr.entity;

  if (e.state === 'harvested') {
    if (wr.deer) wr.deer.root.visible = false;
    if (wr.bird) wr.bird.root.visible = false;
    if (wr.fish) wr.fish.root.visible = false;
    return;
  }

  // -------------------------------------------------------------------------
  // 1. ALPINE DEER BEHAVIOR & ARTICULATED GAIT
  // -------------------------------------------------------------------------
  if (wr.deer) {
    const rig = wr.deer;
    const dxP = e.x - playerPos.x;
    const dzP = e.z - playerPos.z;
    const distP = Math.hypot(dxP, dzP);

    if (e.state === 'dead') {
      // Fallen deer rests peacefully on terrain
      const gy = terrain.getHeight(e.x, e.z);
      e.y = gy;
      rig.root.position.set(e.x, gy + 0.14, e.z);
      rig.root.rotation.y = e.rotationY;
      rig.bodyGroup.rotation.z += (1.42 - rig.bodyGroup.rotation.z) * Math.min(1, dt * 5.0);
      return;
    }

    rig.bodyGroup.rotation.z = 0;

    // React to nearby player presence (startle & flee if too close, alert at medium range)
    const fleeThreshold = playerSpeed > 4.2 ? 16.5 : 11.5;
    if (distP < fleeThreshold && !atmo.isNight) {
      if (e.state !== 'fleeing') {
        e.state = 'fleeing';
        rig.fleeTargetAngle = Math.atan2(dxP, dzP) + (Math.sin(e.animPhase) * 0.25);
      } else if (distP < fleeThreshold + 4) {
        // Keep steering directly away from player
        const desired = Math.atan2(dxP, dzP);
        rig.fleeTargetAngle = lerpAngle(rig.fleeTargetAngle, desired, Math.min(1, dt * 3.5));
      }
    } else if (distP < 22 && e.state !== 'fleeing') {
      e.state = 'alert';
      rig.alertTimer = 2.5;
    } else if (e.state === 'alert') {
      rig.alertTimer -= dt;
      if (rig.alertTimer <= 0) {
        e.state = 'wandering';
        rig.wanderTimer = 4.0;
      }
    } else if (e.state === 'fleeing' && distP > 24) {
      e.state = 'alert';
      rig.alertTimer = 1.8;
    }

    // State-driven movement & gait animation
    let moveSpeed = 0;
    if (e.state === 'fleeing') {
      moveSpeed = 6.2;
      e.animPhase += dt * 11.5;
    } else if (e.state === 'wandering') {
      rig.wanderTimer -= dt;
      if (rig.wanderTimer <= 0) {
        if (Math.random() < 0.58) {
          e.state = 'grazing';
          rig.wanderTimer = 4.5 + Math.random() * 6.5;
        } else {
          rig.fleeTargetAngle = e.rotationY + (Math.random() - 0.5) * 1.6;
          rig.wanderTimer = 3.5 + Math.random() * 4.5;
        }
      }
      moveSpeed = 1.15;
      e.animPhase += dt * 4.2;
    } else if (e.state === 'grazing') {
      rig.wanderTimer -= dt;
      if (rig.wanderTimer <= 0) {
        e.state = 'wandering';
        rig.fleeTargetAngle = e.rotationY + (Math.random() - 0.5) * 1.9;
        rig.wanderTimer = 4.0 + Math.random() * 4.5;
      }
      moveSpeed = 0;
      e.animPhase += dt * 1.4;
    } else {
      // alert
      e.animPhase += dt * 2.0;
    }

    // Steer & move across terrain while avoiding lake deep water & world bounds
    if (moveSpeed > 0.05) {
      const angDiff = shortestAngleDiff(e.rotationY, rig.fleeTargetAngle);
      e.rotationY += Math.sign(angDiff) * Math.min(Math.abs(angDiff), dt * (e.state === 'fleeing' ? 4.2 : 2.0));

      const vx = Math.sin(e.rotationY) * moveSpeed;
      const vz = Math.cos(e.rotationY) * moveSpeed;
      let nx = e.x + vx * dt;
      let nz = e.z + vz * dt;

      // Avoid Mirrorwater Tarn deep water & keep inside playable valley bounds
      const nextWater = terrain.getWaterDepth(nx, nz);
      if (!terrain.isInsideBounds(nx, nz) || nextWater > 0.12 || terrain.getSlope(nx, nz) > 0.65) {
        rig.fleeTargetAngle = e.rotationY + Math.PI * 0.75;
        if (e.state === 'wandering') rig.wanderTimer = 1.5;
      } else {
        e.x = nx;
        e.z = nz;
        e.velocityX = vx;
        e.velocityZ = vz;
      }
    } else {
      e.velocityX = 0;
      e.velocityZ = 0;
    }

    // Terrain height & gentle slope alignment
    const gy = terrain.getHeight(e.x, e.z);
    e.y = gy;
    rig.root.position.set(e.x, gy, e.z);
    rig.root.rotation.y = e.rotationY;

    // Sculpted anatomical poses & leg gaits
    if (e.state === 'grazing') {
      // Head lowered gracefully to graze alpine meadow grass with gentle nibbling bob!
      const grazeBob = Math.sin(e.animPhase * 2.8) * 0.06;
      rig.neckGroup.rotation.x += (1.08 + grazeBob - rig.neckGroup.rotation.x) * Math.min(1, dt * 3.2);
      rig.headGroup.rotation.x += (0.48 - grazeBob * 0.6 - rig.headGroup.rotation.x) * Math.min(1, dt * 3.2);
      rig.earL.rotation.z = 0.55 + Math.sin(elapsed * 2.5 + e.x) * 0.14;
      rig.earR.rotation.z = -0.55 - Math.cos(elapsed * 2.2 + e.z) * 0.14;
      rig.bodyGroup.position.y = Math.sin(e.animPhase * 1.4) * 0.008;
      rig.bodyGroup.rotation.x = 0;
      for (const leg of rig.legs) {
        leg.upper.rotation.x *= 0.88;
        leg.lower.rotation.x *= 0.88;
      }
    } else if (e.state === 'alert') {
      // Tall erect neck & forward-pricked ears!
      const lookTilt = Math.sin(elapsed * 2.1 + e.x) * 0.06;
      rig.neckGroup.rotation.x += (-0.14 - rig.neckGroup.rotation.x) * Math.min(1, dt * 6.0);
      rig.headGroup.rotation.x += (0.08 - rig.headGroup.rotation.x) * Math.min(1, dt * 6.0);
      rig.headGroup.rotation.y = lookTilt;
      rig.earL.rotation.z += (0.22 - rig.earL.rotation.z) * Math.min(1, dt * 8.0);
      rig.earR.rotation.z += (-0.22 - rig.earR.rotation.z) * Math.min(1, dt * 8.0);
      rig.bodyGroup.position.y *= 0.9;
      for (const leg of rig.legs) {
        leg.upper.rotation.x *= 0.85;
        leg.lower.rotation.x *= 0.85;
      }
    } else if (e.state === 'fleeing') {
      // Dynamic alpine bounding gallop!
      const p = e.animPhase;
      const bound = Math.sin(p);
      rig.neckGroup.rotation.x += (0.32 + bound * 0.14 - rig.neckGroup.rotation.x) * Math.min(1, dt * 10.0);
      rig.headGroup.rotation.x += (0.12 - rig.headGroup.rotation.x) * Math.min(1, dt * 10.0);
      rig.bodyGroup.position.y = Math.max(0, Math.sin(p * 2.0)) * 0.22;
      rig.bodyGroup.rotation.x = bound * 0.14;
      rig.tail.rotation.x = 1.15; // Raised white alarm flag!
      for (const leg of rig.legs) {
        const lp = p + (leg.isFront ? 0 : 1.35) + leg.side * 0.2;
        leg.upper.rotation.x = Math.sin(lp) * 0.82;
        leg.lower.rotation.x = Math.max(0, Math.cos(lp)) * 0.95;
      }
    } else {
      // Graceful 4-beat walking gait
      const p = e.animPhase;
      rig.neckGroup.rotation.x += (0.18 + Math.sin(p * 2.0) * 0.04 - rig.neckGroup.rotation.x) * Math.min(1, dt * 4.5);
      rig.headGroup.rotation.x += (0.16 - rig.headGroup.rotation.x) * Math.min(1, dt * 4.5);
      rig.tail.rotation.x = 0.65;
      rig.bodyGroup.position.y = Math.abs(Math.sin(p)) * 0.035;
      rig.bodyGroup.rotation.x = Math.sin(p * 2.0) * 0.02;
      for (const leg of rig.legs) {
        const lp = p + leg.phaseOffset;
        leg.upper.rotation.x = Math.sin(lp) * 0.42;
        leg.lower.rotation.x = Math.max(0, Math.cos(lp)) * 0.45;
      }
    }
  }

  // -------------------------------------------------------------------------
  // 2. SOARING MOUNTAIN BIRDS (THERMAL CIRCLING & STARTLED TAKEOFF!)
  // -------------------------------------------------------------------------
  if (wr.bird) {
    const rig = wr.bird;
    if (e.state === 'dead') {
      // Shot bird tumbles gently downward
      e.y = Math.max(terrain.getHeight(e.x, e.z) + 0.1, e.y - 4.5 * dt);
      rig.root.rotation.z += dt * 3.2;
      rig.root.rotation.x += dt * 2.4;
      rig.root.position.set(e.x, e.y, e.z);
      return;
    }

    const distP = Math.hypot(e.x - playerPos.x, e.z - playerPos.z);
    const dyP = Math.abs(e.y - (playerPos.y + 1.5));
    // Startle bird if player approaches close below or shoots near!
    if (distP < 16 && dyP < 14) {
      rig.startleTimer = 3.5;
    }

    if (rig.startleTimer > 0) {
      rig.startleTimer = Math.max(0, rig.startleTimer - dt);
      rig.orbitAltitude = Math.min(54, rig.orbitAltitude + dt * 3.8);
    } else {
      // Smoothly settle back to graceful soaring altitude
      const groundY = terrain.getHeight(e.x, e.z);
      const targetAlt = Math.max(groundY + 12, rig.orbitAltitude);
      if (e.y < targetAlt - 0.5) {
        e.y += (targetAlt - e.y) * dt * 0.5;
      }
    }

    // Advance soaring orbit around Mirrorwater Tarn / Frostspire peaks
    rig.orbitPhase += rig.orbitSpeed * dt * (rig.startleTimer > 0 ? 1.85 : 1.0);
    const targetX = rig.orbitCenterX + Math.cos(rig.orbitPhase) * rig.orbitRadius;
    const targetZ = rig.orbitCenterZ + Math.sin(rig.orbitPhase) * rig.orbitRadius;
    const gy = terrain.getHeight(targetX, targetZ);
    const targetY = Math.max(gy + 9, rig.orbitAltitude + Math.sin(elapsed * 0.7 + rig.orbitPhase) * 1.4);

    const prevX = e.x;
    const prevZ = e.z;
    const blend = Math.min(1, dt * 3.5);
    e.x += (targetX - e.x) * blend;
    e.z += (targetZ - e.z) * blend;
    e.y += (targetY - e.y) * blend;

    const vx = e.x - prevX;
    const vz = e.z - prevZ;
    if (Math.hypot(vx, vz) > 0.001) {
      e.rotationY = Math.atan2(vx, vz);
    }
    e.velocityX = vx / Math.max(dt, 0.001);
    e.velocityZ = vz / Math.max(dt, 0.001);
    e.state = rig.startleTimer > 0 ? 'fleeing' : 'soaring';
    e.animPhase += dt;

    // Soaring glide + periodic deep wingbeats (fast rapid flapping when startled!)
    const flapFreq = rig.startleTimer > 0 ? rig.flapSpeed * 2.1 : rig.flapSpeed;
    const glideWave = rig.startleTimer > 0 ? 1.0 : Math.max(0.25, Math.sin(elapsed * 0.85 + rig.orbitPhase * 2.0) * 0.5 + 0.5);
    const flapAngle = Math.sin(elapsed * flapFreq + rig.orbitPhase * 3.0) * (0.28 + glideWave * 0.48);
    rig.wingL.rotation.z = flapAngle + 0.08;
    rig.wingR.rotation.z = -flapAngle - 0.08;

    rig.root.position.set(e.x, e.y, e.z);
    rig.root.rotation.y = e.rotationY;
    rig.root.rotation.z = -rig.orbitSpeed * 0.24; // Natural banking turn angle!
  }

  // -------------------------------------------------------------------------
  // 3. MIRRORWATER TARN LAKE FISH (SHALLOW SWIMMING & TAIL OSCILLATION!)
  // -------------------------------------------------------------------------
  if (wr.fish) {
    const rig = wr.fish;
    const spookBoost = Math.hypot(e.x - playerPos.x, e.z - playerPos.z) < 4.5 ? 2.4 : 1.0;
    rig.swimPhase += dt * rig.swimSpeed * spookBoost;

    let nx = rig.centerX + Math.cos(rig.swimPhase) * rig.orbitRadiusX;
    let nz = rig.centerZ + Math.sin(rig.swimPhase) * rig.orbitRadiusZ;

    // Keep strictly inside Mirrorwater Tarn water basin
    if (terrain.getWaterDepth(nx, nz) < 0.24) {
      rig.centerX += (WORLD_CONFIG.LAKE_CENTER.x - rig.centerX) * dt * 1.5;
      rig.centerZ += (WORLD_CONFIG.LAKE_CENTER.z - rig.centerZ) * dt * 1.5;
      nx = e.x;
      nz = e.z;
    }

    const vx = nx - e.x;
    const vz = nz - e.z;
    e.x = nx;
    e.z = nz;
    e.y = WORLD_CONFIG.LAKE_LEVEL + rig.depthOffset + Math.sin(elapsed * 2.2 + rig.swimPhase) * 0.05;
    if (Math.hypot(vx, vz) > 0.0005) {
      e.rotationY = Math.atan2(vx, vz);
    }
    e.velocityX = vx / Math.max(dt, 0.001);
    e.velocityZ = vz / Math.max(dt, 0.001);
    e.animPhase += dt * 8.5 * spookBoost;

    // Organic S-wave body & caudal tail fin propulsion
    const tailWag = Math.sin(e.animPhase * 1.85) * 0.48;
    rig.tailGroup.rotation.y = tailWag;
    rig.bodyGroup.rotation.y = Math.sin(e.animPhase * 1.85 - 0.7) * 0.14;
    rig.root.position.set(e.x, e.y, e.z);
    rig.root.rotation.y = e.rotationY;

    // Occasional gentle surface ripple when trout breaks near surface
    rig.nextRippleTimer -= dt;
    if (rig.nextRippleTimer <= 0) {
      rig.nextRippleTimer = 6.5 + Math.random() * 8.5;
      if (Math.hypot(e.x - playerPos.x, e.z - playerPos.z) < 32) {
        onFishRipple({ x: e.x, y: WORLD_CONFIG.LAKE_LEVEL + 0.02, z: e.z });
      }
    }
  }
}

function shortestAngleDiff(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function lerpAngle(from: number, to: number, t: number): number {
  return from + shortestAngleDiff(from, to) * t;
}
