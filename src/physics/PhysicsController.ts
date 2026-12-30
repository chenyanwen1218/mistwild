import * as THREE from 'three';
import type {
  GameSettings,
  PlacedStructure,
  PlayerTransform,
  SurvivalVitals,
  TreeInstance,
  Vec3,
} from '../types/game';
import { WORLD_CONFIG } from '../types/game';
import type { ITerrainSystem } from '../world/TerrainSystem';

export interface MovementInput {
  forward: number; // -1..1
  right: number; // -1..1
  jump: boolean;
  sprint: boolean;
  crouch: boolean;
  dive?: boolean; // optional explicit dive input while swimming
}

export interface ArrowProjectile {
  id: string;
  pos: Vec3;
  vel: Vec3;
  life: number;
  active: boolean;
  stuck?: boolean;
  stuckTimer?: number;
  prevPos?: Vec3;
}

export interface DynamicPropBody {
  pos: Vec3;
  vel: Vec3;
  rotX: number;
  rotZ: number;
  kind: 'log' | 'branch' | 'stone';
  scale: number;
  settled: boolean;
  angVelX?: number;
  angVelZ?: number;
  age?: number;
}

export interface PhysicsStepEvents {
  landed: boolean;
  jumped: boolean;
  stepped: boolean;
  swimSplash: boolean;
  fallDamage?: number;
}

interface CircularCollider {
  x: number;
  y: number;
  z: number;
  radius: number;
  height: number;
  source: 'tree' | 'landmark' | 'structure';
}

interface ShelterVolume {
  x: number;
  y: number;
  z: number;
  rotationY: number;
}

const PLAYER_RADIUS = 0.34;
const STAND_HEIGHT = 1.78;
const STAND_EYE_HEIGHT = 1.62;
const CROUCH_HEIGHT = 1.18;
const CROUCH_EYE_HEIGHT = 1.03;
const SWIM_EYE_HEIGHT = 1.46;

const MAX_WALKABLE_SLOPE = 0.84; // ~48 degrees (allows smooth Frostspire trail ascent)
const CLIFF_SLIDE_SLOPE = 0.90; // ~51.5 degrees (slides off sheer cliffs)
const ARROW_GRAVITY = 9.81;
const MAX_DYNAMIC_PROPS = 52;
const MAX_ARROWS = 36;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return lerp(current, target, 1 - Math.exp(-lambda * dt));
}

export class PhysicsController {
  public state: PlayerTransform;
  public arrows: ArrowProjectile[] = [];
  public dynamicProps: DynamicPropBody[] = [];
  public lastFallDamage = 0;

  private terrain: ITerrainSystem | null = null;
  private landmarkColliders: CircularCollider[] = [];
  private treeColliders: CircularCollider[] = [];
  private structureColliders: CircularCollider[] = [];
  private shelterVolumes: ShelterVolume[] = [];
  private trackedStandingTrees = new Map<string, { x: number; z: number }>();

  private verticalVel = 0;
  private currentEyeHeight = STAND_EYE_HEIGHT;
  private playerHeight = STAND_HEIGHT;
  private prevJumpDown = false;
  private wasSwimming = false;

  // Biomechanical camera & spring-damper dynamics
  private simTime = 0;
  private bobAmplitude = 0;
  private landingDip = 0;
  private landingDipVel = 0;
  private landingPitchKick = 0;
  private currentFov = 68;
  private lastDt = 1 / 60;
  private photoActive = false;
  private currentSettings: GameSettings | null = null;

  private arrowSeq = 1;

  constructor() {
    this.state = {
      position: {
        x: WORLD_CONFIG.SPAWN_POS.x,
        y: 6.5,
        z: WORLD_CONFIG.SPAWN_POS.z,
      },
      velocity: { x: 0, y: 0, z: 0 },
      yaw: WORLD_CONFIG.SPAWN_YAW,
      pitch: -0.05,
      speed: 0,
      grounded: true,
      crouching: false,
      sprinting: false,
      swimming: false,
      wading: false,
      bobPhase: 0,
      landingImpact: 0,
      lean: 0,
      inShelter: false,
    };
  }

  public init(
    terrain: ITerrainSystem,
    trees: TreeInstance[],
    structures: PlacedStructure[],
    extraLandmarkColliders?: Array<{ x: number; z: number; radius: number }>
  ): void {
    this.terrain = terrain;
    this.arrows = [];
    this.dynamicProps = [];
    this.trackedStandingTrees.clear();
    this.treeColliders = [];
    this.structureColliders = [];
    this.shelterVolumes = [];

    // Populate tree trunk colliders
    for (const t of trees) {
      if (t.state === 'standing') {
        this.addTreeCollider(t.x, t.y, t.z, Math.max(0.32, t.radius * 0.85), t.height);
        this.trackedStandingTrees.set(t.id, { x: t.x, z: t.z });
      }
    }

    // Populate landmark stone/monolith colliders
    this.landmarkColliders = [];
    if (extraLandmarkColliders && extraLandmarkColliders.length > 0) {
      this.addLandmarkColliders(extraLandmarkColliders, terrain);
    } else {
      // Fallback static landmark colliders aligned with LandmarkProps positions
      const cairnY = this.safeHeight(-18.2, 35.4);
      this.landmarkColliders.push({
        x: -18.2,
        y: cairnY,
        z: 35.4,
        radius: 0.62,
        height: 1.45,
        source: 'landmark',
      });

      const stCx = -58;
      const stCz = -20;
      const ringRadius = 3.9;
      for (let i = 0; i < 6; i++) {
        const angle = (i / 6) * Math.PI * 2;
        if (i === 1) continue;
        const mx = stCx + Math.cos(angle) * ringRadius;
        const mz = stCz + Math.sin(angle) * ringRadius;
        const my = this.safeHeight(mx, mz);
        this.landmarkColliders.push({
          x: mx,
          y: my,
          z: mz,
          radius: 0.68,
          height: 3.4,
          source: 'landmark',
        });
      }

      const summitY = this.safeHeight(-64, -78);
      this.landmarkColliders.push({
        x: -64,
        y: summitY,
        z: -78,
        radius: 1.25,
        height: 1.45,
        source: 'landmark',
      });
    }

    this.syncStructureColliders(structures);

    // Snap spawn Y to terrain
    this.setSpawn(WORLD_CONFIG.SPAWN_POS.x, WORLD_CONFIG.SPAWN_POS.z, WORLD_CONFIG.SPAWN_YAW);
  }

  public addLandmarkColliders(
    colliders: Array<{ x: number; z: number; radius: number }>,
    terrain?: ITerrainSystem
  ): void {
    if (terrain) this.terrain = terrain;
    for (const c of colliders) {
      const y = this.safeHeight(c.x, c.z);
      this.landmarkColliders.push({
        x: c.x,
        y,
        z: c.z,
        radius: Math.max(0.25, c.radius),
        height: 2.6,
        source: 'landmark',
      });
    }
  }

  public setSpawn(x: number, z: number, yaw: number): void {
    const y = this.safeHeight(x, z);
    this.state.position = { x, y, z };
    this.state.velocity = { x: 0, y: 0, z: 0 };
    this.state.yaw = yaw;
    this.state.pitch = -0.05;
    this.state.speed = 0;
    this.state.grounded = true;
    this.state.crouching = false;
    this.state.sprinting = false;
    this.state.swimming = false;
    this.state.wading = false;
    this.state.bobPhase = 0;
    this.state.landingImpact = 0;
    this.state.lean = 0;
    this.state.inShelter = false;

    this.verticalVel = 0;
    this.wasSwimming = false;
    this.prevJumpDown = false;
    this.currentEyeHeight = STAND_EYE_HEIGHT;
    this.playerHeight = STAND_HEIGHT;
    this.bobAmplitude = 0;
    this.landingDip = 0;
    this.landingDipVel = 0;
    this.landingPitchKick = 0;
    this.lastFallDamage = 0;
  }

  public updateLook(dx: number, dy: number, sensitivity: number): void {
    const scale = 0.0021 * clamp(sensitivity, 0.2, 3.5);
    this.state.yaw -= dx * scale;
    // Keep yaw cleanly wrapped in [-PI, PI] to prevent floating-point precision loss
    if (this.state.yaw > Math.PI * 4 || this.state.yaw < -Math.PI * 4) {
      this.state.yaw = ((this.state.yaw + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
    }
    this.state.pitch = clamp(this.state.pitch - dy * scale, -Math.PI * 0.465, Math.PI * 0.465);
  }

  public addTreeCollider(x: number, y: number, z: number, radius: number, height: number): void {
    // Avoid duplicate colliders at nearly the same trunk base
    for (const c of this.treeColliders) {
      if (Math.hypot(c.x - x, c.z - z) < 0.35) {
        c.y = y;
        c.radius = radius;
        c.height = height;
        return;
      }
    }
    this.treeColliders.push({
      x,
      y,
      z,
      radius: Math.max(0.25, radius),
      height: Math.max(1.5, height),
      source: 'tree',
    });
  }

  public removeTreeCollider(x: number, z: number): void {
    for (let i = this.treeColliders.length - 1; i >= 0; i--) {
      if (Math.hypot(this.treeColliders[i].x - x, this.treeColliders[i].z - z) < 0.9) {
        this.treeColliders.splice(i, 1);
      }
    }
    for (const [id, pos] of this.trackedStandingTrees.entries()) {
      if (Math.hypot(pos.x - x, pos.z - z) < 0.9) {
        this.trackedStandingTrees.delete(id);
      }
    }
  }

  public syncStructureColliders(structures: PlacedStructure[]): void {
    this.structureColliders = [];
    this.shelterVolumes = [];

    for (const s of structures) {
      if (s.type === 'shelter') {
        // Shelter A-frame posts are at local (+/-1.05, +/-0.9) — front (+Z) and center are wide open & passable!
        this.shelterVolumes.push({
          x: s.x,
          y: s.y,
          z: s.z,
          rotationY: s.rotationY,
        });

        const cosR = Math.cos(s.rotationY);
        const sinR = Math.sin(s.rotationY);
        const posts: Array<[number, number]> = [
          [-1.05, -0.9],
          [1.05, -0.9],
          [-1.05, 0.9],
          [1.05, 0.9],
        ];
        for (const [lx, lz] of posts) {
          const wx = s.x + lx * cosR + lz * sinR;
          const wz = s.z - lx * sinR + lz * cosR;
          this.structureColliders.push({
            x: wx,
            y: s.y,
            z: wz,
            radius: 0.18,
            height: 2.2,
            source: 'structure',
          });
        }
      } else if (s.type === 'cairn') {
        this.structureColliders.push({
          x: s.x,
          y: s.y,
          z: s.z,
          radius: 0.62,
          height: 1.15,
          source: 'structure',
        });
      } else if (s.type === 'campfire') {
        this.structureColliders.push({
          x: s.x,
          y: s.y,
          z: s.z,
          radius: 0.46,
          height: 0.55,
          source: 'structure',
        });
      }
    }
  }

  public update(
    dt: number,
    input: MovementInput,
    vitals: SurvivalVitals,
    settings: GameSettings,
    photoActive: boolean
  ): { landed: boolean; jumped: boolean; stepped: boolean; swimSplash: boolean } {
    const clampedDt = clamp(dt, 0.0005, 0.05);
    this.lastDt = clampedDt;
    this.simTime += clampedDt;
    this.photoActive = photoActive;
    this.currentSettings = settings;
    this.currentVitals = vitals;
    this.lastFallDamage = 0;

    // Auto-remove colliders for any tree that fell in ForestSystem
    if (this.terrain && this.trackedStandingTrees.size > 0) {
      // Periodic cheap check isn't strictly required without tree ref, handled when removeTreeCollider is called
    }

    const events: PhysicsStepEvents = {
      landed: false,
      jumped: false,
      stepped: false,
      swimSplash: false,
    };

    const pos = this.state.position;
    const vel = this.state.velocity;

    // Ground & water queries at current position
    const groundY = this.safeHeight(pos.x, pos.z);
    const waterLevel = this.sampleWaterLevel(pos.x, pos.z, groundY);
    const waterDepth = this.sampleWaterDepth(pos.x, pos.z, groundY, waterLevel);
    const hasWater = waterLevel > -50;

    // Crouching & eye height smoothing
    const wantCrouch = input.crouch && !this.state.swimming && !photoActive;
    this.state.crouching = wantCrouch;
    const targetHeight = this.state.swimming ? 1.65 : wantCrouch ? CROUCH_HEIGHT : STAND_HEIGHT;
    const targetEye = this.state.swimming ? SWIM_EYE_HEIGHT : wantCrouch ? CROUCH_EYE_HEIGHT : STAND_EYE_HEIGHT;
    this.playerHeight = damp(this.playerHeight, targetHeight, 12, clampedDt);
    this.currentEyeHeight = damp(this.currentEyeHeight, targetEye, 12, clampedDt);

    // Determine wading and swimming states
    const wasSwimming = this.state.swimming;
    if (hasWater && waterDepth > 1.18 && pos.y < waterLevel - 0.42) {
      this.state.swimming = true;
      this.state.grounded = false;
    } else if (hasWater && waterDepth > 1.38 && pos.y < waterLevel - 0.72) {
      this.state.swimming = true;
      this.state.grounded = false;
    } else if (this.state.swimming && (!hasWater || waterDepth < 0.95 || pos.y > waterLevel - 0.12)) {
      this.state.swimming = false;
    }

    if (!wasSwimming && this.state.swimming) {
      events.swimSplash = true;
      this.landingDip = -0.18;
      this.landingDipVel = -0.45;
    }
    this.wasSwimming = this.state.swimming;

    this.state.wading =
      !this.state.swimming && hasWater && waterDepth > 0.22 && pos.y < waterLevel - 0.03;

    // Desired horizontal movement direction from yaw + forward/right input
    const yaw = this.state.yaw;
    const fwdX = -Math.sin(yaw);
    const fwdZ = -Math.cos(yaw);
    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);

    let moveForward = clamp(input.forward, -1, 1);
    let moveRight = clamp(input.right, -1, 1);
    let moveMag = Math.hypot(moveForward, moveRight);
    if (moveMag > 1) {
      moveForward /= moveMag;
      moveRight /= moveMag;
      moveMag = 1;
    }

    let dirX = fwdX * moveForward + rightX * moveRight;
    let dirZ = fwdZ * moveForward + rightZ * moveRight;
    const dirLen = Math.hypot(dirX, dirZ);
    if (dirLen > 1e-4) {
      dirX /= dirLen;
      dirZ /= dirLen;
    } else {
      dirX = 0;
      dirZ = 0;
      moveMag = 0;
    }

    // Physiological speed multipliers (coupled to survival vitals)
    const warmthMod = vitals
      ? vitals.warmth < 25
        ? lerp(0.76, 1.0, clamp(vitals.warmth / 25, 0, 1))
        : 1.0
      : 1.0;
    const healthMod = vitals
      ? vitals.health < 35
        ? lerp(0.78, 1.0, clamp(vitals.health / 35, 0, 1))
        : 1.0
      : 1.0;
    const exhaustMod = vitals
      ? vitals.exhausted
        ? 0.72
        : vitals.stamina < 20
          ? 0.87
          : 1.0
      : 1.0;
    const vitalsMod = warmthMod * healthMod * exhaustMod;

    if (this.state.swimming) {
      // BUOYANT SWIMMING & DIVING UNDERWATER IN MIRRORWATER TARN
      this.state.grounded = false;
      const diveHeld = Boolean(input.dive || input.crouch);
      const canFastSwim = input.sprint && !diveHeld && !(vitals?.exhausted);
      this.state.sprinting = canFastSwim && moveMag > 0.2 && !photoActive;

      const swimSpeed = photoActive ? 1.8 : (canFastSwim ? 3.8 : 2.85) * vitalsMod;
      // Underwater pitch steering: swimming forward while looking slightly up/down shifts depth subtly
      const pitchSwimBoost =
        Math.sin(this.state.pitch) * moveForward * 1.55 * (diveHeld || pos.y < waterLevel - 1.25 ? 1 : 0.25);
      const targetVx = dirX * swimSpeed * moveMag;
      const targetVz = dirZ * swimSpeed * moveMag;

      vel.x = damp(vel.x, targetVx, 4.6, clampedDt);
      vel.z = damp(vel.z, targetVz, 4.6, clampedDt);

      const surfaceFeetY = waterLevel - 1.06;
      if (input.jump && !photoActive) {
        this.verticalVel += 15.5 * clampedDt;
        this.verticalVel = Math.min(this.verticalVel, 3.7);
      } else if (diveHeld && !photoActive) {
        this.verticalVel -= 11.2 * clampedDt;
        this.verticalVel = Math.max(this.verticalVel, -2.85);
      } else {
        // Natural chest buoyancy toward water surface
        const buoyAcc = (surfaceFeetY - pos.y) * 10.5 - this.verticalVel * 4.2;
        this.verticalVel += (buoyAcc + pitchSwimBoost * 5.0) * clampedDt;
        this.verticalVel = clamp(this.verticalVel, -3.1, 3.3);
      }

      pos.x += vel.x * clampedDt;
      pos.z += vel.z * clampedDt;
      pos.y += this.verticalVel * clampedDt;

      const floorY = this.safeHeight(pos.x, pos.z) + 0.14;
      if (pos.y < floorY) {
        pos.y = floorY;
        if (this.verticalVel < 0) this.verticalVel *= -0.1;
      }
      if (pos.y > waterLevel - 0.22 && waterDepth > 1.25) {
        pos.y = waterLevel - 0.22;
        if (this.verticalVel > 0) this.verticalVel = 0;
      }
      vel.y = this.verticalVel;
    } else {
      // GROUNDED / WADING / AIRBORNE LOCOMOTION
      const surface = this.terrain ? this.terrain.getSurfaceType(pos.x, pos.z) : 'grass';
      let baseSpeed: number;
      if (photoActive) {
        baseSpeed = 2.0;
      } else if (this.state.crouching) {
        baseSpeed = 2.2;
      } else if (
        input.sprint &&
        !(vitals?.exhausted) &&
        !(this.state.wading && waterDepth > 0.55)
      ) {
        baseSpeed = surface === 'snow' ? 5.45 : surface === 'gravel' ? 6.1 : 6.6;
      } else {
        baseSpeed = surface === 'snow' ? 3.55 : 4.1;
      }

      if (this.state.wading) {
        baseSpeed *= Math.max(0.46, 1.0 - Math.max(0, waterDepth - 0.18) * 0.54);
      }

      const targetSpeed = baseSpeed * vitalsMod;
      this.state.sprinting =
        !photoActive &&
        input.sprint &&
        !this.state.crouching &&
        !(vitals?.exhausted) &&
        !(this.state.wading && waterDepth > 0.55) &&
        Math.hypot(vel.x, vel.z) > 3.5;

      // Surface traction & friction feel
      let traction = 1.0;
      if (surface === 'snow') traction = 0.78;
      else if (surface === 'gravel') traction = 0.85;
      else if (surface === 'rock') traction = 1.02;
      else if (surface === 'wood') traction = 1.0;
      if (this.state.wading) traction *= 0.68;

      let desiredVx = dirX * targetSpeed * moveMag;
      let desiredVz = dirZ * targetSpeed * moveMag;

      // Sample terrain normal for slope limiting & cliff sliding
      const normal = this.safeNormal(pos.x, pos.z);
      const slopeAngle = Math.acos(clamp(normal.y, -1, 1));
      const nHorizLen = Math.hypot(normal.x, normal.z);
      const uphillX = nHorizLen > 1e-4 ? normal.x / nHorizLen : 0;
      const uphillZ = nHorizLen > 1e-4 ? normal.z / nHorizLen : 0;

      // Slope limiting: allow traversing contour or walking downhill on steep faces, block sheer wall climb
      if (slopeAngle > MAX_WALKABLE_SLOPE && this.state.grounded && nHorizLen > 1e-4) {
        const intoUphill = desiredVx * (-uphillX) + desiredVz * (-uphillZ);
        if (intoUphill > 0) {
          // Remove velocity component pushing straight into cliff wall
          desiredVx += uphillX * intoUphill * 1.08;
          desiredVz += uphillZ * intoUphill * 1.08;
        }
      }

      if (this.state.grounded) {
        if (moveMag > 0.01) {
          const accel = (this.state.wading ? 16 : 29) * traction;
          const maxDelta = accel * clampedDt;
          const dvx = desiredVx - vel.x;
          const dvz = desiredVz - vel.z;
          const dvLen = Math.hypot(dvx, dvz);
          if (dvLen <= maxDelta) {
            vel.x = desiredVx;
            vel.z = desiredVz;
          } else {
            vel.x += (dvx / dvLen) * maxDelta;
            vel.z += (dvz / dvLen) * maxDelta;
          }
        } else {
          // Grounded friction stopping inertia
          const friction = (this.state.wading ? 9.5 : 16.5) * traction;
          const spd = Math.hypot(vel.x, vel.z);
          if (spd > 0.01) {
            const drop = friction * clampedDt;
            const nextSpd = Math.max(0, spd - drop);
            vel.x *= nextSpd / spd;
            vel.z *= nextSpd / spd;
          } else {
            vel.x = 0;
            vel.z = 0;
          }
        }

        // Cliff sliding on sheer granite faces
        if (slopeAngle > CLIFF_SLIDE_SLOPE && nHorizLen > 1e-4) {
          const slideForce = (slopeAngle - CLIFF_SLIDE_SLOPE) * 32.0;
          vel.x += uphillX * slideForce * clampedDt * 2.4;
          vel.z += uphillZ * slideForce * clampedDt * 2.4;
        }

        // Jump impulse (edge-triggered)
        const jumpPressed = input.jump && !this.prevJumpDown;
        if (jumpPressed && !(vitals?.exhausted) && !photoActive) {
          this.verticalVel = this.state.wading ? 3.0 : 5.4;
          this.state.grounded = false;
          events.jumped = true;
          // Subtle knee push-off camera lift
          this.landingDipVel = Math.max(this.landingDipVel, 0.9);
        } else {
          this.verticalVel = 0;
        }
      } else {
        // Airborne air control + crisp weighty gravity
        if (moveMag > 0.01) {
          const airAccel = 5.6;
          vel.x += (desiredVx - vel.x) * clamp(airAccel * clampedDt, 0, 1);
          vel.z += (desiredVz - vel.z) * clamp(airAccel * clampedDt, 0, 1);
        }
        const grav = this.state.wading ? 11.5 : 17.6;
        this.verticalVel -= grav * clampedDt;
        this.verticalVel = Math.max(this.verticalVel, -28);
      }

      let nextX = pos.x + vel.x * clampedDt;
      let nextZ = pos.z + vel.z * clampedDt;

      // World bounds enforcement with smooth pushback
      const boundLimit = WORLD_CONFIG.HALF_SIZE - 5;
      if (nextX > boundLimit) {
        nextX = boundLimit;
        if (vel.x > 0) vel.x *= 0.2;
      } else if (nextX < -boundLimit) {
        nextX = -boundLimit;
        if (vel.x < 0) vel.x *= 0.2;
      }
      if (nextZ > boundLimit) {
        nextZ = boundLimit;
        if (vel.z > 0) vel.z *= 0.2;
      } else if (nextZ < -boundLimit) {
        nextZ = -boundLimit;
        if (vel.z < 0) vel.z *= 0.2;
      }

      // Circular collider resolution (trees, landmarks, shelters, campfires, cairns)
      this.resolveHorizontalColliders(nextX, nextZ, pos.y, vel, (rx, rz) => {
        nextX = rx;
        nextZ = rz;
      });

      const nextGroundY = this.safeHeight(nextX, nextZ);
      const nextWaterLevel = this.sampleWaterLevel(nextX, nextZ, nextGroundY);
      const nextWaterDepth = this.sampleWaterDepth(nextX, nextZ, nextGroundY, nextWaterLevel);

      let nextY = pos.y;
      if (this.state.grounded) {
        const heightDelta = nextGroundY - groundY;
        const nextNorm = this.safeNormal(nextX, nextZ);
        const nextSlope = Math.acos(clamp(nextNorm.y, -1, 1));

        if (heightDelta < -0.34 || nextSlope > CLIFF_SLIDE_SLOPE + 0.12) {
          // Stepped off a sharp ledge -> begin falling
          this.state.grounded = false;
          this.verticalVel = Math.min(0, heightDelta / Math.max(clampedDt, 0.001));
          nextY = nextGroundY;
        } else {
          // Smooth ground hugging (prevents bouncing on uneven terrain or Frostspire trail)
          nextY = nextGroundY;
          this.verticalVel = 0;
        }
      } else {
        nextY += this.verticalVel * clampedDt;
        if (nextY <= nextGroundY) {
          const impactSpeed = Math.max(0, -this.verticalVel);
          nextY = nextGroundY;
          this.verticalVel = 0;
          this.state.grounded = true;
          events.landed = true;

          // Authentic spring-damper landing knee dip & pitch nod
          const dipStrength = clamp((impactSpeed - 1.8) * 0.042, 0.04, 0.42);
          this.landingDipVel -= dipStrength * 4.2;
          this.landingPitchKick -= clamp((impactSpeed - 1.5) * 0.011, 0.01, 0.085);
          this.state.landingImpact = clamp(impactSpeed / 13.0, 0.15, 1.0);

          // Fall damage from high cliffs (mitigated in water)
          if (!this.state.wading && !this.state.swimming && impactSpeed > 12.6) {
            const dmg = clamp((impactSpeed - 12.3) * 8.5, 4, 100);
            this.lastFallDamage = dmg;
            if (vitals) {
              vitals.health = Math.max(0, vitals.health - dmg);
            }
          }
        }
      }

      // Check if stepping directly from land into deep water
      pos.x = nextX;
      pos.y = nextY;
      pos.z = nextZ;
      vel.y = this.verticalVel;

      if (nextWaterLevel > -50 && nextWaterDepth > 1.25 && pos.y < nextWaterLevel - 0.45) {
        this.state.swimming = true;
        this.state.wading = false;
        this.state.grounded = false;
        if (!wasSwimming) {
          events.swimSplash = true;
          this.landingDip = -0.18;
          this.landingDipVel = -0.45;
        }
      }
    }

    this.prevJumpDown = input.jump;

    // Shelter interior check (oriented local box test for every built lean-to shelter)
    this.state.inShelter = this.checkInsideAnyShelter(pos.x, pos.y, pos.z);

    // Horizontal speed & stride-tied footstep + camera bob cadence
    const hSpeed = Math.hypot(vel.x, vel.z);
    this.state.speed = Math.hypot(hSpeed, vel.y * 0.35);

    const allowStride =
      !photoActive && (this.state.grounded || this.state.wading || this.state.swimming) && hSpeed > 0.35;
    const strideLength = this.state.sprinting
      ? 2.18
      : this.state.crouching
        ? 1.15
        : this.state.swimming
          ? 1.62
          : this.state.wading
            ? 1.42
            : 1.58;

    if (allowStride) {
      const prevHalfSteps = Math.floor(this.state.bobPhase / Math.PI);
      this.state.bobPhase += ((hSpeed * clampedDt) / strideLength) * Math.PI;
      const newHalfSteps = Math.floor(this.state.bobPhase / Math.PI);
      if (newHalfSteps > prevHalfSteps) {
        events.stepped = true;
      }
    }

    const targetBobAmp =
      photoActive || !settings.cameraBob || !allowStride
        ? 0
        : this.state.swimming
          ? 0.028 * clamp(hSpeed / 3.0, 0.4, 1.2)
          : this.state.sprinting
            ? 0.056 * clamp(hSpeed / 6.5, 0.5, 1.1)
            : this.state.crouching
              ? 0.018 * clamp(hSpeed / 2.2, 0.4, 1.1)
              : 0.036 * clamp(hSpeed / 4.0, 0.4, 1.05);
    this.bobAmplitude = damp(this.bobAmplitude, targetBobAmp, 10, clampedDt);

    // Strafe lean tied to local right velocity
    const localRightVel = vel.x * rightX + vel.z * rightZ;
    const targetLean = photoActive
      ? 0
      : clamp(-localRightVel * (this.state.sprinting ? 0.0085 : 0.0068), -0.046, 0.046);
    this.state.lean = damp(this.state.lean, targetLean, 8.5, clampedDt);

    // Critically damped landing spring dip
    const springK = 138;
    const springDamp = 16.5;
    const springAcc = -springK * this.landingDip - springDamp * this.landingDipVel;
    this.landingDipVel += springAcc * clampedDt;
    this.landingDip = clamp(this.landingDip + this.landingDipVel * clampedDt, -0.45, 0.25);
    this.landingPitchKick = damp(this.landingPitchKick, 0, 11, clampedDt);
    this.state.landingImpact = damp(this.state.landingImpact, 0, 8.5, clampedDt);

    // Update ballistics (arrows) and rigid-body props (logs, branches, stones)
    this.updateArrows(clampedDt);
    this.updateDynamicProps(clampedDt);

    return events;
  }

  public applyCameraTo(camera: THREE.PerspectiveCamera, settings: GameSettings): void {
    const pos = this.state.position;
    const yaw = this.state.yaw;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    const bobEnabled = settings.cameraBob && !this.photoActive;
    const bobY = bobEnabled ? Math.sin(this.state.bobPhase * 2) * this.bobAmplitude : 0;
    const bobRight = bobEnabled ? Math.cos(this.state.bobPhase) * this.bobAmplitude * 0.52 : 0;
    const bobPitch = bobEnabled ? Math.sin(this.state.bobPhase * 2) * this.bobAmplitude * 0.14 : 0;
    const bobRoll = bobEnabled ? Math.cos(this.state.bobPhase) * this.bobAmplitude * 0.18 : 0;

    // Subtle chest-breathing micro-motion (suppressed in Photo Mode)
    const vitals = this.currentVitals;
    let breathY = 0;
    let breathPitch = 0;
    let shiverRoll = 0;
    let shiverPitch = 0;
    if (!this.photoActive) {
      const breathRate = vitals?.exhausted ? 3.1 : this.state.swimming ? 2.8 : 1.65;
      const breathDepth = vitals?.exhausted ? 0.012 : 0.0055;
      breathY = Math.sin(this.simTime * breathRate) * breathDepth;
      breathPitch = Math.sin(this.simTime * breathRate) * 0.0032;

      // Subtle cold shiver micro-tremor when freezing
      if (vitals && vitals.warmth < 28 && !this.state.swimming) {
        const coldFactor = clamp((28 - vitals.warmth) / 28, 0, 1);
        shiverRoll = Math.sin(this.simTime * 24.0) * 0.0045 * coldFactor;
        shiverPitch = Math.cos(this.simTime * 29.0) * 0.0035 * coldFactor;
      }
    }

    const camX = pos.x + cosY * bobRight;
    const camZ = pos.z - sinY * bobRight;
    let camY = pos.y + this.currentEyeHeight + bobY + this.landingDip + breathY;

    // Prevent camera ever dipping beneath terrain mesh
    const minCamY = this.safeHeight(camX, camZ) + 0.32;
    if (camY < minCamY) camY = minCamY;

    camera.position.set(camX, camY, camZ);
    camera.rotation.order = 'YXZ';
    camera.rotation.y = yaw;
    camera.rotation.x = clamp(
      this.state.pitch + this.landingPitchKick + bobPitch + breathPitch + shiverPitch,
      -Math.PI * 0.475,
      Math.PI * 0.475
    );
    camera.rotation.z = this.state.lean + bobRoll + shiverRoll;

    // Dynamic FOV shift for sprinting, crouching & underwater swimming (disabled in Photo Mode)
    if (!this.photoActive) {
      let targetFov = settings.fov;
      if (this.state.sprinting) targetFov += 6.2;
      else if (this.state.crouching) targetFov -= 2.4;
      if (this.state.swimming && pos.y + this.currentEyeHeight < WORLD_CONFIG.LAKE_LEVEL - 0.05) {
        targetFov += 3.8;
      }
      this.currentFov = damp(this.currentFov, clamp(targetFov, 42, 96), 6.5, this.lastDt);
      if (Math.abs(camera.fov - this.currentFov) > 0.02) {
        camera.fov = this.currentFov;
        camera.updateProjectionMatrix();
      }
    } else {
      this.currentFov = camera.fov;
    }
  }

  public shootArrow(from: Vec3, dir: Vec3, charge: number): void {
    const c = clamp(charge, 0.08, 1.0);
    let dx = dir.x;
    let dy = dir.y;
    let dz = dir.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len;
    dy /= len;
    dz /= len;

    const speed = lerp(20, 45, c);
    const startOffset = 0.48;

    // Recycle oldest inactive arrow if pool is full
    if (this.arrows.length >= MAX_ARROWS) {
      const inactiveIdx = this.arrows.findIndex((a) => !a.active);
      if (inactiveIdx >= 0) {
        this.arrows.splice(inactiveIdx, 1);
      } else {
        this.arrows.shift();
      }
    }

    this.arrows.push({
      id: `arrow_${this.arrowSeq++}`,
      pos: {
        x: from.x + dx * startOffset,
        y: from.y + dy * startOffset,
        z: from.z + dz * startOffset,
      },
      vel: {
        x: dx * speed,
        y: dy * speed + 0.45,
        z: dz * speed,
      },
      life: 14.0,
      active: true,
      stuck: false,
      stuckTimer: 0,
      prevPos: {
        x: from.x + dx * (startOffset - 0.5),
        y: from.y + dy * (startOffset - 0.5),
        z: from.z + dz * (startOffset - 0.5),
      },
    });
  }

  public addDynamicBody(
    pos: Vec3,
    vel: Vec3,
    kind: 'log' | 'branch' | 'stone',
    scale = 1.0
  ): void {
    const clampedScale = clamp(scale, 0.35, 3.0);
    const speed = Math.hypot(vel.x, vel.z);
    const angScale = kind === 'stone' ? 1.4 : kind === 'log' ? 1.1 : 2.2;

    if (this.dynamicProps.length >= MAX_DYNAMIC_PROPS) {
      // Remove oldest settled prop so scene stays performant
      const settledIdx = this.dynamicProps.findIndex((p) => p.settled);
      if (settledIdx >= 0) {
        this.dynamicProps.splice(settledIdx, 1);
      } else {
        this.dynamicProps.shift();
      }
    }

    this.dynamicProps.push({
      pos: { x: pos.x, y: pos.y, z: pos.z },
      vel: { x: vel.x, y: vel.y, z: vel.z },
      rotX: Math.random() * 0.4,
      rotZ: Math.random() * 0.4,
      kind,
      scale: clampedScale,
      settled: false,
      angVelX: (vel.z * 0.55 + (Math.random() - 0.5) * 2.2) * angScale * Math.min(2.0, 0.4 + speed * 0.25),
      angVelZ: (-vel.x * 0.55 + (Math.random() - 0.5) * 2.2) * angScale * Math.min(2.0, 0.4 + speed * 0.25),
      age: 0,
    });
  }

  public clearDynamicProps(): void {
    this.dynamicProps.length = 0;
  }

  public clearArrows(): void {
    this.arrows.length = 0;
  }

  private currentVitals: SurvivalVitals | null = null;

  private updateArrows(dt: number): void {
    if (this.arrows.length === 0) return;
    const drag = Math.exp(-0.55 * dt);
    const boundLimit = WORLD_CONFIG.HALF_SIZE + 4;

    for (let i = this.arrows.length - 1; i >= 0; i--) {
      const a = this.arrows[i];
      if (!a.active) continue;

      a.life -= dt;
      if (a.life <= 0) {
        a.active = false;
        continue;
      }

      if (a.stuck) {
        if (a.stuckTimer !== undefined) {
          a.stuckTimer -= dt;
          if (a.stuckTimer <= 0) {
            a.active = false;
            continue;
          }
        }
        continue;
      }

      if (!a.prevPos) {
        a.prevPos = { x: a.pos.x, y: a.pos.y, z: a.pos.z };
      } else {
        a.prevPos.x = a.pos.x;
        a.prevPos.y = a.pos.y;
        a.prevPos.z = a.pos.z;
      }

      // Gravity & aerodynamic drag
      a.vel.y -= ARROW_GRAVITY * dt;
      a.vel.x *= drag;
      a.vel.y *= drag;
      a.vel.z *= drag;

      const nextX = a.pos.x + a.vel.x * dt;
      const nextY = a.pos.y + a.vel.y * dt;
      const nextZ = a.pos.z + a.vel.z * dt;

      // Bounds check
      if (
        Math.abs(nextX) > boundLimit ||
        Math.abs(nextZ) > boundLimit ||
        nextY < -18
      ) {
        a.active = false;
        continue;
      }

      // Check standing tree trunk hit along flight segment
      let hitObstacle = false;
      for (const c of this.treeColliders) {
        if (
          this.segmentIntersectsCylinder(
            a.prevPos.x,
            a.prevPos.y,
            a.prevPos.z,
            nextX,
            nextY,
            nextZ,
            c.x,
            c.y,
            c.z,
            Math.max(0.32, c.radius),
            c.height
          )
        ) {
          hitObstacle = true;
          break;
        }
      }

      // Check structure colliders (shelter posts, cairns)
      if (!hitObstacle) {
        for (const c of this.structureColliders) {
          if (
            this.segmentIntersectsCylinder(
              a.prevPos.x,
              a.prevPos.y,
              a.prevPos.z,
              nextX,
              nextY,
              nextZ,
              c.x,
              c.y,
              c.z,
              c.radius + 0.08,
              c.height
            )
          ) {
            hitObstacle = true;
            break;
          }
        }
      }

      if (hitObstacle) {
        a.pos.x = nextX;
        a.pos.y = nextY;
        a.pos.z = nextZ;
        a.stuck = true;
        a.stuckTimer = 10.0;
        a.vel.x = 0;
        a.vel.y = 0;
        a.vel.z = 0;
        continue;
      }

      // Terrain collision
      const groundY = this.safeHeight(nextX, nextZ);
      if (nextY <= groundY + 0.05) {
        a.pos.x = nextX;
        a.pos.y = groundY + 0.04;
        a.pos.z = nextZ;
        a.stuck = true;
        a.stuckTimer = 10.0;
        a.vel.x = 0;
        a.vel.y = 0;
        a.vel.z = 0;
        continue;
      }

      // Water plunge (arrows entering Mirrorwater Tarn decelerate and sink)
      const waterLevel = this.sampleWaterLevel(nextX, nextZ, groundY);
      if (waterLevel > -50 && nextY < waterLevel - 0.04 && groundY < waterLevel - 0.15) {
        a.pos.x = nextX;
        a.pos.y = nextY;
        a.pos.z = nextZ;
        a.vel.x *= 0.25;
        a.vel.y *= 0.18;
        a.vel.z *= 0.25;
        a.life = Math.min(a.life, 1.8);
        if (nextY <= groundY + 0.05) {
          a.stuck = true;
          a.stuckTimer = 1.5;
          a.vel.x = 0;
          a.vel.y = 0;
          a.vel.z = 0;
        }
        continue;
      }

      a.pos.x = nextX;
      a.pos.y = nextY;
      a.pos.z = nextZ;
    }
  }

  private updateDynamicProps(dt: number): void {
    if (this.dynamicProps.length === 0) return;

    for (let i = 0; i < this.dynamicProps.length; i++) {
      const p = this.dynamicProps[i];
      p.age = (p.age ?? 0) + dt;

      if (p.settled) {
        // Logs and branches floating on water gently bob
        const groundY = this.safeHeight(p.pos.x, p.pos.z);
        const waterLevel = this.sampleWaterLevel(p.pos.x, p.pos.z, groundY);
        if (p.kind !== 'stone' && waterLevel > -50 && groundY < waterLevel - 0.35) {
          p.pos.y = damp(
            p.pos.y,
            waterLevel + (p.kind === 'log' ? 0.06 : 0.02) + Math.sin(this.simTime * 2.1 + i) * 0.035,
            4,
            dt
          );
          p.rotX = Math.sin(this.simTime * 1.3 + i) * 0.05;
          p.rotZ = Math.cos(this.simTime * 1.1 + i) * 0.05;
        }
        continue;
      }

      // Gravity
      const grav = p.kind === 'branch' ? 11.2 : p.kind === 'log' ? 13.8 : 16.5;
      p.vel.y -= grav * dt;

      // Slight flutter drag on falling branches
      const airDrag = p.kind === 'branch' ? Math.exp(-1.45 * dt) : Math.exp(-0.28 * dt);
      p.vel.x *= airDrag;
      p.vel.z *= airDrag;

      p.pos.x += p.vel.x * dt;
      p.pos.y += p.vel.y * dt;
      p.pos.z += p.vel.z * dt;

      // Keep within world bounds
      const bound = WORLD_CONFIG.HALF_SIZE - 2;
      p.pos.x = clamp(p.pos.x, -bound, bound);
      p.pos.z = clamp(p.pos.z, -bound, bound);

      // Tumbling rotation
      const angVelX = p.angVelX ?? 0;
      const angVelZ = p.angVelZ ?? 0;
      p.rotX += angVelX * dt;
      p.rotZ += angVelZ * dt;

      // Check player soft nudge against rolling props
      const pdx = p.pos.x - this.state.position.x;
      const pdz = p.pos.z - this.state.position.z;
      const pdy = p.pos.y - this.state.position.y;
      const pDist = Math.hypot(pdx, pdz);
      if (pDist > 0.01 && pDist < 0.85 && pdy > -0.3 && pdy < 1.2) {
        const push = 1.6 * dt;
        p.vel.x += (pdx / pDist) * push;
        p.vel.z += (pdz / pDist) * push;
      }

      const groundY = this.safeHeight(p.pos.x, p.pos.z);
      const waterLevel = this.sampleWaterLevel(p.pos.x, p.pos.z, groundY);
      const inLakeWater = waterLevel > -50 && groundY < waterLevel - 0.25 && p.pos.y < waterLevel + 0.2;

      // Buoyancy for floating logs & branches in Mirrorwater Tarn
      if (inLakeWater && p.kind !== 'stone') {
        const floatY = waterLevel + (p.kind === 'log' ? 0.08 : 0.04);
        p.pos.y = damp(p.pos.y, floatY, 6, dt);
        p.vel.x *= Math.exp(-2.8 * dt);
        p.vel.y = 0;
        p.vel.z *= Math.exp(-2.8 * dt);
        p.angVelX = (p.angVelX ?? 0) * Math.exp(-2.5 * dt);
        p.angVelZ = (p.angVelZ ?? 0) * Math.exp(-2.5 * dt);
        if (Math.hypot(p.vel.x, p.vel.z) < 0.12) {
          p.settled = true;
        }
        continue;
      }

      // Terrain ground collision, bounce & rolling friction
      const restHeight =
        p.kind === 'log' ? 0.24 * p.scale : p.kind === 'branch' ? 0.13 * p.scale : 0.19 * p.scale;

      if (p.pos.y <= groundY + restHeight) {
        p.pos.y = groundY + restHeight;

        const norm = this.safeNormal(p.pos.x, p.pos.z);
        const vn = p.vel.x * norm.x + p.vel.y * norm.y + p.vel.z * norm.z;

        if (vn < 0) {
          const restitution = p.kind === 'stone' ? 0.28 : p.kind === 'log' ? 0.18 : 0.12;
          p.vel.x -= (1 + restitution) * vn * norm.x;
          p.vel.y -= (1 + restitution) * vn * norm.y;
          p.vel.z -= (1 + restitution) * vn * norm.z;
        }

        // Ground friction & slope rolling
        const friction = p.kind === 'stone' ? 0.72 : p.kind === 'log' ? 0.62 : 0.54;
        const hSpeed = Math.hypot(p.vel.x, p.vel.z);
        if (hSpeed > 0.001) {
          const decel = friction * 9.0 * dt;
          const nextHSpeed = Math.max(0, hSpeed - decel);
          p.vel.x *= nextHSpeed / hSpeed;
          p.vel.z *= nextHSpeed / hSpeed;
        } else {
          p.vel.x = 0;
          p.vel.z = 0;
        }

        // Slope gravity pull on steep slopes
        const slopeAngle = Math.acos(clamp(norm.y, -1, 1));
        if (slopeAngle > 0.38) {
          const nLen = Math.hypot(norm.x, norm.z) || 1;
          const slopeAccel = Math.sin(slopeAngle) * (p.kind === 'stone' ? 9.5 : 6.5);
          p.vel.x += (norm.x / nLen) * slopeAccel * dt;
          p.vel.z += (norm.z / nLen) * slopeAccel * dt;
        } else {
          p.vel.y = 0;
        }

        // Damp angular tumble on ground contact & roll with velocity
        const groundAngDamp = Math.exp(-4.8 * dt);
        p.angVelX = (p.angVelX ?? 0) * groundAngDamp + p.vel.z * 0.45 * dt;
        p.angVelZ = (p.angVelZ ?? 0) * groundAngDamp - p.vel.x * 0.45 * dt;

        const totalSpeed = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
        if (totalSpeed < 0.14 && Math.hypot(p.angVelX ?? 0, p.angVelZ ?? 0) < 0.18 && slopeAngle < 0.42) {
          p.vel.x = 0;
          p.vel.y = 0;
          p.vel.z = 0;
          p.angVelX = 0;
          p.angVelZ = 0;
          p.settled = true;
        }
      }
    }
  }

  private resolveHorizontalColliders(
    startX: number,
    startZ: number,
    footY: number,
    vel: Vec3,
    commit: (x: number, z: number) => void
  ): void {
    let cx = startX;
    let cz = startZ;
    const allGroups = [this.treeColliders, this.landmarkColliders, this.structureColliders];

    for (let pass = 0; pass < 2; pass++) {
      for (const list of allGroups) {
        for (let i = 0; i < list.length; i++) {
          const c = list[i];
          // Vertical overlap check
          if (footY + this.playerHeight < c.y - 0.15 || footY > c.y + c.height - 0.1) {
            continue;
          }
          const dx = cx - c.x;
          const dz = cz - c.z;
          const minDist = PLAYER_RADIUS + c.radius;
          const distSq = dx * dx + dz * dz;
          if (distSq < minDist * minDist) {
            const dist = Math.sqrt(distSq);
            const nx = dist > 1e-5 ? dx / dist : 1;
            const nz = dist > 1e-5 ? dz / dist : 0;
            cx = c.x + nx * minDist;
            cz = c.z + nz * minDist;

            // Cancel inward velocity component for smooth tangential slide
            const vn = vel.x * nx + vel.z * nz;
            if (vn < 0) {
              vel.x -= vn * nx;
              vel.z -= vn * nz;
            }
          }
        }
      }
    }

    commit(cx, cz);
  }

  private checkInsideAnyShelter(x: number, y: number, z: number): boolean {
    for (let i = 0; i < this.shelterVolumes.length; i++) {
      const sh = this.shelterVolumes[i];
      if (Math.abs(y - sh.y) > 2.4) continue;
      const dx = x - sh.x;
      const dz = z - sh.z;
      const cosR = Math.cos(sh.rotationY);
      const sinR = Math.sin(sh.rotationY);
      const lx = dx * cosR - dz * sinR;
      const lz = dx * sinR + dz * cosR;
      if (Math.abs(lx) <= 1.18 && Math.abs(lz) <= 1.18) {
        return true;
      }
    }
    return false;
  }

  private segmentIntersectsCylinder(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    cx: number,
    cy: number,
    cz: number,
    radius: number,
    height: number
  ): boolean {
    const vx = x1 - x0;
    const vz = z1 - z0;
    const wx = cx - x0;
    const wz = cz - z0;
    const lenSq = vx * vx + vz * vz;
    let t = 0;
    if (lenSq > 1e-6) {
      t = clamp((wx * vx + wz * vz) / lenSq, 0, 1);
    }
    const px = x0 + vx * t;
    const py = y0 + (y1 - y0) * t;
    const pz = z0 + vz * t;
    if (py < cy - 0.1 || py > cy + height) return false;
    const dx = px - cx;
    const dz = pz - cz;
    return dx * dx + dz * dz <= radius * radius;
  }

  private safeHeight(x: number, z: number): number {
    if (!this.terrain) return 0;
    const h = this.terrain.getHeight(x, z);
    return Number.isFinite(h) ? h : 0;
  }

  private safeNormal(x: number, z: number): Vec3 {
    if (!this.terrain) return { x: 0, y: 1, z: 0 };
    const n = this.terrain.getNormal(x, z);
    if (!n || !Number.isFinite(n.x) || !Number.isFinite(n.y) || !Number.isFinite(n.z)) {
      return { x: 0, y: 1, z: 0 };
    }
    const len = Math.hypot(n.x, n.y, n.z) || 1;
    return { x: n.x / len, y: n.y / len, z: n.z / len };
  }

  private sampleWaterLevel(x: number, z: number, groundY: number): number {
    if (this.terrain) {
      const reported = this.terrain.getWaterLevelAt(x, z);
      if (Number.isFinite(reported) && reported > -50) {
        return reported;
      }
    }
    // Fallback lake basin & creek elevation estimate
    const lx = (x - WORLD_CONFIG.LAKE_CENTER.x) / (WORLD_CONFIG.LAKE_RADIUS_X * 1.25);
    const lz = (z - WORLD_CONFIG.LAKE_CENTER.z) / (WORLD_CONFIG.LAKE_RADIUS_Z * 1.25);
    if (lx * lx + lz * lz <= 1.2 && groundY < WORLD_CONFIG.LAKE_LEVEL) {
      return WORLD_CONFIG.LAKE_LEVEL;
    }
    return -999;
  }

  private sampleWaterDepth(x: number, z: number, groundY: number, waterLevel: number): number {
    if (this.terrain) {
      const reportedDepth = this.terrain.getWaterDepth(x, z);
      if (Number.isFinite(reportedDepth) && reportedDepth > 0) {
        return reportedDepth;
      }
    }
    if (waterLevel > -50 && waterLevel > groundY) {
      return waterLevel - groundY;
    }
    return 0;
  }
}
