import * as THREE from 'three';
import type {
  GameSettings,
  PlacedStructure,
  PlayerTransform,
  SurfaceType,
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
  stuckSurface?: 'tree' | 'ground' | 'structure' | 'rock' | 'log' | 'water';
  stuckDir?: Vec3;
  retrievableId?: string;
}

export interface RetrievableArrow {
  id: string;
  arrowId: string;
  pos: Vec3;
  stuckDir: Vec3;
  surface: 'tree' | 'ground' | 'structure' | 'rock' | 'log';
  age: number;
  retrieved: boolean;
  onRetrieve?: () => void;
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
  landingImpact?: number;
}

interface CircularCollider {
  x: number;
  y: number;
  z: number;
  radius: number;
  height: number;
  source: 'tree' | 'landmark' | 'structure' | 'stump' | 'log' | 'prop';
  walkable: boolean;
}

interface CapsuleCollider {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  radius: number;
  source: 'log';
  walkable: boolean;
}

interface ShelterVolume {
  x: number;
  y: number;
  z: number;
  rotationY: number;
}

interface SupportSample {
  supportY: number;
  surface: SurfaceType;
  onObject: boolean;
}

interface CreekCurrentSample {
  inCreek: boolean;
  flowX: number;
  flowZ: number;
  strength: number;
  rapid: boolean;
  t: number;
}

const PLAYER_RADIUS = 0.34;
const STAND_HEIGHT = 1.78;
const STAND_EYE_HEIGHT = 1.62;
const CROUCH_HEIGHT = 1.18;
const CROUCH_EYE_HEIGHT = 1.03;
const SWIM_EYE_HEIGHT = 1.46;
const STEP_HEIGHT = 0.45; // Real vertical step-up onto stumps, felled logs, boulders & stone rings!

const MAX_WALKABLE_SLOPE = 0.88; // ~50.4 degrees (allows smooth Frostspire trail ascent)
const CLIFF_SLIDE_SLOPE = 0.98; // ~56.2 degrees (prevents accidental sliding on alpine ridges & summit rim)
const SUMMIT_CORE_PLATEAU_RADIUS = 6.4; // Stable flat summit plateau around (-64, -78), (-62.2, -76.2) & (-62, -74)
const SUMMIT_RIM_PROTECT_RADIUS = 9.2; // Gentle rim buffer around Frostspire Summit overlook
const ARROW_GRAVITY = 9.81;
const MAX_DYNAMIC_PROPS = 52;
const MAX_ARROWS = 36;
const MAX_RETRIEVABLE_ARROWS = 24;
const ARROW_STUCK_LIFETIME = 90.0; // 90s retrievable embedded arrows in trees & ground

// Mountain creek control spline (matches TerrainSystem CREEK_CONTROL_POINTS)
const CREEK_SPLINE_POINTS: ReadonlyArray<{ x: number; z: number; y: number }> = [
  { x: -28, z: -118, y: 13.4 },
  { x: -17, z: -104, y: 10.6 },
  { x: -23, z: -89, y: 8.1 },
  { x: -12, z: -73, y: 5.5 },
  { x: -15, z: -57, y: 3.2 },
  { x: -5, z: -45, y: 1.35 },
  { x: WORLD_CONFIG.CREEK_END.x, z: WORLD_CONFIG.CREEK_END.z, y: WORLD_CONFIG.LAKE_LEVEL },
];

const SURVEYOR_CAMP_CENTER = { x: 34.0, y: 3.55, z: -38.0 };
const SURVEYOR_TARP_CENTER = { x: 34.3, y: 3.55, z: -39.4 };
const SURVEYOR_SHELTER_RADIUS = 3.6;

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
  public retrievableArrows: RetrievableArrow[] = [];
  public dynamicProps: DynamicPropBody[] = [];
  public lastFallDamage = 0;
  public lastHurtFlashIntensity = 0;
  public lastFallWasDeepWater = false;
  public inMountainCreek = false;
  public onSummitPlateau = false;

  // Integration callbacks for audio, UI flash & survival arrow recovery
  public onFallDamage: ((damage: number) => void) | null = null;
  public onArrowHit:
    | ((surface: 'tree' | 'ground' | 'structure' | 'water' | 'wood' | 'flesh', pos: Vec3, arrowId: string) => void)
    | null = null;
  public onArrowHitSound:
    | ((kind: 'wood' | 'flesh' | 'water', pos: Vec3, arrowId: string) => void)
    | null = null;
  public onArrowRetrieved: ((arrow: RetrievableArrow) => void) | null = null;

  private terrain: ITerrainSystem | null = null;
  private landmarkColliders: CircularCollider[] = [];
  private initialTreeColliders: CircularCollider[] = [];
  private treeColliders: CircularCollider[] = [];
  private structureColliders: CircularCollider[] = [];
  private stumpColliders: CircularCollider[] = [];
  private logCapsuleColliders: CapsuleCollider[] = [];
  private propColliders: CircularCollider[] = [];
  private wildlifeColliders: CircularCollider[] = [];
  private shelterVolumes: ShelterVolume[] = [];
  private trackedStandingTrees = new Map<string, { x: number; z: number }>();
  private summitCenters: Array<{ x: number; y: number; z: number }> = [
    { x: -64, y: 34.0, z: -78 },
    { x: -62.2, y: 34.0, z: -76.2 },
    { x: -62.0, y: 34.0, z: -74.0 },
  ];

  private verticalVel = 0;
  private currentEyeHeight = STAND_EYE_HEIGHT;
  private playerHeight = STAND_HEIGHT;
  private prevJumpDown = false;
  private wasSwimming = false;
  private onWalkableSurface = false;

  // Biomechanical camera & spring-damper dynamics
  private simTime = 0;
  private prevYaw: number = WORLD_CONFIG.SPAWN_YAW;
  private yawTurnVelocity = 0;
  private bobAmplitude = 0;
  private landingDip = 0;
  private landingDipVel = 0;
  private landingPitchKick = 0;
  private currentFov = 68;
  private lastDt = 1 / 60;
  private photoActive = false;
  private wasPhotoActive = false;
  private exitPhotoGraceTimer = 0;
  private currentSettings: GameSettings | null = null;
  private currentVitals: SurvivalVitals | null = null;

  private arrowSeq = 1;
  private retrievableSeq = 1;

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
    extraLandmarkColliders?: Array<{ x: number; z: number; radius: number; height?: number }>
  ): void {
    this.terrain = terrain;
    this.arrows = [];
    this.retrievableArrows = [];
    this.dynamicProps = [];
    this.trackedStandingTrees.clear();
    this.treeColliders = [];
    this.stumpColliders = [];
    this.logCapsuleColliders = [];
    this.propColliders = [];
    this.structureColliders = [];
    this.shelterVolumes = [];

    // Populate standing tree trunk colliders
    for (const t of trees) {
      if (t.state === 'standing') {
        this.addTreeCollider(t.x, t.y, t.z, Math.max(0.32, t.radius * 0.85), t.height);
        this.trackedStandingTrees.set(t.id, { x: t.x, z: t.z });
      }
    }

    // Populate landmark stone/monolith/boulder colliders
    this.landmarkColliders = [];
    if (extraLandmarkColliders && extraLandmarkColliders.length > 0) {
      this.addLandmarkColliders(extraLandmarkColliders, terrain);
    } else {
      // Default trail cairn (walkable stacked stone) + Standing Stones monoliths + Frostspire Beacon altar
      const cairnY = this.safeHeight(-18.5, 35.5);
      this.landmarkColliders.push({
        x: -18.5,
        y: cairnY,
        z: 35.5,
        radius: 0.62,
        height: 1.05,
        source: 'landmark',
        walkable: true,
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
          radius: 0.72,
          height: 3.4,
          source: 'landmark',
          walkable: false,
        });
      }

      const summitY = this.safeHeight(-64, -78);
      this.landmarkColliders.push({
        x: -64,
        y: summitY,
        z: -78,
        radius: 1.25,
        height: 0.92,
        source: 'landmark',
        walkable: true,
      });
    }

    // Track Frostspire Summit center(s) so the entire viewing ledge around (-64, -78), (-62.2, -76.2) & (-62..-63, -74..-73) is always rock-steady
    this.summitCenters = [
      { x: -64, y: 34.0, z: -78 },
      { x: -62.2, y: 34.0, z: -76.2 },
      { x: -62.0, y: 34.0, z: -74.0 },
    ];
    if (extraLandmarkColliders && extraLandmarkColliders.length > 0) {
      for (const lc of extraLandmarkColliders) {
        if (Math.hypot(lc.x - (-64), lc.z - (-78)) < 12.0) {
          this.summitCenters.push({ x: lc.x, y: this.safeHeight(lc.x, lc.z), z: lc.z });
          break;
        }
      }
    }

    // Snapshot initial standing tree colliders so clearFelledColliders() cleanly restores trees on expedition reset!
    this.initialTreeColliders = this.treeColliders.map((c) => ({ ...c }));

    this.syncStructureColliders(structures);
    this.setSpawn(WORLD_CONFIG.SPAWN_POS.x, WORLD_CONFIG.SPAWN_POS.z, WORLD_CONFIG.SPAWN_YAW);
  }

  /**
   * Register or update a Frostspire Summit plateau anchor (always keeps (-64, -78), (-62.2, -76.2) & (-62, -74) stable too!).
   */
  public setSummitCenter(x: number, z: number, y?: number): void {
    const sy = typeof y === 'number' && Number.isFinite(y) ? y : this.safeHeight(x, z);
    const existing = this.summitCenters.find((c) => Math.hypot(c.x - x, c.z - z) < 1.5);
    if (existing) {
      existing.x = x;
      existing.y = sy;
      existing.z = z;
    } else {
      this.summitCenters.push({ x, y: sy, z });
    }
  }

  /**
   * True when standing proudly on the flat Frostspire Summit plateau & viewing ledge around (-63..-61, -76..-73) & (-64, -78).
   */
  public isOnSummitPlateau(x: number, z: number): boolean {
    // Explicit Frostspire Summit viewing ledge bounds so admiring Mirrorwater Tarn from (-63..-61, -76..-73) NEVER cliff-slides!
    if (x >= -66.5 && x <= -59.5 && z >= -79.5 && z <= -72.0) {
      return true;
    }
    for (const c of this.summitCenters) {
      if (Math.hypot(x - c.x, z - c.z) <= SUMMIT_CORE_PLATEAU_RADIUS) {
        return true;
      }
    }
    return false;
  }

  private isOnSummitRim(x: number, z: number): boolean {
    for (const c of this.summitCenters) {
      if (Math.hypot(x - c.x, z - c.z) <= SUMMIT_RIM_PROTECT_RADIUS) {
        return true;
      }
    }
    return false;
  }

  public setSpawn(x: number, z: number, yaw: number): void {
    this.setTeleportedSafe(x, z, yaw);
    this.state.pitch = -0.05;
  }

  /**
   * Cleanly teleport player to (x, z) and guarantee zero residual fall velocity, landing impact,
   * swimming/wading state, or shelter state! Preserves yaw if omitted.
   */
  public setTeleportedSafe(x: number, z: number, yaw?: number): void {
    let safeX = Number.isFinite(x) ? x : WORLD_CONFIG.SPAWN_POS.x;
    let safeZ = Number.isFinite(z) ? z : WORLD_CONFIG.SPAWN_POS.z;
    const bound = WORLD_CONFIG.HALF_SIZE - 5;
    safeX = clamp(safeX, -bound, bound);
    safeZ = clamp(safeZ, -bound, bound);

    // Gently nudge out if teleported directly inside a tall non-walkable obstacle
    for (let pass = 0; pass < 2; pass++) {
      for (const list of [this.landmarkColliders, this.treeColliders, this.structureColliders, this.wildlifeColliders]) {
        for (let i = 0; i < list.length; i++) {
          const c = list[i];
          if (c.walkable) continue;
          const dx = safeX - c.x;
          const dz = safeZ - c.z;
          const minD = PLAYER_RADIUS + c.radius + 0.05;
          const dSq = dx * dx + dz * dz;
          if (dSq < minD * minD) {
            const d = Math.sqrt(dSq);
            const nx = d > 1e-5 ? dx / d : 1;
            const nz = d > 1e-5 ? dz / d : 0;
            safeX = c.x + nx * minD;
            safeZ = c.z + nz * minD;
          }
        }
      }
    }

    const y = this.safeHeight(safeX, safeZ);
    const nextYaw = typeof yaw === 'number' && Number.isFinite(yaw) ? yaw : this.state.yaw;

    this.state.position = { x: safeX, y, z: safeZ };
    this.state.velocity = { x: 0, y: 0, z: 0 };
    this.state.yaw = nextYaw;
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
    this.onWalkableSurface = false;
    this.inMountainCreek = false;
    this.onSummitPlateau = this.isOnSummitPlateau(safeX, safeZ);
    this.prevJumpDown = false;
    this.prevYaw = nextYaw;
    this.yawTurnVelocity = 0;
    this.currentEyeHeight = STAND_EYE_HEIGHT;
    this.playerHeight = STAND_HEIGHT;
    this.bobAmplitude = 0;
    this.landingDip = 0;
    this.landingDipVel = 0;
    this.landingPitchKick = 0;
    this.lastFallDamage = 0;
    this.lastHurtFlashIntensity = 0;
    this.lastFallWasDeepWater = false;
    this.exitPhotoGraceTimer = 0;
    this.wasPhotoActive = this.photoActive;
  }

  public addLandmarkColliders(
    colliders: Array<{ x: number; z: number; radius: number; height?: number }>,
    terrain?: ITerrainSystem
  ): void {
    if (terrain) this.terrain = terrain;
    for (const c of colliders) {
      const y = this.safeHeight(c.x, c.z);
      const r = Math.max(0.28, c.radius);
      const suppliedH = typeof c.height === 'number' && Number.isFinite(c.height) ? c.height : undefined;
      // Low mossy boulders, stumps, and fallen logs (< 1.25m) become walkable & jumpable!
      const isTallMonolith = suppliedH !== undefined ? suppliedH >= 1.9 : r >= 1.15;
      const h = suppliedH !== undefined ? Math.max(0.32, suppliedH) : isTallMonolith ? 2.8 : clamp(r * 0.72, 0.36, 0.92);
      const walkable = h <= 1.25;
      this.landmarkColliders.push({
        x: c.x,
        y,
        z: c.z,
        radius: r,
        height: h,
        source: 'landmark',
        walkable,
      });
    }
  }

  public updateLook(dx: number, dy: number, sensitivity: number): void {
    const scale = 0.0021 * clamp(sensitivity, 0.2, 3.5);
    this.state.yaw -= dx * scale;
    if (this.state.yaw > Math.PI * 4 || this.state.yaw < -Math.PI * 4) {
      this.state.yaw = ((this.state.yaw + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
    }
    this.state.pitch = clamp(this.state.pitch - dy * scale, -Math.PI * 0.465, Math.PI * 0.465);
  }

  public addTreeCollider(x: number, y: number, z: number, radius: number, height: number): void {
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
      walkable: false,
    });
  }

  /**
   * Solid, walkable stump collider left behind after felling a tree!
   * Automatically removes any standing trunk collider at (x, z) so the old trunk never lingers as an invisible wall,
   * and lets the player step or jump directly onto the stump!
   */
  public addFelledTreeCollider(
    x: number,
    y: number,
    z: number,
    radius = 0.44,
    height = 0.44
  ): void {
    this.removeTreeCollider(x, z);
    const groundY = Number.isFinite(y) ? y : this.safeHeight(x, z);
    const r = clamp(radius, 0.26, 1.15);
    const h = clamp(height, 0.26, 1.15);
    for (const c of this.stumpColliders) {
      if (Math.hypot(c.x - x, c.z - z) < 0.55) {
        c.y = groundY;
        c.radius = r;
        c.height = h;
        c.walkable = true;
        return;
      }
    }
    if (this.stumpColliders.length >= 48) {
      this.stumpColliders.shift();
    }
    this.stumpColliders.push({
      x,
      y: groundY,
      z,
      radius: r,
      height: h,
      source: 'stump',
      walkable: true,
    });
  }

  /**
   * Solid, walkable capsule log collider along a fallen tree trunk or forest dead log!
   * Supports either oriented trunk parameters `(x, y, z, radius, length, angleY, endPos?)`
   * or explicit start/end endpoints `(startPos: Vec3, endPos: Vec3, radius?: number)`.
   */
  public addLogCollider(
    xOrStart: number | Vec3,
    yOrEnd: number | Vec3,
    zOrRadius?: number,
    radius = 0.28,
    length = 4.0,
    angleY = 0,
    endPos?: Vec3
  ): void {
    let ax: number;
    let ay: number;
    let az: number;
    let bx: number;
    let by: number;
    let bz: number;
    let r: number;

    if (typeof xOrStart === 'object' && typeof yOrEnd === 'object') {
      ax = xOrStart.x;
      ay = Number.isFinite(xOrStart.y) ? xOrStart.y : this.safeHeight(ax, xOrStart.z);
      az = xOrStart.z;
      bx = yOrEnd.x;
      by = Number.isFinite(yOrEnd.y) ? yOrEnd.y : this.safeHeight(bx, yOrEnd.z);
      bz = yOrEnd.z;
      r = clamp(typeof zOrRadius === 'number' ? zOrRadius : 0.28, 0.16, 0.85);
    } else {
      const x = xOrStart as number;
      const y = yOrEnd as number;
      const z = typeof zOrRadius === 'number' ? zOrRadius : 0;
      r = clamp(radius, 0.16, 0.85);

      if (endPos) {
        ax = x;
        az = z;
        bx = endPos.x;
        bz = endPos.z;
      } else {
        const halfL = clamp(length, 0.8, 15.0) * 0.5;
        const dx = Math.cos(angleY) * halfL;
        const dz = -Math.sin(angleY) * halfL;
        ax = x - dx;
        az = z - dz;
        bx = x + dx;
        bz = z + dz;
      }

      const halfExtent = r * 0.78;
      ay = Number.isFinite(y) ? Math.max(this.safeHeight(ax, az) + halfExtent * 0.45, y) : this.safeHeight(ax, az) + halfExtent;
      by =
        endPos && Number.isFinite(endPos.y)
          ? Math.max(this.safeHeight(bx, bz) + halfExtent * 0.45, endPos.y)
          : this.safeHeight(bx, bz) + halfExtent;
    }

    if (this.logCapsuleColliders.length >= 44) {
      this.logCapsuleColliders.shift();
    }
    this.logCapsuleColliders.push({
      ax,
      ay,
      az,
      bx,
      by,
      bz,
      radius: r,
      source: 'log',
      walkable: true,
    });
  }

  /**
   * Clear stump, felled log, dynamic prop, wildlife & arrow colliders (used on full expedition reset).
   * Also restores standing tree trunk colliders so reset leaves ZERO invisible stump/log walls
   * while keeping re-grown forest trunks solid!
   */
  public clearFelledColliders(trees?: TreeInstance[]): void {
    this.stumpColliders.length = 0;
    this.logCapsuleColliders.length = 0;
    this.propColliders.length = 0;
    this.dynamicProps.length = 0;
    this.arrows.length = 0;
    this.retrievableArrows.length = 0;
    this.wildlifeColliders.length = 0;

    if (trees && trees.length > 0) {
      this.treeColliders.length = 0;
      this.trackedStandingTrees.clear();
      for (const t of trees) {
        if (t.state === 'standing') {
          this.addTreeCollider(t.x, t.y, t.z, Math.max(0.32, t.radius * 0.85), t.height);
          this.trackedStandingTrees.set(t.id, { x: t.x, z: t.z });
        }
      }
    } else if (this.initialTreeColliders.length > 0) {
      for (const orig of this.initialTreeColliders) {
        const exists = this.treeColliders.some((c) => Math.hypot(c.x - orig.x, c.z - orig.z) < 0.45);
        if (!exists) {
          this.treeColliders.push({ ...orig });
        }
      }
    }
  }

  /**
   * Solid wildlife colliders (grazing & downed deer) so player cannot walk straight through deer bodies.
   * Accepts either WildlifeEntity[] directly OR pre-shaped colliders from VfxAndWildlifeSystem.getWildlifeColliders().
   */
  public setWildlifeColliders(
    entities: Array<{
      x: number;
      y: number;
      z: number;
      radius?: number;
      height?: number;
      species?: string;
      state?: string;
      harvested?: boolean;
    }>
  ): void {
    this.wildlifeColliders.length = 0;
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (!e || e.harvested || e.state === 'harvested') continue;
      if (e.species && e.species !== 'deer') continue;
      const isDead = e.state === 'dead';
      const radius = typeof e.radius === 'number' && Number.isFinite(e.radius)
        ? clamp(e.radius, 0.35, 1.1)
        : isDead
          ? 0.58
          : 0.54;
      const height = typeof e.height === 'number' && Number.isFinite(e.height)
        ? clamp(e.height, 0.35, 1.8)
        : isDead
          ? 0.45
          : 1.42;
      this.wildlifeColliders.push({
        x: e.x,
        y: Number.isFinite(e.y) ? e.y : this.safeHeight(e.x, e.z),
        z: e.z,
        radius,
        height,
        source: 'prop',
        walkable: isDead,
      });
    }
  }

  /**
   * Solid, walkable boulder / stump / prop collider for forest & landmark rocks.
   */
  public addPropCollider(x: number, y: number, z: number, radius: number, height = 0.55): void {
    const groundY = Number.isFinite(y) ? y : this.safeHeight(x, z);
    if (this.propColliders.length >= 64) {
      this.propColliders.shift();
    }
    this.propColliders.push({
      x,
      y: groundY,
      z,
      radius: Math.max(0.25, radius),
      height: clamp(height, 0.24, 1.4),
      source: 'prop',
      walkable: height <= 1.3,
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
            walkable: false,
          });
        }
      } else if (s.type === 'cairn') {
        this.structureColliders.push({
          x: s.x,
          y: s.y,
          z: s.z,
          radius: 0.62,
          height: 1.12,
          source: 'structure',
          walkable: true, // Can jump onto a stacked trail cairn!
        });
      } else if (s.type === 'campfire') {
        this.structureColliders.push({
          x: s.x,
          y: s.y,
          z: s.z,
          radius: 0.56,
          height: 0.34,
          source: 'structure',
          walkable: true, // Low stone fire ring is 0.34m -> walkable & step-up friendly!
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
  ): PhysicsStepEvents {
    const clampedDt = clamp(dt, 0.0005, 0.05);
    this.lastDt = clampedDt;
    this.simTime += clampedDt;
    this.photoActive = photoActive;
    this.currentSettings = settings;
    this.currentVitals = vitals;

    const events: PhysicsStepEvents = {
      landed: false,
      jumped: false,
      stepped: false,
      swimSplash: false,
    };

    const pos = this.state.position;
    const vel = this.state.velocity;

    // =========================================================================
    // PHOTO MODE FREE-CAMERA FLIGHT — 100% CLEAN, ZERO GRAVITY / CLIFF-SLIDE / TERRAIN-SNAPPING / BUOYANCY CONFLICT!
    // GameEngine owns clean vertical free-flight & underwater diving (pos.y) when photoActive === true,
    // while PhysicsController handles smooth horizontal WASD motion without ever fighting pos.y or forcing swimming=false!
    // =========================================================================
    if (photoActive) {
      this.photoActive = true;
      this.wasPhotoActive = true;
      this.exitPhotoGraceTimer = 0;

      this.state.sprinting = false;
      this.state.crouching = false;
      this.state.grounded = false;
      this.onWalkableSurface = false;
      this.onSummitPlateau = false;
      this.inMountainCreek = false;
      this.state.inShelter = false;
      this.verticalVel = 0;
      vel.y = 0;
      this.state.landingImpact = 0;
      this.state.lean = 0;
      this.bobAmplitude = 0;
      this.landingDip = 0;
      this.landingDipVel = 0;
      this.landingPitchKick = 0;

      const yaw = this.state.yaw;
      const fwdX = -Math.sin(yaw);
      const fwdZ = -Math.cos(yaw);
      const rightX = Math.cos(yaw);
      const rightZ = Math.sin(yaw);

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

      const flySpeed = input.sprint ? 11.0 : 5.4;
      const targetVx = dirX * flySpeed * moveMag;
      const targetVz = dirZ * flySpeed * moveMag;
      vel.x = damp(vel.x, targetVx, 9.5, clampedDt);
      vel.z = damp(vel.z, targetVz, 9.5, clampedDt);

      // Horizontal free-roam only: DO NOT modify pos.y, DO NOT clamp to terrainY, DO NOT force buoyancy/swimming!
      const nextX = clamp(pos.x + vel.x * clampedDt, -(WORLD_CONFIG.HALF_SIZE + 55), WORLD_CONFIG.HALF_SIZE + 55);
      const nextZ = clamp(pos.z + vel.z * clampedDt, -(WORLD_CONFIG.HALF_SIZE + 55), WORLD_CONFIG.HALF_SIZE + 55);
      pos.x = nextX;
      pos.z = nextZ;
      this.state.speed = Math.hypot(vel.x, vel.z);
      this.currentEyeHeight = STAND_EYE_HEIGHT;
      this.playerHeight = STAND_HEIGHT;
      this.prevJumpDown = input.jump;

      // Continue arrow & prop updates quietly without camera interference
      this.updateArrows(clampedDt);
      this.updateDynamicProps(clampedDt);
      return events;
    }

    // Graceful transition out of Photo Mode -> zero phantom fall damage near ground!
    if (this.wasPhotoActive) {
      this.wasPhotoActive = false;
      this.verticalVel = 0;
      vel.y = 0;
      this.exitPhotoGraceTimer = 1.25;
      const gY = this.safeHeight(pos.x, pos.z);
      if (pos.y - gY <= 2.4) {
        pos.y = gY;
        this.state.grounded = true;
      } else {
        this.state.grounded = false;
      }
    }
    if (this.exitPhotoGraceTimer > 0) {
      this.exitPhotoGraceTimer = Math.max(0, this.exitPhotoGraceTimer - clampedDt);
    }

    // Ground & water queries at current position
    const groundY = this.safeHeight(pos.x, pos.z);
    const waterLevel = this.sampleWaterLevel(pos.x, pos.z, groundY);
    const waterDepth = this.sampleWaterDepth(pos.x, pos.z, groundY, waterLevel);
    const hasWater = waterLevel > -50;

    // Frostspire Summit plateau stability check around (-64, -78)
    const onSummitPlateau = this.isOnSummitPlateau(pos.x, pos.z);
    const onSummitRim = this.isOnSummitRim(pos.x, pos.z);
    this.onSummitPlateau = onSummitPlateau;

    // Mountain creek current sampling
    const creekFlow = this.sampleCreekCurrent(pos.x, pos.z);
    this.inMountainCreek = creekFlow.inCreek && waterDepth > 0.03;

    // Crouching & eye height smoothing
    const wantCrouch = input.crouch && !this.state.swimming && !photoActive;
    this.state.crouching = wantCrouch;
    const targetHeight = this.state.swimming ? 1.65 : wantCrouch ? CROUCH_HEIGHT : STAND_HEIGHT;
    const targetEye = this.state.swimming ? SWIM_EYE_HEIGHT : wantCrouch ? CROUCH_EYE_HEIGHT : STAND_EYE_HEIGHT;
    this.playerHeight = damp(this.playerHeight, targetHeight, 12, clampedDt);
    this.currentEyeHeight = damp(this.currentEyeHeight, targetEye, 12, clampedDt);

    // Determine wading and swimming states (strictly distinguish shallow <=0.85m vs deep lake plunge!)
    const wasSwimming = this.state.swimming;
    if (hasWater && waterDepth > 1.05 && pos.y < waterLevel - 0.45) {
      this.state.swimming = true;
      this.state.grounded = false;
    } else if (hasWater && waterDepth > 1.28 && pos.y < waterLevel - 0.72) {
      this.state.swimming = true;
      this.state.grounded = false;
    } else if (this.state.swimming && (!hasWater || waterDepth < 0.92 || pos.y > waterLevel - 0.12)) {
      this.state.swimming = false;
    }

    if (!wasSwimming && this.state.swimming) {
      events.swimSplash = true;
      this.landingDip = -0.18;
      this.landingDipVel = -0.45;
    }
    this.wasSwimming = this.state.swimming;

    // Only grounded surface wading sets wading=true (NOT airborne falling into shallow water!)
    this.state.wading =
      this.state.grounded &&
      !this.state.swimming &&
      hasWater &&
      waterDepth > 0.22 &&
      pos.y < waterLevel - 0.03;

    // Desired horizontal movement direction from yaw + forward/right input
    const yaw = this.state.yaw;
    const fwdX = -Math.sin(yaw);
    const fwdZ = -Math.cos(yaw);
    const rightX = Math.cos(yaw);
    const rightZ = Math.sin(yaw);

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
      this.onWalkableSurface = false;
      const diveHeld = Boolean(input.dive || input.crouch);
      const canFastSwim = input.sprint && !diveHeld && !(vitals?.exhausted);
      this.state.sprinting = canFastSwim && moveMag > 0.2 && !photoActive;

      const swimSpeed = photoActive ? 1.8 : (canFastSwim ? 3.8 : 2.85) * vitalsMod;
      const pitchSwimBoost =
        Math.sin(this.state.pitch) * moveForward * 1.55 * (diveHeld || pos.y < waterLevel - 1.25 ? 1 : 0.25);
      let targetVx = dirX * swimSpeed * moveMag;
      let targetVz = dirZ * swimSpeed * moveMag;
      if (creekFlow.inCreek) {
        targetVx += creekFlow.flowX * creekFlow.strength * 0.55;
        targetVz += creekFlow.flowZ * creekFlow.strength * 0.55;
      }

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
      const supportHere = this.sampleSupportHeight(
        pos.x,
        pos.z,
        pos.y,
        groundY,
        this.state.grounded
      );
      const surface: SurfaceType = supportHere.onObject
        ? supportHere.surface
        : this.terrain
          ? this.terrain.getSurfaceType(pos.x, pos.z)
          : 'grass';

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

      let traction = 1.0;
      if (surface === 'snow') traction = 0.78;
      else if (surface === 'gravel') traction = 0.85;
      else if (surface === 'rock') traction = 1.02;
      else if (surface === 'wood') traction = 0.96;
      if (this.state.wading) traction *= 0.68;

      let desiredVx = dirX * targetSpeed * moveMag;
      let desiredVz = dirZ * targetSpeed * moveMag;

      // Subtle mountain creek downstream current push while wading in the creek!
      if (creekFlow.inCreek && !photoActive) {
        desiredVx += creekFlow.flowX * creekFlow.strength * 0.72;
        desiredVz += creekFlow.flowZ * creekFlow.strength * 0.72;
      }

      // Sample terrain normal for slope limiting & cliff sliding
      const normal = this.safeNormal(pos.x, pos.z);
      const slopeAngle = Math.acos(clamp(normal.y, -1, 1));
      const nHorizLen = Math.hypot(normal.x, normal.z);
      const uphillX = nHorizLen > 1e-4 ? normal.x / nHorizLen : 0;
      const uphillZ = nHorizLen > 1e-4 ? normal.z / nHorizLen : 0;

      if (
        !onSummitPlateau &&
        slopeAngle > MAX_WALKABLE_SLOPE &&
        this.state.grounded &&
        !supportHere.onObject &&
        nHorizLen > 1e-4
      ) {
        const intoUphill = desiredVx * (-uphillX) + desiredVz * (-uphillZ);
        if (intoUphill > 0) {
          desiredVx += uphillX * intoUphill * 1.08;
          desiredVz += uphillZ * intoUphill * 1.08;
        }
      }

      if (this.state.grounded) {
        if (moveMag > 0.01 || creekFlow.inCreek) {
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

        if (
          !onSummitPlateau &&
          !onSummitRim &&
          slopeAngle > CLIFF_SLIDE_SLOPE &&
          !supportHere.onObject &&
          nHorizLen > 1e-4
        ) {
          const slideForce = (slopeAngle - CLIFF_SLIDE_SLOPE) * 32.0;
          vel.x += uphillX * slideForce * clampedDt * 2.4;
          vel.z += uphillZ * slideForce * clampedDt * 2.4;
        }

        const jumpPressed = input.jump && !this.prevJumpDown;
        if (jumpPressed && !(vitals?.exhausted) && !photoActive) {
          this.verticalVel = this.state.wading ? 3.0 : 5.55;
          this.state.grounded = false;
          this.onWalkableSurface = false;
          events.jumped = true;
          this.landingDipVel = Math.max(this.landingDipVel, 0.9);
        } else {
          this.verticalVel = 0;
        }
      } else {
        if (moveMag > 0.01) {
          const airAccel = 5.8;
          vel.x += (desiredVx - vel.x) * clamp(airAccel * clampedDt, 0, 1);
          vel.z += (desiredVz - vel.z) * clamp(airAccel * clampedDt, 0, 1);
        }
        if (creekFlow.inCreek && !photoActive) {
          vel.x += creekFlow.flowX * creekFlow.strength * 1.1 * clampedDt;
          vel.z += creekFlow.flowZ * creekFlow.strength * 1.1 * clampedDt;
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

      // Horizontal collider resolution WITH real vertical step-up awareness!
      this.resolveHorizontalColliders(nextX, nextZ, pos.y, vel, this.state.grounded, (rx, rz) => {
        nextX = rx;
        nextZ = rz;
      });

      const nextTerrainY = this.safeHeight(nextX, nextZ);
      const nextWaterLevel = this.sampleWaterLevel(nextX, nextZ, nextTerrainY);
      const nextWaterDepth = this.sampleWaterDepth(nextX, nextZ, nextTerrainY, nextWaterLevel);
      const nextOnSummitPlateau = this.isOnSummitPlateau(nextX, nextZ);
      const nextOnSummitRim = this.isOnSummitRim(nextX, nextZ);
      this.onSummitPlateau = nextOnSummitPlateau;

      // Sample real vertical support surface (terrain + stumps + felled logs + boulders + settled logs + shelter mat!)
      const supportNext = this.sampleSupportHeight(
        nextX,
        nextZ,
        pos.y,
        nextTerrainY,
        this.state.grounded,
        nextOnSummitPlateau
      );
      const nextGroundY = supportNext.supportY;
      const wasOnObject = this.onWalkableSurface;

      let nextY = pos.y;
      if (this.state.grounded) {
        const heightDelta = nextGroundY - pos.y;
        const nextNorm = this.safeNormal(nextX, nextZ);
        const nextSlope = Math.acos(clamp(nextNorm.y, -1, 1));
        const onTerrainSteepDrop =
          !supportNext.onObject &&
          !nextOnSummitPlateau &&
          !nextOnSummitRim &&
          nextSlope > CLIFF_SLIDE_SLOPE + 0.12;
        const maxDropDelta = nextOnSummitPlateau ? -0.78 : -0.36;

        if (heightDelta < maxDropDelta || onTerrainSteepDrop) {
          // Stepped off a boulder, log, or sharp ledge -> enter airborne fall
          this.state.grounded = false;
          this.onWalkableSurface = false;
          this.verticalVel = Math.min(0, heightDelta / Math.max(clampedDt, 0.001));
          nextY = Math.max(nextGroundY, pos.y + this.verticalVel * clampedDt);
        } else {
          // Smooth step-up or grounded surface hugging (onto boulders, felled logs, stumps, summit plateau, terrain!)
          if (wasOnObject && !supportNext.onObject && pos.y - nextGroundY > 0.14) {
            // Subtle knee compression stepping down off a log or boulder
            this.landingDipVel -= clamp((pos.y - nextGroundY) * 0.9, 0.08, 0.26);
          }
          nextY = nextGroundY;
          this.verticalVel = 0;
          this.onWalkableSurface = supportNext.onObject;
        }
      } else {
        nextY += this.verticalVel * clampedDt;

        // Prevent jumping head through low shelter A-frame roof
        if (this.verticalVel > 0) {
          const roofCeiling = this.sampleShelterRoofCeiling(nextX, nextZ, pos.y);
          if (roofCeiling !== null && nextY + this.playerHeight > roofCeiling - 0.08) {
            nextY = Math.min(nextY, roofCeiling - this.playerHeight - 0.08);
            this.verticalVel = Math.min(0, this.verticalVel);
          }
        }

        // Check landing on terrain OR any walkable collider (felled log, stump, boulder, cairn, shelter mat)!
        const canLandOnSupport =
          supportNext.supportY <= pos.y + 0.09 && nextY <= supportNext.supportY;
        if (canLandOnSupport) {
          const impactSpeed = Math.max(0, -this.verticalVel);
          // SHALLOW-WATER FALL DAMAGE FIX: ONLY cushion cliff fall damage when plunging into genuinely deep water (> 0.85m)!
          // Jumping off a cliff into 0.2m shallow water MUST still cause full fall damage!
          const deepWaterCushion = nextWaterLevel > -50 && nextWaterDepth > 0.85;
          this.lastFallWasDeepWater = deepWaterCushion;
          const shallowWaterImpact =
            nextWaterLevel > -50 && nextWaterDepth > 0.05 && nextWaterDepth <= 0.85;
          const effectiveImpactSpeed = shallowWaterImpact ? impactSpeed * 0.96 : impactSpeed;

          nextY = supportNext.supportY;
          this.verticalVel = 0;
          this.state.grounded = true;
          this.onWalkableSurface = supportNext.onObject;
          events.landed = true;

          if (deepWaterCushion) {
            // Deep lake plunge (>0.85m depth): cushion fall safely!
            const splashDip = clamp((impactSpeed - 1.8) * 0.028, 0.05, 0.34);
            this.landingDipVel -= splashDip * 3.8;
            this.landingPitchKick -= clamp((impactSpeed - 1.5) * 0.007, 0.01, 0.06);
            this.state.landingImpact = clamp(impactSpeed / 14.0, 0.15, 0.65);
            if (impactSpeed > 3.0) {
              events.landingImpact = this.state.landingImpact;
            }
          } else {
            const dipStrength = clamp((effectiveImpactSpeed - 1.8) * 0.045, 0.04, 0.52);
            this.landingDipVel -= dipStrength * 4.5;
            this.landingPitchKick -= clamp((effectiveImpactSpeed - 1.5) * 0.012, 0.01, 0.11);
            this.state.landingImpact = clamp(effectiveImpactSpeed / 10.8, 0.15, 1.0);
            if (effectiveImpactSpeed > 3.0) {
              events.landingImpact = this.state.landingImpact;
            }

            // Hard cliff fall damage on dry ground AND shallow water (<= 0.85m depth)!
            const dmgThreshold = shallowWaterImpact ? 10.6 : 11.2;
            if (!photoActive && this.exitPhotoGraceTimer <= 0 && effectiveImpactSpeed > dmgThreshold) {
              const dmg = clamp((effectiveImpactSpeed - 10.4) * 9.8, 6, 100);
              this.lastFallDamage = dmg;
              this.lastHurtFlashIntensity = clamp(dmg / 45, 0.3, 1.0);
              this.state.landingImpact = clamp(effectiveImpactSpeed / 9.5, 0.55, 1.0);
              events.fallDamage = dmg;
              events.landingImpact = this.state.landingImpact;
              if (vitals) {
                vitals.health = Math.max(0, vitals.health - dmg);
              }
              if (this.onFallDamage) {
                this.onFallDamage(dmg);
              }
            }
          }
        }
      }

      pos.x = nextX;
      pos.y = nextY;
      pos.z = nextZ;
      vel.y = this.verticalVel;

      if (nextWaterLevel > -50 && nextWaterDepth > 1.05 && pos.y < nextWaterLevel - 0.45) {
        this.state.swimming = true;
        this.state.wading = false;
        this.state.grounded = false;
        this.onWalkableSurface = false;
        if (!wasSwimming) {
          events.swimSplash = true;
          this.landingDip = -0.18;
          this.landingDipVel = -0.45;
        }
      }
    }

    this.prevJumpDown = input.jump;

    // Shelter interior check (built lean-to shelters + Abandoned Surveyor Camp tarp ruin!)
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

    // Biomechanical strafe + sharp-turn banking lean
    let dyaw = this.state.yaw - this.prevYaw;
    if (dyaw > Math.PI) dyaw -= Math.PI * 2;
    if (dyaw < -Math.PI) dyaw += Math.PI * 2;
    this.prevYaw = this.state.yaw;
    const instantYawRate = dyaw / Math.max(clampedDt, 0.005);
    this.yawTurnVelocity = damp(this.yawTurnVelocity, instantYawRate, 10, clampedDt);

    const localRightVel = vel.x * rightX + vel.z * rightZ;
    const turnLean = this.state.sprinting ? clamp(this.yawTurnVelocity * 0.012, -0.032, 0.032) : 0;
    const targetLean = photoActive
      ? 0
      : clamp(-localRightVel * (this.state.sprinting ? 0.0085 : 0.0068) + turnLean, -0.056, 0.056);
    this.state.lean = damp(this.state.lean, targetLean, 8.5, clampedDt);

    // Critically damped landing spring dip
    const springK = 138;
    const springDamp = 16.5;
    const springAcc = -springK * this.landingDip - springDamp * this.landingDipVel;
    this.landingDipVel += springAcc * clampedDt;
    this.landingDip = clamp(this.landingDip + this.landingDipVel * clampedDt, -0.52, 0.25);
    this.landingPitchKick = damp(this.landingPitchKick, 0, 10.5, clampedDt);
    this.state.landingImpact = damp(this.state.landingImpact, 0, 8.0, clampedDt);
    this.lastHurtFlashIntensity = damp(this.lastHurtFlashIntensity, 0, 3.5, clampedDt);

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

      if (vitals && vitals.warmth < 28 && !this.state.swimming) {
        const coldFactor = clamp((28 - vitals.warmth) / 28, 0, 1);
        shiverRoll = Math.sin(this.simTime * 24.0) * 0.0045 * coldFactor;
        shiverPitch = Math.cos(this.simTime * 29.0) * 0.0035 * coldFactor;
      }
    }

    if (this.photoActive) {
      camera.position.set(pos.x, pos.y + this.currentEyeHeight, pos.z);
      camera.rotation.order = 'YXZ';
      camera.rotation.y = yaw;
      camera.rotation.x = clamp(this.state.pitch, -Math.PI * 0.475, Math.PI * 0.475);
      camera.rotation.z = 0;
      this.currentFov = camera.fov;
      return;
    }

    const camX = pos.x + cosY * bobRight;
    const camZ = pos.z - sinY * bobRight;
    let camY = pos.y + this.currentEyeHeight + bobY + this.landingDip + breathY;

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
      life: 95.0,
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

  /**
   * Find the nearest stuck arrow embedded in a tree or ground for `[E]` retrieval!
   */
  public getNearestRetrievableArrow(
    playerPos: Vec3,
    lookDir?: Vec3,
    maxDist = 2.85
  ): { arrow: RetrievableArrow; distance: number } | null {
    let best: RetrievableArrow | null = null;
    let bestDist = maxDist;
    const eyeY = playerPos.y + 1.15;

    let ldx = 0;
    let ldy = 0;
    let ldz = -1;
    if (lookDir) {
      const l = Math.hypot(lookDir.x, lookDir.y, lookDir.z) || 1;
      ldx = lookDir.x / l;
      ldy = lookDir.y / l;
      ldz = lookDir.z / l;
    }

    for (const a of this.retrievableArrows) {
      if (a.retrieved) continue;
      const dx = a.pos.x - playerPos.x;
      const dy = a.pos.y - eyeY;
      const dz = a.pos.z - playerPos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > maxDist) continue;
      if (lookDir && dist > 1.05 && dist > 1e-4) {
        const dot = (dx * ldx + dy * ldy + dz * ldz) / dist;
        if (dot < 0.25) continue;
      }
      if (dist < bestDist) {
        bestDist = dist;
        best = a;
      }
    }

    return best ? { arrow: best, distance: bestDist } : null;
  }

  /**
   * Pull out and recover an embedded arrow (by id — matching either `retr_*` or `arrow_*` — or nearest to player).
   * IMMEDIATELY sets `arrow.active = false` so the arrow mesh vanishes from the tree/ground with zero ghost lingering!
   */
  public retrieveArrow(
    arrowId?: string,
    playerPos?: Vec3,
    silentCallback = false
  ): RetrievableArrow | null {
    let target: RetrievableArrow | null = null;
    if (arrowId) {
      target =
        this.retrievableArrows.find(
          (a) => !a.retrieved && (a.id === arrowId || a.arrowId === arrowId)
        ) ?? null;
      if (!target) {
        // Fallback: direct match on active ArrowProjectile id
        const proj = this.arrows.find((a) => a.id === arrowId || a.retrievableId === arrowId);
        if (proj) {
          proj.active = false;
          proj.stuck = false;
          proj.stuckTimer = 0;
          proj.life = 0;
          if (proj.retrievableId) {
            target = this.retrievableArrows.find((a) => a.id === proj.retrievableId) ?? null;
          }
        }
      }
    } else if (playerPos) {
      target = this.getNearestRetrievableArrow(playerPos)?.arrow ?? null;
    } else {
      target = this.retrievableArrows.find((a) => !a.retrieved) ?? null;
    }

    if (!target) return null;
    target.retrieved = true;

    // IMMEDIATELY deactivate EVERY matching active arrow projectile mesh so it vanishes cleanly!
    for (const proj of this.arrows) {
      if (proj.id === target.arrowId || proj.retrievableId === target.id) {
        proj.active = false;
        proj.stuck = false;
        proj.stuckTimer = 0;
        proj.life = 0;
      }
    }

    const idx = this.retrievableArrows.indexOf(target);
    if (idx >= 0) {
      this.retrievableArrows.splice(idx, 1);
    }

    if (!silentCallback && this.onArrowRetrieved) {
      this.onArrowRetrieved(target);
    }
    return target;
  }

  /**
   * Subtle mountain creek downstream current vector & strength at world position (x, z).
   */
  public sampleCreekCurrent(x: number, z: number): CreekCurrentSample {
    const pts = CREEK_SPLINE_POINTS;
    let bestDistSq = Infinity;
    let bestFlowX = 0;
    let bestFlowZ = 1;
    let bestT = 0;
    let bestCreekY = 0;

    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const vx = b.x - a.x;
      const vz = b.z - a.z;
      const lenSq = vx * vx + vz * vz || 1;
      const t = clamp(((x - a.x) * vx + (z - a.z) * vz) / lenSq, 0, 1);
      const px = a.x + vx * t;
      const pz = a.z + vz * t;
      const dx = x - px;
      const dz = z - pz;
      const distSq = dx * dx + dz * dz;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        const len = Math.sqrt(lenSq);
        bestFlowX = vx / len;
        bestFlowZ = vz / len;
        bestT = (i + t) / (pts.length - 1);
        bestCreekY = lerp(a.y, b.y, t);
      }
    }

    const dist = Math.sqrt(bestDistSq);
    let inCreek = dist <= 2.85;

    // Refine with TerrainSystem's exact creek distance & tangent if available
    const terrainExt = this.terrain as
      | (ITerrainSystem & {
          getCreekDistance?: (x: number, z: number) => number;
          getCreekTangent?: (t: number, out?: THREE.Vector3) => THREE.Vector3;
          getCreekRapidFactor?: (t: number) => number;
        })
      | null;
    if (terrainExt && typeof terrainExt.getCreekDistance === 'function') {
      const exactDist = terrainExt.getCreekDistance(x, z);
      inCreek = Number.isFinite(exactDist) && exactDist <= 2.4;
      if (inCreek && typeof terrainExt.getCreekTangent === 'function') {
        const tan = terrainExt.getCreekTangent(bestT);
        const tLen = Math.hypot(tan.x, tan.z);
        if (tLen > 1e-4) {
          bestFlowX = tan.x / tLen;
          bestFlowZ = tan.z / tLen;
        }
      }
    }

    // Exclude Mirrorwater Tarn main basin (creek enters lake near CREEK_END (2, -38))
    const distToCreekMouth = Math.hypot(x - WORLD_CONFIG.CREEK_END.x, z - WORLD_CONFIG.CREEK_END.z);
    if (bestT > 0.93 && distToCreekMouth < 3.0) {
      inCreek = false;
    }

    if (!inCreek) {
      return { inCreek: false, flowX: 0, flowZ: 1, strength: 0, rapid: false, t: bestT };
    }

    // Verify player is actually near creek elevation (not high on cliff above the creek)
    const groundY = this.safeHeight(x, z);
    const waterLvl = this.sampleWaterLevel(x, z, groundY);
    const waterDepth = this.sampleWaterDepth(x, z, groundY, waterLvl);
    const nearCreekElevation =
      waterDepth > 0.04 || groundY <= bestCreekY + 0.65 || (waterLvl > -50 && groundY <= waterLvl + 0.18);

    if (!nearCreekElevation) {
      return { inCreek: false, flowX: bestFlowX, flowZ: bestFlowZ, strength: 0, rapid: false, t: bestT };
    }

    const terrainRapid =
      terrainExt && typeof terrainExt.getCreekRapidFactor === 'function'
        ? terrainExt.getCreekRapidFactor(bestT) > 0.45
        : bestT > 0.22 && bestT < 0.42;
    const rapid = terrainRapid || (bestT > 0.48 && bestT < 0.64);
    const edgeFactor = clamp(1 - dist / 2.9, 0.25, 1.0);
    const rainBoost = this.currentVitals?.isWet ? 1.25 : 1.0;
    const baseStrength = (rapid ? 2.25 : 1.42) * edgeFactor * rainBoost;

    return {
      inCreek: true,
      flowX: bestFlowX,
      flowZ: bestFlowZ,
      strength: baseStrength,
      rapid,
      t: bestT,
    };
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
    this.retrievableArrows.length = 0;
  }

  // ============================================================================
  // Private Physics Subsystems: Arrows, Dynamic Props, Vertical Collisions
  // ============================================================================

  private registerRetrievableArrow(
    arrow: ArrowProjectile,
    surface: 'tree' | 'ground' | 'structure' | 'rock' | 'log',
    incomingDir?: Vec3
  ): void {
    if (arrow.retrievableId) return;
    if (this.retrievableArrows.length >= MAX_RETRIEVABLE_ARROWS) {
      this.retrievableArrows.shift();
    }
    const srcDir = incomingDir ?? arrow.vel;
    const dirLen = Math.hypot(srcDir.x, srcDir.y, srcDir.z);
    const stuckDir: Vec3 =
      dirLen > 1e-4
        ? { x: srcDir.x / dirLen, y: srcDir.y / dirLen, z: srcDir.z / dirLen }
        : { x: 0, y: -1, z: 0 };

    const id = `retr_${this.retrievableSeq++}`;
    arrow.retrievableId = id;
    arrow.stuckDir = stuckDir;
    arrow.stuckSurface = surface;
    const entry: RetrievableArrow = {
      id,
      arrowId: arrow.id,
      pos: { ...arrow.pos },
      stuckDir,
      surface,
      age: 0,
      retrieved: false,
    };
    // Attaching onRetrieve lets SurvivalSystem trigger clean immediate mesh deactivation with zero double-counting!
    entry.onRetrieve = () => {
      this.retrieveArrow(id, undefined, true);
    };
    this.retrievableArrows.push(entry);
  }

  private updateArrows(dt: number): void {
    if (this.arrows.length === 0) {
      if (this.retrievableArrows.length > 0) {
        for (let i = this.retrievableArrows.length - 1; i >= 0; i--) {
          const ra = this.retrievableArrows[i];
          ra.age += dt;
          if (ra.retrieved || ra.age > ARROW_STUCK_LIFETIME + 1.0) {
            this.retrievableArrows.splice(i, 1);
          }
        }
      }
      return;
    }

    const drag = Math.exp(-0.55 * dt);
    const boundLimit = WORLD_CONFIG.HALF_SIZE + 4;

    for (let i = this.arrows.length - 1; i >= 0; i--) {
      const a = this.arrows[i];
      if (!a.active) continue;

      a.life -= dt;
      if (a.life <= 0) {
        a.active = false;
        if (a.retrievableId) {
          this.retrievableArrows = this.retrievableArrows.filter((r) => r.id !== a.retrievableId);
        }
        continue;
      }

      if (a.stuck) {
        if (a.stuckTimer !== undefined) {
          a.stuckTimer -= dt;
          if (a.stuckTimer <= 0) {
            a.active = false;
            if (a.retrievableId) {
              this.retrievableArrows = this.retrievableArrows.filter((r) => r.id !== a.retrievableId);
            }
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

      a.vel.y -= ARROW_GRAVITY * dt;
      a.vel.x *= drag;
      a.vel.y *= drag;
      a.vel.z *= drag;

      const nextX = a.pos.x + a.vel.x * dt;
      const nextY = a.pos.y + a.vel.y * dt;
      const nextZ = a.pos.z + a.vel.z * dt;
      const inDir: Vec3 = { x: a.vel.x, y: a.vel.y, z: a.vel.z };

      if (Math.abs(nextX) > boundLimit || Math.abs(nextZ) > boundLimit || nextY < -18) {
        a.active = false;
        continue;
      }

      // 1. Check standing tree trunk hit along flight segment
      let hitSurface: 'tree' | 'structure' | 'rock' | 'log' | null = null;
      let hitX = nextX;
      let hitY = nextY;
      let hitZ = nextZ;

      for (const c of this.treeColliders) {
        const hitT = this.segmentCylinderHitT(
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
        );
        if (hitT >= 0) {
          hitSurface = 'tree';
          hitX = lerp(a.prevPos.x, nextX, hitT);
          hitY = lerp(a.prevPos.y, nextY, hitT);
          hitZ = lerp(a.prevPos.z, nextZ, hitT);
          break;
        }
      }

      // 2. Check boulders, monoliths & landmark stone colliders!
      if (!hitSurface) {
        for (const c of this.landmarkColliders) {
          const hitT = this.segmentCylinderHitT(
            a.prevPos.x,
            a.prevPos.y,
            a.prevPos.z,
            nextX,
            nextY,
            nextZ,
            c.x,
            c.y,
            c.z,
            c.radius + 0.06,
            c.height
          );
          if (hitT >= 0) {
            hitSurface = 'rock';
            hitX = lerp(a.prevPos.x, nextX, hitT);
            hitY = lerp(a.prevPos.y, nextY, hitT);
            hitZ = lerp(a.prevPos.z, nextZ, hitT);
            break;
          }
        }
      }

      // 3. Check stumps & forest prop boulders
      if (!hitSurface) {
        for (const c of this.stumpColliders) {
          const hitT = this.segmentCylinderHitT(
            a.prevPos.x,
            a.prevPos.y,
            a.prevPos.z,
            nextX,
            nextY,
            nextZ,
            c.x,
            c.y,
            c.z,
            c.radius + 0.06,
            c.height
          );
          if (hitT >= 0) {
            hitSurface = 'tree';
            hitX = lerp(a.prevPos.x, nextX, hitT);
            hitY = lerp(a.prevPos.y, nextY, hitT);
            hitZ = lerp(a.prevPos.z, nextZ, hitT);
            break;
          }
        }
      }

      if (!hitSurface) {
        for (const c of this.propColliders) {
          const hitT = this.segmentCylinderHitT(
            a.prevPos.x,
            a.prevPos.y,
            a.prevPos.z,
            nextX,
            nextY,
            nextZ,
            c.x,
            c.y,
            c.z,
            c.radius + 0.06,
            c.height
          );
          if (hitT >= 0) {
            hitSurface = 'rock';
            hitX = lerp(a.prevPos.x, nextX, hitT);
            hitY = lerp(a.prevPos.y, nextY, hitT);
            hitZ = lerp(a.prevPos.z, nextZ, hitT);
            break;
          }
        }
      }

      // 4. Check fallen log capsule colliders (felled trunks & forest dead logs!)
      if (!hitSurface) {
        for (const cap of this.logCapsuleColliders) {
          const segHit = this.segmentIntersectsCapsule(
            a.prevPos,
            { x: nextX, y: nextY, z: nextZ },
            cap.ax,
            cap.ay,
            cap.az,
            cap.bx,
            cap.by,
            cap.bz,
            cap.radius + 0.08
          );
          if (segHit) {
            hitSurface = 'log';
            const abx = cap.bx - cap.ax;
            const aby = cap.by - cap.ay;
            const abz = cap.bz - cap.az;
            const abLenSq = abx * abx + aby * aby + abz * abz || 1;
            const frac = clamp(
              ((nextX - cap.ax) * abx + (nextY - cap.ay) * aby + (nextZ - cap.az) * abz) / abLenSq,
              0,
              1
            );
            hitX = lerp(cap.ax, cap.bx, frac);
            hitY = lerp(cap.ay, cap.by, frac) + cap.radius * 0.7;
            hitZ = lerp(cap.az, cap.bz, frac);
            break;
          }
        }
      }

      // 5. Check settled dynamic logs & stones on terrain
      if (!hitSurface) {
        for (const p of this.dynamicProps) {
          if (!p.settled) continue;
          const pr = (p.kind === 'log' ? 0.42 : 0.26) * p.scale;
          const hitT = this.segmentCylinderHitT(
            a.prevPos.x,
            a.prevPos.y,
            a.prevPos.z,
            nextX,
            nextY,
            nextZ,
            p.pos.x,
            p.pos.y - pr,
            p.pos.z,
            pr + 0.06,
            pr * 2.1
          );
          if (hitT >= 0) {
            hitSurface = p.kind === 'stone' ? 'rock' : 'log';
            hitX = lerp(a.prevPos.x, nextX, hitT);
            hitY = lerp(a.prevPos.y, nextY, hitT);
            hitZ = lerp(a.prevPos.z, nextZ, hitT);
            break;
          }
        }
      }

      // 6. Check player-built structures (shelter posts, cairns, campfires)
      if (!hitSurface) {
        for (const c of this.structureColliders) {
          const hitT = this.segmentCylinderHitT(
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
          );
          if (hitT >= 0) {
            hitSurface = 'structure';
            hitX = lerp(a.prevPos.x, nextX, hitT);
            hitY = lerp(a.prevPos.y, nextY, hitT);
            hitZ = lerp(a.prevPos.z, nextZ, hitT);
            break;
          }
        }
      }

      if (hitSurface) {
        a.pos.x = hitX;
        a.pos.y = hitY;
        a.pos.z = hitZ;
        a.stuck = true;
        a.stuckTimer = ARROW_STUCK_LIFETIME;
        a.stuckDir = this.normalizeVec3(inDir, { x: 0, y: -1, z: 0 });
        this.registerRetrievableArrow(a, hitSurface, inDir);

        // Keep GameEngine's playArrowHit('wood'|'flesh'|'water') 100% happy while firing specialized sound too!
        const engineSurface: 'tree' | 'structure' = hitSurface === 'structure' || hitSurface === 'rock' ? 'structure' : 'tree';
        this.onArrowHit?.(engineSurface, { ...a.pos }, a.id);
        this.onArrowHitSound?.('wood', { ...a.pos }, a.id);
        a.vel.x = 0;
        a.vel.y = 0;
        a.vel.z = 0;
        continue;
      }

      // Terrain collision -> embed arrow retrievably in ground!
      const groundY = this.safeHeight(nextX, nextZ);
      if (nextY <= groundY + 0.06) {
        a.pos.x = nextX;
        a.pos.y = groundY + 0.05;
        a.pos.z = nextZ;
        a.stuck = true;
        a.stuckTimer = ARROW_STUCK_LIFETIME;
        a.stuckDir = this.normalizeVec3(inDir, { x: 0, y: -1, z: 0 });
        this.registerRetrievableArrow(a, 'ground', inDir);
        this.onArrowHit?.('ground', { ...a.pos }, a.id);
        this.onArrowHitSound?.('wood', { ...a.pos }, a.id);
        a.vel.x = 0;
        a.vel.y = 0;
        a.vel.z = 0;
        continue;
      }

      // Water plunge
      const waterLevel = this.sampleWaterLevel(nextX, nextZ, groundY);
      if (waterLevel > -50 && nextY < waterLevel - 0.04 && groundY < waterLevel - 0.15) {
        if (a.prevPos.y >= waterLevel - 0.04) {
          this.onArrowHit?.('water', { x: nextX, y: waterLevel, z: nextZ }, a.id);
          this.onArrowHitSound?.('water', { x: nextX, y: waterLevel, z: nextZ }, a.id);
        }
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

    // Age retrievable arrow entries
    for (let i = this.retrievableArrows.length - 1; i >= 0; i--) {
      const ra = this.retrievableArrows[i];
      ra.age += dt;
      if (ra.retrieved || ra.age > ARROW_STUCK_LIFETIME + 1.0) {
        this.retrievableArrows.splice(i, 1);
      }
    }
  }

  private updateDynamicProps(dt: number): void {
    if (this.dynamicProps.length === 0) return;

    for (let i = 0; i < this.dynamicProps.length; i++) {
      const p = this.dynamicProps[i];
      p.age = (p.age ?? 0) + dt;

      if (p.settled) {
        const groundY = this.safeHeight(p.pos.x, p.pos.z);
        const waterLevel = this.sampleWaterLevel(p.pos.x, p.pos.z, groundY);
        if (p.kind !== 'stone' && waterLevel > -50 && groundY < waterLevel - 0.35) {
          const bob =
            Math.sin(p.pos.x * 0.45 + this.simTime * 1.45 + i) * 0.042 +
            Math.cos(p.pos.z * 0.38 - this.simTime * 1.1 + i) * 0.032;
          p.pos.y = damp(p.pos.y, waterLevel + (p.kind === 'log' ? 0.06 : 0.02) + bob, 4, dt);
          p.rotX = Math.sin(this.simTime * 1.3 + i) * 0.05;
          p.rotZ = Math.cos(this.simTime * 1.1 + i) * 0.05;
        }
        continue;
      }

      const grav = p.kind === 'branch' ? 11.2 : p.kind === 'log' ? 13.8 : 16.5;
      p.vel.y -= grav * dt;

      const airDrag = p.kind === 'branch' ? Math.exp(-1.45 * dt) : Math.exp(-0.28 * dt);
      p.vel.x *= airDrag;
      p.vel.z *= airDrag;

      p.pos.x += p.vel.x * dt;
      p.pos.y += p.vel.y * dt;
      p.pos.z += p.vel.z * dt;

      const bound = WORLD_CONFIG.HALF_SIZE - 2;
      p.pos.x = clamp(p.pos.x, -bound, bound);
      p.pos.z = clamp(p.pos.z, -bound, bound);

      const angVelX = p.angVelX ?? 0;
      const angVelZ = p.angVelZ ?? 0;
      p.rotX += angVelX * dt;
      p.rotZ += angVelZ * dt;

      // Dynamic prop-to-prop collision (prevents rolling logs/stones passing through each other!)
      const propR = (p.kind === 'log' ? 0.34 : 0.24) * p.scale;
      for (let j = 0; j < this.dynamicProps.length; j++) {
        if (j === i) continue;
        const q = this.dynamicProps[j];
        const qR = (q.kind === 'log' ? 0.34 : 0.24) * q.scale;
        const minD = propR + qR;
        const dx = p.pos.x - q.pos.x;
        const dz = p.pos.z - q.pos.z;
        const dy = p.pos.y - q.pos.y;
        if (Math.abs(dy) > minD * 1.2) continue;
        const dSq = dx * dx + dz * dz;
        if (dSq < minD * minD && dSq > 1e-5) {
          const d = Math.sqrt(dSq);
          const nx = dx / d;
          const nz = dz / d;
          const overlap = (minD - d) * 0.52;
          p.pos.x += nx * overlap;
          p.pos.z += nz * overlap;
          if (q.settled) {
            q.vel.x -= nx * overlap * 2.5;
            q.vel.z -= nz * overlap * 2.5;
          } else {
            q.pos.x -= nx * overlap;
            q.pos.z -= nz * overlap;
          }
          const vn = (p.vel.x - q.vel.x) * nx + (p.vel.z - q.vel.z) * nz;
          if (vn < 0) {
            p.vel.x -= vn * nx * 0.9;
            p.vel.z -= vn * nz * 0.9;
            if (!q.settled) {
              q.vel.x += vn * nx * 0.6;
              q.vel.z += vn * nz * 0.6;
            }
          }
        }
      }

      // Player soft nudge against rolling props
      const pdx = p.pos.x - this.state.position.x;
      const pdz = p.pos.z - this.state.position.z;
      const pdy = p.pos.y - this.state.position.y;
      const pDist = Math.hypot(pdx, pdz);
      if (pDist > 0.01 && pDist < 0.85 && pdy > -0.3 && pdy < 1.2) {
        const push = 2.1 * dt;
        p.vel.x += (pdx / pDist) * push;
        p.vel.z += (pdz / pDist) * push;
      }

      const groundY = this.safeHeight(p.pos.x, p.pos.z);
      const waterLevel = this.sampleWaterLevel(p.pos.x, p.pos.z, groundY);
      const inLakeWater = waterLevel > -50 && groundY < waterLevel - 0.25 && p.pos.y < waterLevel + 0.2;

      // Buoyancy in Mirrorwater Tarn OR gentle downstream drift in mountain creek!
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

      if (p.kind !== 'stone') {
        const creek = this.sampleCreekCurrent(p.pos.x, p.pos.z);
        if (creek.inCreek) {
          p.vel.x += creek.flowX * creek.strength * 1.45 * dt;
          p.vel.z += creek.flowZ * creek.strength * 1.45 * dt;
        }
      }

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

        const slopeAngle = Math.acos(clamp(norm.y, -1, 1));
        if (slopeAngle > 0.38) {
          const nLen = Math.hypot(norm.x, norm.z) || 1;
          const slopeAccel = Math.sin(slopeAngle) * (p.kind === 'stone' ? 9.5 : 6.5);
          p.vel.x += (norm.x / nLen) * slopeAccel * dt;
          p.vel.z += (norm.z / nLen) * slopeAccel * dt;
        } else {
          p.vel.y = 0;
        }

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

  /**
   * Sample highest valid vertical support height under (x, z):
   * terrain + boulders + stumps + felled logs (capsule) + settled dynamic logs/stones + shelter mat.
   * Enables genuine walking & jumping onto felled logs, boulders, and stumps with 0.45m step-up!
   */
  private sampleSupportHeight(
    x: number,
    z: number,
    currentFootY: number,
    terrainY: number,
    playerGrounded: boolean,
    onSummitPlateau = false
  ): SupportSample {
    let bestY = terrainY;
    let surface: SurfaceType = this.terrain ? this.terrain.getSurfaceType(x, z) : 'grass';
    let onObject = false;

    const stepBudget = onSummitPlateau ? 0.72 : STEP_HEIGHT;
    const maxStepUp = playerGrounded ? currentFootY + stepBudget : currentFootY + 0.07;

    // 1. Circular walkable colliders (boulders, stumps, cairns, campfire stone rings)
    const groups = [
      this.stumpColliders,
      this.propColliders,
      this.landmarkColliders,
      this.structureColliders,
    ];
    for (const list of groups) {
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (!c.walkable) continue;
        const dx = x - c.x;
        const dz = z - c.z;
        const effR = c.radius + PLAYER_RADIUS * 0.44;
        const dSq = dx * dx + dz * dz;
        if (dSq > effR * effR) continue;

        const d = Math.sqrt(dSq);
        const edgeT = clamp(d / Math.max(0.01, effR), 0, 1);
        const edgeDrop = edgeT > 0.76 ? 1 - ((edgeT - 0.76) / 0.24) * 0.18 : 1.0;
        const topY = c.y + c.height * edgeDrop;

        if (topY > bestY && topY <= maxStepUp && currentFootY + this.playerHeight >= c.y - 0.12) {
          bestY = topY;
          onObject = true;
          surface = c.source === 'stump' || c.source === 'log' ? 'wood' : 'rock';
        }
      }
    }

    // 2. Capsule felled-log colliders (full length of fallen trunks & dead logs!)
    for (let i = 0; i < this.logCapsuleColliders.length; i++) {
      const cap = this.logCapsuleColliders[i];
      if (!cap.walkable) continue;
      const vx = cap.bx - cap.ax;
      const vz = cap.bz - cap.az;
      const lenSq = vx * vx + vz * vz;
      let t = 0;
      if (lenSq > 1e-6) {
        t = clamp(((x - cap.ax) * vx + (z - cap.az) * vz) / lenSq, 0, 1);
      }
      const cx = cap.ax + vx * t;
      const cz = cap.az + vz * t;
      const d = Math.hypot(x - cx, z - cz);
      const effR = cap.radius + PLAYER_RADIUS * 0.52;
      if (d > effR) continue;

      const centerY = lerp(cap.ay, cap.by, t);
      const latFrac = clamp(d / Math.max(0.01, effR), 0, 1);
      // Slightly flat-topped cross-section so walking along a fallen trunk feels crisp & steady
      const crown = Math.sqrt(Math.max(0.18, 1 - latFrac * latFrac * 0.58));
      const topY = centerY + cap.radius * crown + 0.03;

      if (topY > bestY && topY <= maxStepUp) {
        bestY = topY;
        onObject = true;
        surface = 'wood';
      }
    }

    // 3. Settled dynamic logs & stones on dry land
    for (let i = 0; i < this.dynamicProps.length; i++) {
      const p = this.dynamicProps[i];
      if (!p.settled || p.kind === 'branch') continue;
      const waterLvl = this.sampleWaterLevel(p.pos.x, p.pos.z, terrainY);
      if (waterLvl > -50 && terrainY < waterLvl - 0.1) continue; // floating in lake

      const effR = (p.kind === 'log' ? 0.44 : 0.28) * p.scale + PLAYER_RADIUS * 0.4;
      const d = Math.hypot(x - p.pos.x, z - p.pos.z);
      if (d <= effR) {
        const topY = p.pos.y + (p.kind === 'log' ? 0.24 : 0.22) * p.scale;
        if (topY > bestY && topY <= maxStepUp) {
          bestY = topY;
          onObject = true;
          surface = p.kind === 'log' ? 'wood' : 'rock';
        }
      }
    }

    // 4. Shelter pine-needle floor mat (step smoothly onto raised mat inside lean-to)
    for (let i = 0; i < this.shelterVolumes.length; i++) {
      const sh = this.shelterVolumes[i];
      if (Math.abs(currentFootY - sh.y) > 2.2) continue;
      const dx = x - sh.x;
      const dz = z - sh.z;
      const cosR = Math.cos(sh.rotationY);
      const sinR = Math.sin(sh.rotationY);
      const lx = dx * cosR - dz * sinR;
      const lz = dx * sinR + dz * cosR;
      if (Math.abs(lx) <= 0.65 && Math.abs(lz) <= 0.98) {
        const matY = sh.y + 0.11;
        if (matY > bestY && matY <= maxStepUp) {
          bestY = matY;
          onObject = true;
          surface = 'wood';
        }
      }
    }

    return { supportY: bestY, surface, onObject };
  }

  private sampleShelterRoofCeiling(x: number, z: number, footY: number): number | null {
    for (let i = 0; i < this.shelterVolumes.length; i++) {
      const sh = this.shelterVolumes[i];
      const dx = x - sh.x;
      const dz = z - sh.z;
      const cosR = Math.cos(sh.rotationY);
      const sinR = Math.sin(sh.rotationY);
      const lx = dx * cosR - dz * sinR;
      const lz = dx * sinR + dz * cosR;
      if (Math.abs(lx) <= 1.15 && Math.abs(lz) <= 1.15) {
        // A-frame slopes down from ridge center y+1.95 toward outer eaves y+1.05
        const roofY = sh.y + lerp(1.98, 1.08, clamp(Math.abs(lx) / 1.15, 0, 1));
        if (footY + this.playerHeight <= roofY + 0.25) {
          return roofY;
        }
      }
    }
    return null;
  }

  private resolveHorizontalColliders(
    startX: number,
    startZ: number,
    footY: number,
    vel: Vec3,
    playerGrounded: boolean,
    commit: (x: number, z: number) => void
  ): void {
    let cx = startX;
    let cz = startZ;
    const allGroups = [
      this.treeColliders,
      this.landmarkColliders,
      this.structureColliders,
      this.stumpColliders,
      this.propColliders,
      this.wildlifeColliders,
    ];

    for (let pass = 0; pass < 2; pass++) {
      // 1. Circular colliders with real vertical step-up & top-standing allowance!
      for (const list of allGroups) {
        for (let i = 0; i < list.length; i++) {
          const c = list[i];
          const topY = c.y + c.height;

          // ALLOW STEPPING UP & WALKING ON TOP of low walkable objects (<= 0.45m step or standing above top)!
          if (c.walkable) {
            if (footY >= topY - 0.08) continue;
            if (playerGrounded && topY <= footY + STEP_HEIGHT) continue;
          } else if (footY > topY - 0.1 || footY + this.playerHeight < c.y - 0.15) {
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

            const vn = vel.x * nx + vel.z * nz;
            if (vn < 0) {
              vel.x -= vn * nx;
              vel.z -= vn * nz;
            }
          }
        }
      }

      // 2. Capsule felled-log colliders (solid from side, walkable on top!)
      for (let i = 0; i < this.logCapsuleColliders.length; i++) {
        const cap = this.logCapsuleColliders[i];
        const vx = cap.bx - cap.ax;
        const vz = cap.bz - cap.az;
        const lenSq = vx * vx + vz * vz;
        let t = 0;
        if (lenSq > 1e-6) {
          t = clamp(((cx - cap.ax) * vx + (cz - cap.az) * vz) / lenSq, 0, 1);
        }
        const px = cap.ax + vx * t;
        const pz = cap.az + vz * t;
        const centerY = lerp(cap.ay, cap.by, t);
        const topY = centerY + cap.radius + 0.04;

        // Allow walking & stepping up smoothly onto a felled log instead of pushing sideways!
        if (footY >= topY - 0.1) continue;
        if (playerGrounded && topY <= footY + STEP_HEIGHT) continue;
        if (footY + this.playerHeight < centerY - cap.radius - 0.1) continue;

        const dx = cx - px;
        const dz = cz - pz;
        const minDist = PLAYER_RADIUS + cap.radius;
        const distSq = dx * dx + dz * dz;
        if (distSq < minDist * minDist) {
          const dist = Math.sqrt(distSq);
          const nx = dist > 1e-5 ? dx / dist : 1;
          const nz = dist > 1e-5 ? dz / dist : 0;
          cx = px + nx * minDist;
          cz = pz + nz * minDist;

          const vn = vel.x * nx + vel.z * nz;
          if (vn < 0) {
            vel.x -= vn * nx;
            vel.z -= vn * nz;
          }
        }
      }
    }

    commit(cx, cz);
  }

  private checkInsideAnyShelter(x: number, y: number, z: number): boolean {
    // 1. Built lean-to shelters
    for (let i = 0; i < this.shelterVolumes.length; i++) {
      const sh = this.shelterVolumes[i];
      if (Math.abs(y - sh.y) > 2.4) continue;
      const dx = x - sh.x;
      const dz = z - sh.z;
      const cosR = Math.cos(sh.rotationY);
      const sinR = Math.sin(sh.rotationY);
      const lx = dx * cosR - dz * sinR;
      const lz = dx * sinR + dz * cosR;
      if (Math.abs(lx) <= 1.18 && Math.abs(lz) <= 1.22) {
        return true;
      }
    }

    // 2. Abandoned Surveyor Camp canvas tarp ruin at (34, 3.5, -38) within radius 3.6m!
    if (Math.abs(y - SURVEYOR_CAMP_CENTER.y) <= 2.5) {
      const dCamp = Math.hypot(x - SURVEYOR_CAMP_CENTER.x, z - SURVEYOR_CAMP_CENTER.z);
      const dTarp = Math.hypot(x - SURVEYOR_TARP_CENTER.x, z - SURVEYOR_TARP_CENTER.z);
      if (dCamp <= SURVEYOR_SHELTER_RADIUS || dTarp <= SURVEYOR_SHELTER_RADIUS + 0.4) {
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
    return this.segmentCylinderHitT(x0, y0, z0, x1, y1, z1, cx, cy, cz, radius, height) >= 0;
  }

  /**
   * Returns parametric hit fraction t in [0..1] if segment (x0,y0,z0)->(x1,y1,z1) intersects vertical cylinder, else -1.
   */
  private segmentCylinderHitT(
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
  ): number {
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
    if (py < cy - 0.1 || py > cy + height) return -1;
    const dx = px - cx;
    const dz = pz - cz;
    return dx * dx + dz * dz <= radius * radius ? t : -1;
  }

  private segmentIntersectsCapsule(
    p0: Vec3,
    p1: Vec3,
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    radius: number
  ): boolean {
    // Sample 4 sub-points along arrow segment and measure min distance to capsule centerline
    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const abLenSq = abx * abx + aby * aby + abz * abz || 1;
    const rSq = radius * radius;
    for (let s = 1; s <= 4; s++) {
      const frac = s * 0.25;
      const px = lerp(p0.x, p1.x, frac);
      const py = lerp(p0.y, p1.y, frac);
      const pz = lerp(p0.z, p1.z, frac);
      const t = clamp(((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / abLenSq, 0, 1);
      const cx = ax + abx * t;
      const cy = ay + aby * t;
      const cz = az + abz * t;
      const dx = px - cx;
      const dy = py - cy;
      const dz = pz - cz;
      if (dx * dx + dy * dy + dz * dz <= rSq) return true;
    }
    return false;
  }

  private normalizeVec3(v: Vec3, fallback: Vec3): Vec3 {
    const len = Math.hypot(v.x, v.y, v.z);
    if (len < 1e-5) return { ...fallback };
    return { x: v.x / len, y: v.y / len, z: v.z / len };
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
