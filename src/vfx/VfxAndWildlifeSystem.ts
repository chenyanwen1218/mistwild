import * as THREE from 'three';
import {
  AtmosphereState,
  DEFAULT_LANDMARKS,
  PlacedStructure,
  PlayerTransform,
  QualityPreset,
  Vec3,
  WildlifeEntity,
  WORLD_CONFIG,
} from '../types/game';
import type { LoadedAssets } from '../assets/TextureLibrary';
import type { ITerrainSystem } from '../world/TerrainSystem';
import {
  CampfireInstanceVisual,
  createCampfireVisual,
  createSoftSmokeTexture,
  disposeCampfireVisual,
  updateCampfireVisual,
} from './campfireVfx';
import {
  BirdInstancedFlock,
  DeerContactShadowSystem,
  DeerRig,
  DeerSharedPalette,
  FishInstancedSchool,
  FishRig,
  LIVING_FISH_COUNT,
  MAX_FISH_SLOTS,
  WildlifeRuntime,
  WildlifeUpdateContext,
  createAlpineDeer,
  createBirdInstancedFlock,
  createDeerContactShadowSystem,
  createDeerSharedPalette,
  createFishInstancedSchool,
  createLakeFishRig,
  createMountainBirdRig,
  findNearestDryDeerSpot,
  launchBirdsAcrossLake,
  startleNearbyWildlife,
  syncBirdInstanceMatrices,
  syncFishInstanceMatrices,
  updateBirdRuntime,
  updateDeerRuntime,
  updateFishRuntime,
} from './wildlifeModels';
import { WeatherAndBurstVfx } from './weatherParticles';

export interface WildlifeSoundEvent {
  sound: 'deer_step' | 'bird_startle';
  x: number;
  y: number;
  z: number;
  volume?: number;
}

export interface VfxUpdateOptions {
  torchLit?: boolean;
  ambientTempC?: number;
  playerSpeed?: number;
  summitBeaconPos?: Vec3;
  inShelter?: boolean;
  swimming?: boolean;
  sprinting?: boolean;
  dryingSteam?: boolean;
  nearestFirePos?: Vec3;
  playerWetness?: number;
  onWildlifeSound?: (sound: 'deer_step' | 'bird_startle', x: number, y: number, z: number, volume?: number) => void;
}

export interface FireLightSource {
  pos: Vec3;
  intensity: number;
}

export class VfxAndWildlifeSystem {
  public group: THREE.Group;
  /** Subgroup hidden during planar lake reflections (rain, mist, snow, discovery glows, bursts). */
  public readonly reflectionHiddenGroup: THREE.Group;
  public wildlife: WildlifeEntity[] = [];
  /** Queue of triggered spatial wildlife sounds ('deer_step' | 'bird_startle') for audio integration. */
  public pendingWildlifeSounds: WildlifeSoundEvent[] = [];

  private terrain: ITerrainSystem | null = null;
  private assets: LoadedAssets | null = null;

  private campfiresGroup = new THREE.Group();
  private wildlifeGroup = new THREE.Group();
  private weatherVfx: WeatherAndBurstVfx | null = null;

  private campfires = new Map<string, CampfireInstanceVisual>();
  private summitBeaconVisual: CampfireInstanceVisual | null = null;
  private summitBeaconLit = false;
  private summitBeaconPos: Vec3 = { x: -57.6, y: 33.95, z: -73.9 };
  private summitBeaconPosExplicit = false;
  private summitSyncTimer = 0;
  private torchLit = false;
  private externalWildlifeSoundCallback:
    | ((sound: 'deer_step' | 'bird_startle', x: number, y: number, z: number, volume?: number) => void)
    | null = null;

  private wildlifeRuntimes: WildlifeRuntime[] = [];
  private birdRuntimes: WildlifeRuntime[] = [];
  private fishRuntimes: WildlifeRuntime[] = [];
  private initialWildlifeSnapshots: WildlifeEntity[] = [];
  private deerPalette: DeerSharedPalette | null = null;
  private deerContactShadows: DeerContactShadowSystem | null = null;
  private birdFlock: BirdInstancedFlock | null = null;
  private fishSchool: FishInstancedSchool | null = null;
  private floatingFishSeq = 1;

  private smokeTex: THREE.Texture | null = null;
  private sparkTex: THREE.Texture | null = null;

  // Smooth player motion estimation & reusable context (zero per-frame GC!)
  private prevPlayerPos: Vec3 = { x: WORLD_CONFIG.SPAWN_POS.x, y: 6.5, z: WORLD_CONFIG.SPAWN_POS.z };
  private estPlayerSpeed = 0;
  private estPlayerYaw = WORLD_CONFIG.SPAWN_YAW;
  private readonly camPosScratch = new THREE.Vector3();
  private readonly nearestFireScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly pseudoPlayer: PlayerTransform = {
    position: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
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
  private readonly emitFishRipple = (p: Vec3): void => {
    this.spawnRipple(p);
  };
  private readonly wildlifeCtx: WildlifeUpdateContext = {
    campfires: undefined,
    torchLit: false,
    summitBeaconLit: false,
    summitBeaconPos: this.summitBeaconPos,
    onWildlifeSound: undefined,
  };

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'VfxAndWildlifeSystem';
    this.campfiresGroup.name = 'CampfiresVfx';
    this.wildlifeGroup.name = 'WildlifeEcosystem';
    this.reflectionHiddenGroup = new THREE.Group();
    this.reflectionHiddenGroup.name = 'VfxReflectionHiddenGroup';
    this.group.add(this.campfiresGroup, this.wildlifeGroup, this.reflectionHiddenGroup);
  }

  public init(
    terrain: ITerrainSystem,
    assets: LoadedAssets,
    landmarkProps?: { summitBeaconPos?: Vec3 } | null
  ): void {
    this.terrain = terrain;
    this.assets = assets;
    this.clearAllSceneObjects();

    this.wildlife = [];
    this.wildlifeRuntimes = [];
    this.birdRuntimes = [];
    this.fishRuntimes = [];
    this.initialWildlifeSnapshots = [];
    this.pendingWildlifeSounds = [];
    this.floatingFishSeq = 1;
    this.campfires.clear();
    this.summitBeaconVisual = null;
    this.summitBeaconLit = false;
    this.torchLit = false;

    // Resolve exact Frostspire Summit Beacon brazier ground position!
    // Priority: explicit landmarkProps.summitBeaconPos -> moved DEFAULT_LANDMARKS position -> LandmarkProps brazier (-57.6, -73.9)
    const summitLm = DEFAULT_LANDMARKS.find((l) => l.id === 'frostspire_summit');
    const lmMoved = summitLm && Math.hypot(summitLm.position.x - -64, summitLm.position.z - -78) > 0.45;
    const lpPos = landmarkProps?.summitBeaconPos;
    const bx = lpPos
      ? lpPos.x
      : lmMoved
      ? summitLm.position.x
      : -57.6;
    const bz = lpPos
      ? lpPos.z
      : lmMoved
      ? summitLm.position.z
      : -73.9;
    this.summitBeaconPosExplicit = Boolean(lpPos || lmMoved);
    this.summitBeaconPos = { x: bx, y: terrain.getHeight(bx, bz), z: bz };

    this.smokeTex = assets.particles?.smoke || createSoftSmokeTexture();
    this.sparkTex = assets.particles?.spark || this.createFallbackSparkTexture();

    this.weatherVfx = new WeatherAndBurstVfx(
      this.smokeTex,
      this.sparkTex,
      assets.wood?.albedo ?? null,
      terrain
    );
    this.reflectionHiddenGroup.add(this.weatherVfx.group);

    this.spawnWildlifeEcosystem(terrain);
    this.initialWildlifeSnapshots = this.wildlife.map((w) => ({ ...w }));
  }

  public setSummitBeaconPos(pos: Vec3): void {
    this.summitBeaconPosExplicit = true;
    const x = pos.x;
    const z = pos.z;
    const y = this.terrain ? this.terrain.getHeight(x, z) : pos.y;
    this.summitBeaconPos = { x, y, z };
    if (this.summitBeaconVisual) {
      this.summitBeaconVisual.group.position.set(x, y, z);
    }
  }

  /**
   * Auto-syncs Frostspire Summit Beacon coordinates from any sibling `LandmarkProps` object in the scene graph
   * (so even without explicit GameEngine wiring, the 5m fire lands dead-center inside the repositioned stone brazier!).
   */
  private tryAutoSyncSummitFromScene(): void {
    const parent = this.group.parent;
    if (!parent) return;
    for (let i = 0; i < parent.children.length; i++) {
      const child = parent.children[i] as THREE.Object3D & { summitBeaconPos?: Vec3 };
      const sp = child.summitBeaconPos;
      if (sp && Number.isFinite(sp.x) && Number.isFinite(sp.z)) {
        const distFromDefault = Math.hypot(sp.x - -64, sp.z - -78);
        if (distFromDefault > 0.45 && Math.hypot(sp.x - this.summitBeaconPos.x, sp.z - this.summitBeaconPos.z) > 0.25) {
          this.setSummitBeaconPos(sp);
        }
        break;
      }
    }
  }

  /**
   * Ignites or extinguishes the unified colossal 5m Frostspire Summit Beacon fire!
   * Lighting the beacon ALSO launches the entire flock of mountain birds soaring dramatically across Mirrorwater Tarn!
   */
  public setSummitBeaconLit(lit: boolean): void {
    const prev = this.summitBeaconLit;
    this.summitBeaconLit = lit;
    if (lit && !prev) {
      this.startleWildlife(this.summitBeaconPos, 52);
      this.launchAllBirdsAcrossLake();
    }
    this.syncSummitBeaconVisual();
  }

  public isSummitBeaconLit(): boolean {
    return this.summitBeaconLit;
  }

  /**
   * Launches ALL 9 Golden Eagles & Alpine Choughs soaring dramatically in coordinated flock formation
   * across Mirrorwater Tarn (triggered by Frostspire Summit Beacon climax!).
   */
  public launchAllBirdsAcrossLake(): void {
    const cb = this.externalWildlifeSoundCallback ?? this.handleWildlifeSound;
    launchBirdsAcrossLake(this.wildlifeRuntimes, cb);
  }

  /**
   * Activates or deactivates delicate translucent wisps of rising white steam curling off a wet player
   * warming up beside a campfire.
   */
  public setDryingSteam(active: boolean, firePos?: Vec3): void {
    this.weatherVfx?.setDryingSteam(active, firePos);
  }

  /**
   * Updates whether the player's pine-resin torch is currently burning (deer avoid torchlight day & night!).
   */
  public setTorchLit(lit: boolean): void {
    this.torchLit = lit;
  }

  /**
   * Hides or restores weather/rain/snow/discovery glows during planar lake reflections.
   */
  public setHiddenInReflection(hidden: boolean): void {
    this.reflectionHiddenGroup.visible = !hidden;
    this.weatherVfx?.setHiddenInReflection(hidden);
  }

  /**
   * Returns the subgroup that should be hidden during planar water reflection passes.
   */
  public getReflectionHiddenGroup(): THREE.Group {
    return this.reflectionHiddenGroup;
  }

  /**
   * Registers a spatial audio callback for fleeing deer hoofbeats ('deer_step') & startled birds ('bird_startle').
   */
  public setWildlifeSoundCallback(
    cb: ((sound: 'deer_step' | 'bird_startle', x: number, y: number, z: number, volume?: number) => void) | null
  ): void {
    this.externalWildlifeSoundCallback = cb;
  }

  /**
   * Drains and returns all queued wildlife spatial sounds since the last frame.
   */
  public consumeWildlifeSounds(): WildlifeSoundEvent[] {
    if (this.pendingWildlifeSounds.length === 0) return [];
    const out = this.pendingWildlifeSounds.slice();
    this.pendingWildlifeSounds.length = 0;
    return out;
  }

  /**
   * Startles nearby soaring birds into flight with 'bird_startle' and bolts nearby deer at 7.2 m/s!
   */
  public startleWildlife(pos: Vec3, radius = 24): void {
    startleNearbyWildlife(this.wildlifeRuntimes, pos, radius, this.handleWildlifeSound);
  }

  /**
   * Returns all currently burning campfires + Frostspire Summit Beacon for lake reflection & post-process heat shimmer.
   */
  public getFireLightSources(): FireLightSource[] {
    const sources: FireLightSource[] = [];
    for (const cf of this.campfires.values()) {
      if (cf.litFactor > 0.05 && cf.fuelFactor > 0.01 && cf.group.visible) {
        const p = cf.group.position;
        sources.push({
          pos: { x: p.x, y: p.y + 0.65, z: p.z },
          intensity: (0.85 + cf.fuelFactor * 0.45) * cf.litFactor,
        });
      }
    }
    if (this.summitBeaconLit && this.summitBeaconVisual) {
      const p = this.summitBeaconVisual.group.position;
      sources.push({
        pos: { x: p.x, y: p.y + 2.35, z: p.z },
        intensity: 1.15,
      });
    }
    return sources;
  }

  private handleWildlifeSound = (
    sound: 'deer_step' | 'bird_startle',
    x: number,
    y: number,
    z: number,
    volume = 0.75
  ): void => {
    if (this.pendingWildlifeSounds.length < 24) {
      this.pendingWildlifeSounds.push({ sound, x, y, z, volume });
    }
    if (this.externalWildlifeSoundCallback) {
      this.externalWildlifeSoundCallback(sound, x, y, z, volume);
    }
  };

  private createFallbackSparkTexture(): THREE.Texture {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.35, 'rgba(255,240,200,0.8)');
    g.addColorStop(1, 'rgba(255,180,100,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private spawnWildlifeEcosystem(terrain: ITerrainSystem): void {
    let seed = 773319;
    const rng = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    // -----------------------------------------------------------------------
    // 1. SIX SCULPTED ALPINE RED DEER — STRICTLY ON DRY ELEVATED LAND!
    // Verified strictly: lakeDistance > 7.5m && lakeSdf >= 7.8m && height > 1.2m
    // Batched via THREE.SkinnedMesh + 1 shared InstancedMesh contact shadow (~16 DC total!)
    // -----------------------------------------------------------------------
    if (!this.deerPalette) {
      this.deerPalette = createDeerSharedPalette();
    }

    const deerHomes: Array<{ x: number; z: number; rot: number }> = [
      { x: -14.0, z: 27.0, rot: 0.55 }, // Sunlit SW meadow below Spawn Overlook
      { x: 10.0, z: 29.0, rot: 2.35 },  // Elevated dry south meadow well above Mirrorwater Tarn
      { x: -26.0, z: 10.0, rot: 1.15 }, // Lush western meadow toward Standing Stones
      { x: 56.0, z: 20.0, rot: -1.45 }, // Sunlit eastern meadow safely back from lake bay
      { x: -12.0, z: -35.0, rot: 0.25 }, // NW dry meadow between lake & creek valley
      { x: 54.0, z: -35.0, rot: -2.1 }, // Elevated eastern terrace near Surveyor Camp
    ];

    this.deerContactShadows = createDeerContactShadowSystem(deerHomes.length, this.deerPalette);
    this.wildlifeGroup.add(this.deerContactShadows.mesh);

    for (let i = 0; i < deerHomes.length; i++) {
      const h = deerHomes[i];
      // Strictly enforce elevated dry land (lakeDistance > 7.5m && height > 1.2m)!
      const dry = findNearestDryDeerSpot(terrain, h.x, h.z);
      const x = dry.x;
      const z = dry.z;
      const y = Math.max(0.5, terrain.getHeight(x, z));

      const entity: WildlifeEntity = {
        id: `wildlife_deer_${i + 1}`,
        species: 'deer',
        x,
        y,
        z,
        rotationY: h.rot,
        state: i % 2 === 0 ? 'grazing' : 'wandering',
        health: 2,
        maxHealth: 2,
        velocityX: 0,
        velocityZ: 0,
        animPhase: rng() * Math.PI * 2,
        harvested: false,
      };
      // Balanced 3 stags (with branching antlers) & 3 hinds!
      const isBuck = i % 2 === 0;
      const built = createAlpineDeer(entity, isBuck, rng, this.deerPalette);
      built.group.position.set(x, y, z);
      built.group.rotation.y = h.rot;
      this.wildlifeGroup.add(built.group);
      this.wildlife.push(entity);
      this.wildlifeRuntimes.push({ entity, deer: built.rig });
    }

    // -----------------------------------------------------------------------
    // 2. NINE SLEEK FEATHERED MOUNTAIN BIRDS — 2 INSTANCED MESHES TOTAL (2 DC!)
    // -----------------------------------------------------------------------
    const birdCount = 9;
    this.birdFlock = createBirdInstancedFlock(birdCount);
    this.wildlifeGroup.add(this.birdFlock.bodyInstanced, this.birdFlock.wingsInstanced);

    for (let i = 0; i < birdCount; i++) {
      const entity: WildlifeEntity = {
        id: `wildlife_bird_${i + 1}`,
        species: 'bird',
        x: WORLD_CONFIG.LAKE_CENTER.x,
        y: 22,
        z: WORLD_CONFIG.LAKE_CENTER.z,
        rotationY: rng() * Math.PI * 2,
        state: 'soaring',
        health: 1,
        maxHealth: 1,
        velocityX: 0,
        velocityZ: 0,
        animPhase: rng() * Math.PI * 2,
        harvested: false,
      };
      const rig = createMountainBirdRig(entity, i, terrain, rng);
      const wr: WildlifeRuntime = { entity, bird: rig };
      this.wildlife.push(entity);
      this.wildlifeRuntimes.push(wr);
      this.birdRuntimes.push(wr);
    }
    syncBirdInstanceMatrices(this.birdFlock, this.birdRuntimes);

    // -----------------------------------------------------------------------
    // 3. SIXTEEN VISIBLE ALPINE LAKE TROUT + FLOATING DEAD FISH SLOTS — 2 INSTANCED MESHES (2 DC!)
    // Includes dedicated deep drowned-pine underwater school + clear south-shore shallows school!
    // -----------------------------------------------------------------------
    this.fishSchool = createFishInstancedSchool(MAX_FISH_SLOTS);
    this.wildlifeGroup.add(this.fishSchool.bodyInstanced, this.fishSchool.tailInstanced);

    for (let i = 0; i < LIVING_FISH_COUNT; i++) {
      const entity: WildlifeEntity = {
        id: `wildlife_fish_${i + 1}`,
        species: 'fish',
        x: WORLD_CONFIG.LAKE_CENTER.x,
        y: WORLD_CONFIG.LAKE_LEVEL - 0.55,
        z: WORLD_CONFIG.LAKE_CENTER.z,
        rotationY: rng() * Math.PI * 2,
        state: 'wandering',
        health: 1,
        maxHealth: 1,
        velocityX: 0,
        velocityZ: 0,
        animPhase: rng() * Math.PI * 2,
        harvested: false,
      };
      const rig = createLakeFishRig(entity, i, terrain, rng);
      const wr: WildlifeRuntime = { entity, fish: rig };
      this.wildlife.push(entity);
      this.wildlifeRuntimes.push(wr);
      this.fishRuntimes.push(wr);
    }
    syncFishInstanceMatrices(this.fishSchool, this.fishRuntimes);
  }

  /**
   * Synchronizes placed structures -> creates/updates/removes volumetric campfire visuals (castShadow = false ALWAYS!).
   * Prevents double overlapping flames on Frostspire Summit when the unified colossal Summit Beacon is already lit!
   */
  public syncStructures(structures: PlacedStructure[]): void {
    if (!this.assets) return;
    const smokeTex = this.smokeTex || createSoftSmokeTexture();
    const existingIds = new Set<string>();

    let litCampfireNearSummit = false;
    const sx = this.summitBeaconPos.x;
    const sz = this.summitBeaconPos.z;

    for (const s of structures) {
      if (s.type !== 'campfire') continue;
      existingIds.add(s.id);
      const distToSummit = Math.hypot(s.x - sx, s.z - sz);
      const distToCanonicalSummit = Math.hypot(s.x - -64, s.z - -78);
      if (s.lit && s.fuel > 0 && (distToSummit < 13.5 || distToCanonicalSummit < 12.0)) {
        litCampfireNearSummit = true;
      }
      if (!this.campfires.has(s.id)) {
        const visual = createCampfireVisual(
          s,
          smokeTex,
          this.sparkTex,
          this.assets.terrain?.rock?.albedo ?? null,
          this.assets.bark?.albedo ?? null,
          this.assets.models?.fire_pit ?? null,
          { isSummitBeacon: false, terrain: this.terrain }
        );
        this.campfiresGroup.add(visual.group);
        this.campfires.set(s.id, visual);
      }
      // Avoid double overlapping fire right on top of the colossal Frostspire Summit Beacon brazier!
      const visual = this.campfires.get(s.id)!;
      const overlapsSummitBeacon = this.summitBeaconLit && distToSummit < 3.8;
      visual.group.visible = !overlapsSummitBeacon;
    }

    for (const [id, cf] of this.campfires.entries()) {
      if (!existingIds.has(id)) {
        this.campfiresGroup.remove(cf.group);
        disposeCampfireVisual(cf);
        this.campfires.delete(id);
      }
    }

    if (litCampfireNearSummit && !this.summitBeaconLit) {
      this.setSummitBeaconLit(true);
    } else if (this.summitBeaconLit || this.summitBeaconVisual) {
      this.syncSummitBeaconVisual();
    }
  }

  private syncSummitBeaconVisual(): void {
    if (!this.assets) return;
    if (this.summitBeaconLit) {
      if (!this.summitBeaconVisual) {
        const smokeTex = this.smokeTex || createSoftSmokeTexture();
        const bp = this.summitBeaconPos;
        const beaconStructure: PlacedStructure = {
          id: 'frostspire_summit_beacon',
          type: 'campfire',
          x: bp.x,
          y: bp.y,
          z: bp.z,
          rotationY: 0,
          fuel: 1.0,
          lit: true,
          warmthRadius: 13.0,
          heatOutput: 1.0,
        };
        this.summitBeaconVisual = createCampfireVisual(
          beaconStructure,
          smokeTex,
          this.sparkTex,
          this.assets.terrain?.rock?.albedo ?? null,
          this.assets.bark?.albedo ?? null,
          this.assets.models?.fire_pit ?? null,
          { isSummitBeacon: true, terrain: this.terrain }
        );
        this.campfiresGroup.add(this.summitBeaconVisual.group);
      }
      this.summitBeaconVisual.group.visible = true;
      // Hide any overlapping personal campfire right on top of the ancient summit brazier
      for (const cf of this.campfires.values()) {
        if (Math.hypot(cf.group.position.x - this.summitBeaconPos.x, cf.group.position.z - this.summitBeaconPos.z) < 3.8) {
          cf.group.visible = false;
        }
      }
    } else if (this.summitBeaconVisual) {
      this.campfiresGroup.remove(this.summitBeaconVisual.group);
      disposeCampfireVisual(this.summitBeaconVisual);
      this.summitBeaconVisual = null;
      for (const cf of this.campfires.values()) {
        cf.group.visible = true;
      }
    }
  }

  public spawnWoodChips(pos: Vec3, dir: Vec3, count = 12): void {
    this.weatherVfx?.spawnWoodChips(pos, dir, count);
  }

  public spawnTreeFallBurst(pos: Vec3): void {
    this.weatherVfx?.spawnTreeFallBurst(pos);
  }

  public spawnSmokeBurst(pos: Vec3): void {
    this.weatherVfx?.spawnSmokeBurst(pos);
  }

  public spawnRipple(pos: Vec3): void {
    this.weatherVfx?.spawnRipple(pos);
  }

  /**
   * Spawns a crisp water splash burst + expanding ripple on Mirrorwater Tarn surface.
   */
  public spawnWaterSplashBurst(pos: Vec3): void {
    this.weatherVfx?.spawnWaterSplashBurst(pos);
  }

  public spawnDiscoveryGlow(pos: Vec3): void {
    this.weatherVfx?.spawnDiscoveryGlow(pos);
  }

  /**
   * Shoots/kills a lake fish -> spawns crisp water splash burst + floats the dead fish BELLY-UP on the lake
   * surface for 20s before sinking so the player can wade up and press [E] to collect it!
   */
  public killFish(id: string): WildlifeEntity | null {
    const rt = this.fishRuntimes.find((r) => r.entity.id === id);
    if (!rt || !rt.fish) return null;
    const e = rt.entity;
    const rig = rt.fish;
    if (rig.isFloatingDead && e.state === 'dead') return e;

    e.health = 0;
    e.state = 'dead';
    e.harvested = false;
    e.velocityX = 0;
    e.velocityZ = 0;
    e.y = WORLD_CONFIG.LAKE_LEVEL + 0.035;
    rig.isFloatingDead = true;
    rig.deadFloatTimer = 20.0;
    rig.sinkOffsetY = 0;
    rig.driftX = (Math.random() - 0.5) * 0.25;
    rig.driftZ = (Math.random() - 0.5) * 0.25;
    rig.nextRippleTimer = 1.2;

    this.spawnWaterSplashBurst({ x: e.x, y: WORLD_CONFIG.LAKE_LEVEL + 0.03, z: e.z });
    return e;
  }

  /**
   * Spawns an additional belly-up floating dead fish on Mirrorwater Tarn surface (20s before sinking)
   * so player can wade up and press [E] to collect it!
   */
  public spawnFloatingDeadFish(pos: Vec3): WildlifeEntity | null {
    if (!this.terrain) return null;

    // Ensure position is genuinely on lake surface water (clamp slightly toward lake center if on dry edge)
    let fx = pos.x;
    let fz = pos.z;
    if (this.terrain.getWaterDepth(fx, fz) < 0.08) {
      fx = THREE.MathUtils.lerp(fx, WORLD_CONFIG.LAKE_CENTER.x, 0.14);
      fz = THREE.MathUtils.lerp(fz, WORLD_CONFIG.LAKE_CENTER.z, 0.14);
    }

    // Find a free fish slot in [LIVING_FISH_COUNT..MAX_FISH_SLOTS-1] (slots 0..LIVING_FISH_COUNT-1 belong to living trout!)
    let chosenSlot = -1;
    for (let slot = LIVING_FISH_COUNT; slot < MAX_FISH_SLOTS; slot++) {
      const occupied = this.fishRuntimes.some(
        (r) => r.fish && r.fish.slotIndex === slot && !r.entity.harvested
      );
      if (!occupied) {
        chosenSlot = slot;
        break;
      }
    }
    if (chosenSlot === -1) {
      // Recycle oldest floating dead fish slot if all 4 are full
      const oldest = this.fishRuntimes.find(
        (r) => r.fish && r.fish.slotIndex >= LIVING_FISH_COUNT && r.entity.state === 'dead'
      );
      if (oldest && oldest.fish) {
        chosenSlot = oldest.fish.slotIndex;
        oldest.entity.harvested = true;
        oldest.entity.state = 'harvested';
        oldest.fish.isFloatingDead = false;
      } else {
        return null;
      }
    }

    const entity: WildlifeEntity = {
      id: `wildlife_fish_float_${this.floatingFishSeq++}`,
      species: 'fish',
      x: fx,
      y: WORLD_CONFIG.LAKE_LEVEL + 0.035,
      z: fz,
      rotationY: Math.random() * Math.PI * 2,
      state: 'dead',
      health: 0,
      maxHealth: 1,
      velocityX: 0,
      velocityZ: 0,
      animPhase: 0,
      harvested: false,
    };

    const rig: FishRig = {
      slotIndex: chosenSlot,
      bodyScale: 1.24,
      orbitRadiusX: 0,
      orbitRadiusZ: 0,
      centerX: fx,
      centerZ: fz,
      depthOffset: 0,
      swimSpeed: 0,
      swimPhase: 0,
      nextRippleTimer: 1.0,
      spookTimer: 0,
      deadFloatTimer: 20.0,
      isFloatingDead: true,
      sinkOffsetY: 0,
      driftX: (Math.random() - 0.5) * 0.22,
      driftZ: (Math.random() - 0.5) * 0.22,
      tailWagAngle: 0,
    };

    const wr: WildlifeRuntime = { entity, fish: rig };
    this.wildlife.push(entity);
    this.fishRuntimes.push(wr);
    this.spawnWaterSplashBurst({ x: fx, y: WORLD_CONFIG.LAKE_LEVEL + 0.03, z: fz });
    if (this.fishSchool) syncFishInstanceMatrices(this.fishSchool, this.fishRuntimes);
    return entity;
  }

  /**
   * Returns all currently floating dead fish entities on Mirrorwater Tarn ready to be waded up and collected with [E].
   */
  public getFloatingDeadFish(): WildlifeEntity[] {
    const out: WildlifeEntity[] = [];
    for (let i = 0; i < this.wildlife.length; i++) {
      const w = this.wildlife[i];
      if (w.species === 'fish' && w.state === 'dead' && !w.harvested) {
        out.push(w);
      }
    }
    return out;
  }

  /**
   * Returns all active, non-harvested deer solid colliders (living & downed corpses)
   * so `PhysicsController.setWildlifeColliders()` prevents players from walking through deer!
   */
  public getWildlifeColliders(): Array<{
    id: string;
    species: 'deer';
    x: number;
    y: number;
    z: number;
    radius: number;
    height: number;
    state: WildlifeEntity['state'];
    harvested: boolean;
  }> {
    const out: Array<{
      id: string;
      species: 'deer';
      x: number;
      y: number;
      z: number;
      radius: number;
      height: number;
      state: WildlifeEntity['state'];
      harvested: boolean;
    }> = [];
    for (let i = 0; i < this.wildlifeRuntimes.length; i++) {
      const wr = this.wildlifeRuntimes[i];
      if (!wr.deer) continue;
      const e = wr.entity;
      if (e.harvested || e.state === 'harvested') continue;
      const isDead = e.state === 'dead';
      const sc = wr.deer.baseScale;
      out.push({
        id: e.id,
        species: 'deer',
        x: e.x,
        y: e.y,
        z: e.z,
        radius: (isDead ? 0.64 : 0.56) * sc,
        height: (isDead ? 0.52 : 1.42) * sc,
        state: e.state,
        harvested: false,
      });
    }
    return out;
  }

  /**
   * Returns all currently downed, unharvested deer & bird corpses resting on the grass waiting for `[E]` loot!
   */
  public getHarvestableWildlife(): WildlifeEntity[] {
    const out: WildlifeEntity[] = [];
    for (let i = 0; i < this.wildlife.length; i++) {
      const w = this.wildlife[i];
      if ((w.species === 'deer' || w.species === 'bird') && w.state === 'dead' && !w.harvested) {
        out.push(w);
      }
    }
    return out;
  }

  /**
   * Kills a deer, bird, or fish WITHOUT immediately hiding it!
   * - Deer: collapses naturally onto its side on the grass & stays visibly present (`state = 'dead', harvested = false`) for 120s until player walks up & presses `[E]` to harvest!
   * - Bird: glides down onto dry grass & stays visibly present (`state = 'dead', harvested = false`) for 120s until player presses `[E]`!
   * - Fish: floats belly-up on Mirrorwater Tarn surface for 20s until player wades up & presses `[E]`!
   */
  public killWildlife(id: string): WildlifeEntity | null {
    const entity = this.wildlife.find((w) => w.id === id);
    if (!entity) return null;
    const rt = this.wildlifeRuntimes.find((r) => r.entity.id === id);

    if (entity.species === 'fish') {
      return this.killFish(id);
    }

    entity.health = 0;
    entity.state = 'dead';
    entity.harvested = false;
    entity.velocityX = 0;
    entity.velocityZ = 0;

    if (entity.species === 'deer' && rt?.deer) {
      rt.deer.wasDead = true;
      rt.deer.corpseTimer = 120.0;
      rt.deer.collapseProgress = 0;
      rt.deer.deadRoll = 0;
      rt.deer.root.visible = true;
      if (this.terrain) {
        const gy = Math.max(0.48, this.terrain.getHeight(entity.x, entity.z));
        if (this.terrain.getWaterDepth(entity.x, entity.z) > 0.002 || this.terrain.getLakeSignedDistance(entity.x, entity.z) < 1.45) {
          const safe = findNearestDryDeerSpot(this.terrain, entity.x, entity.z);
          entity.x = safe.x;
          entity.z = safe.z;
          entity.y = this.terrain.getHeight(safe.x, safe.z);
        } else {
          entity.y = gy;
        }
        rt.deer.root.position.set(entity.x, entity.y + 0.08 * rt.deer.baseScale, entity.z);
      }
    } else if (entity.species === 'bird' && rt?.bird) {
      rt.bird.wasDead = true;
      rt.bird.corpseTimer = 120.0;
      rt.bird.hasFallTarget = false;
      rt.bird.startleTimer = 0;
    }
    return entity;
  }

  /**
   * Harvests (loots) a downed wildlife entity when the player walks up and presses `[E]`!
   * CRITICAL FIX (R3 Reviewer B): If called on a STILL-LIVING deer, bird, or fish (e.g. an arrow kill path),
   * DO NOT vanish it! Instead transition it to a visible dead corpse on the ground (or floating dead fish)
   * so the player can genuinely walk up and press `[E]` to harvest it!
   */
  public harvestWildlife(id: string): void {
    const entity = this.wildlife.find((w) => w.id === id);
    if (!entity) return;

    const rt = this.wildlifeRuntimes.find((r) => r.entity.id === id);
    if (entity.species === 'fish') {
      if (rt?.fish && (rt.fish.isFloatingDead || entity.state === 'dead')) {
        // Player waded up and collected the floating dead fish! Play gentle scoop ripple & hide it!
        this.spawnRipple({ x: entity.x, y: WORLD_CONFIG.LAKE_LEVEL + 0.03, z: entity.z });
        entity.harvested = true;
        entity.state = 'harvested';
        rt.fish.isFloatingDead = false;
        rt.fish.deadFloatTimer = 0;
        if (this.fishSchool) syncFishInstanceMatrices(this.fishSchool, this.fishRuntimes);
      } else {
        // Living fish was shot via harvestWildlife(id)! Spawn water splash burst + floating belly-up dead fish for 20s!
        this.killFish(id);
      }
      return;
    }

    // CRITICAL CORPSE PERSISTENCE FIX:
    // If animal is still alive (shot via legacy arrow-hit call), kill it cleanly onto the ground WITHOUT hiding it!
    if (entity.state !== 'dead' && entity.health > 0) {
      this.killWildlife(id);
      return;
    }

    // Player walked up to the dead corpse and pressed [E] to harvest!
    entity.harvested = true;
    entity.state = 'harvested';

    if (rt?.deer) {
      rt.deer.corpseTimer = 0;
      rt.deer.root.visible = false;
    }
    if (rt?.bird) {
      rt.bird.corpseTimer = 0;
      if (entity.y > 1.2) this.weatherVfx?.spawnSmokeBurst({ x: entity.x, y: entity.y, z: entity.z });
      if (this.birdFlock) syncBirdInstanceMatrices(this.birdFlock, this.birdRuntimes);
    }
  }

  /**
   * Supports optional 7th argument options (torchLit, ambientTempC, inShelter, dryingSteam, nearestFirePos, etc.)
   * while staying 100% backwards-compatible with the original 6-argument GameEngine.update(...) call!
   */
  public update(
    dt: number,
    elapsed: number,
    atmo: AtmosphereState,
    playerPos: Vec3,
    structures: PlacedStructure[],
    quality: QualityPreset,
    options?: VfxUpdateOptions
  ): void {
    if (!this.terrain) return;

    if (options?.summitBeaconPos) {
      const rawSp = options.summitBeaconPos;
      // Trust exact custom summit brazier coordinates (e.g. -57.6, -73.9 or -62.8, -76.5) directly!
      const isCanonicalDefault = Math.hypot(rawSp.x - -64, rawSp.z - -78) < 0.25;
      if (!isCanonicalDefault) {
        this.summitBeaconPosExplicit = true;
        const sp = { x: rawSp.x, y: this.terrain.getHeight(rawSp.x, rawSp.z), z: rawSp.z };
        if (Math.hypot(sp.x - this.summitBeaconPos.x, sp.z - this.summitBeaconPos.z) > 0.25) {
          this.summitBeaconPos = { x: sp.x, y: sp.y, z: sp.z };
          if (this.summitBeaconVisual) {
            this.summitBeaconVisual.group.position.set(this.summitBeaconPos.x, this.summitBeaconPos.y, this.summitBeaconPos.z);
          }
        }
      }
    } else if (!this.summitBeaconPosExplicit) {
      this.summitSyncTimer -= dt;
      if (this.summitSyncTimer <= 0) {
        this.summitSyncTimer = 0.5;
        this.tryAutoSyncSummitFromScene();
      }
    }

    const atmoExt = atmo as AtmosphereState & { torchLit?: boolean; ambientTempC?: number };
    if (options?.torchLit !== undefined) {
      this.torchLit = options.torchLit;
    } else if (atmoExt.torchLit !== undefined) {
      this.torchLit = atmoExt.torchLit;
    }

    this.syncStructures(structures);

    // Track smoothed player speed & movement heading
    const dx = playerPos.x - this.prevPlayerPos.x;
    const dz = playerPos.z - this.prevPlayerPos.z;
    const frameSpeed =
      options?.playerSpeed !== undefined
        ? Math.max(0, options.playerSpeed)
        : Math.hypot(dx, dz) / Math.max(dt, 0.001);
    this.estPlayerSpeed += (Math.min(12, frameSpeed) - this.estPlayerSpeed) * Math.min(1, dt * 8);
    if (Math.hypot(dx, dz) > 0.004) {
      const moveYaw = Math.atan2(-dx, -dz);
      let diff = (moveYaw - this.estPlayerYaw) % (Math.PI * 2);
      if (diff > Math.PI) diff -= Math.PI * 2;
      if (diff < -Math.PI) diff += Math.PI * 2;
      this.estPlayerYaw += diff * Math.min(1, dt * 6);
    }
    this.prevPlayerPos.x = playerPos.x;
    this.prevPlayerPos.y = playerPos.y;
    this.prevPlayerPos.z = playerPos.z;

    this.camPosScratch.set(playerPos.x, playerPos.y + 1.6, playerPos.z);

    // 1. Update all active campfires (layered blackbody flame, glowing charred logs, tiny 6.5px embers, rain steam hiss!)
    for (let i = 0; i < structures.length; i++) {
      const s = structures[i];
      if (s.type !== 'campfire') continue;
      const cf = this.campfires.get(s.id);
      if (cf && cf.group.visible) {
        updateCampfireVisual(cf, s, dt, elapsed, atmo, this.camPosScratch);
      }
    }

    // 1b. Update unified colossal 5m Frostspire Summit Beacon when lit!
    if (this.summitBeaconVisual && this.summitBeaconLit) {
      const bp = this.summitBeaconPos;
      const beaconStruct: PlacedStructure = {
        id: 'frostspire_summit_beacon',
        type: 'campfire',
        x: bp.x,
        y: bp.y,
        z: bp.z,
        rotationY: 0,
        fuel: 1.0,
        lit: true,
        warmthRadius: 13.0,
        heatOutput: 1.0,
      };
      updateCampfireVisual(this.summitBeaconVisual, beaconStruct, dt, elapsed, atmo, this.camPosScratch);
    }

    // 2. Update living wildlife (6 sculpted dry-land Alpine Red Deer, 9 instanced Birds, 8+ instanced Lake Trout!)
    const onWildlifeSound = options?.onWildlifeSound ?? this.externalWildlifeSoundCallback ?? this.handleWildlifeSound;
    const ctx = this.wildlifeCtx;
    ctx.campfires = structures;
    ctx.torchLit = this.torchLit;
    ctx.summitBeaconLit = this.summitBeaconLit;
    ctx.summitBeaconPos = this.summitBeaconPos;
    ctx.onWildlifeSound = onWildlifeSound;

    for (let i = 0; i < this.wildlifeRuntimes.length; i++) {
      const wr = this.wildlifeRuntimes[i];
      if (wr.deer) {
        // Auto-detect external arrow kill (w.state = 'dead' or health <= 0) -> persist visibly on grass waiting for [E]!
        if (!wr.entity.harvested) {
          if ((wr.entity.state === 'dead' || wr.entity.health <= 0) && !wr.deer.wasDead) {
            this.killWildlife(wr.entity.id);
          } else if (wr.entity.harvested && wr.entity.state !== 'harvested') {
            wr.entity.state = 'harvested';
          }
        }
        updateDeerRuntime(
          wr,
          dt,
          elapsed,
          atmo,
          playerPos,
          this.estPlayerSpeed,
          this.terrain,
          this.emitFishRipple,
          ctx,
          this.deerPalette
        );
      } else if (wr.bird) {
        // Auto-detect external arrow kill -> bird glides onto grass & persists visibly waiting for [E]!
        if (!wr.entity.harvested) {
          if ((wr.entity.state === 'dead' || wr.entity.health <= 0) && !wr.bird.wasDead) {
            this.killWildlife(wr.entity.id);
          } else if (wr.entity.harvested && wr.entity.state !== 'harvested') {
            wr.entity.state = 'harvested';
          }
        }
        updateBirdRuntime(wr, dt, elapsed, atmo, playerPos, this.terrain, ctx);
      } else if (wr.fish) {
        // Auto-detect external transition of living fish to 'dead' -> trigger splash + 20s belly-up float!
        if (wr.entity.state === 'dead' && !wr.fish.isFloatingDead && !wr.entity.harvested) {
          this.killFish(wr.entity.id);
        }
        updateFishRuntime(wr, dt, elapsed, playerPos, this.terrain, this.emitFishRipple);
      }
    }

    // Sync instanced contact shadows for all 6 deer (1 DC total!) — slope-aligned & anchored cleanly to meadow grass!
    if (this.deerContactShadows) {
      const cs = this.deerContactShadows;
      const csMat = cs.mesh.material as THREE.MeshBasicMaterial;
      const isOvercastOrNight = atmo.isNight || atmo.rainIntensity > 0.25 || atmo.cloudCover > 0.72;
      csMat.opacity = atmo.isNight ? 0.46 : isOvercastOrNight ? 0.56 : 0.68;

      let shadowIdx = 0;
      for (let i = 0; i < this.wildlifeRuntimes.length && shadowIdx < cs.count; i++) {
        const wr = this.wildlifeRuntimes[i];
        if (!wr.deer) continue;
        const e = wr.entity;
        const rig = wr.deer;
        if (e.state === 'harvested' || e.harvested || !rig.root.visible) {
          cs.dummy.position.set(0, -100, 0);
          cs.dummy.rotation.set(0, 0, 0);
          cs.dummy.scale.setScalar(0.001);
        } else {
          const gy = this.terrain.getHeight(e.x, e.z);
          const fwdX = Math.sin(e.rotationY) * 0.56;
          const fwdZ = Math.cos(e.rotationY) * 0.56;
          const hFront = this.terrain.getHeight(e.x + fwdX, e.z + fwdZ);
          const hBack = this.terrain.getHeight(e.x - fwdX, e.z - fwdZ);
          const leftX = Math.cos(e.rotationY) * 0.42;
          const leftZ = -Math.sin(e.rotationY) * 0.42;
          const hLeft = this.terrain.getHeight(e.x - leftX, e.z - leftZ);
          const hRight = this.terrain.getHeight(e.x + leftX, e.z + leftZ);
          const pitch = THREE.MathUtils.clamp((hBack - hFront) * 0.48, -0.28, 0.28);
          const roll = THREE.MathUtils.clamp((hRight - hLeft) * 0.48, -0.28, 0.28);
          const deadScaleX = e.state === 'dead' ? 1.32 : 1.0;
          const deadScaleZ = e.state === 'dead' ? 1.18 : 1.0;
          cs.dummy.position.set(e.x, gy + 0.058, e.z);
          cs.dummy.rotation.set(pitch, e.rotationY, roll, 'YXZ');
          cs.dummy.scale.set(rig.baseScale * deadScaleX, 1, rig.baseScale * deadScaleZ);
        }
        cs.dummy.updateMatrix();
        cs.mesh.setMatrixAt(shadowIdx++, cs.dummy.matrix);
      }
      cs.mesh.instanceMatrix.needsUpdate = true;
    }

    // Sync instanced bird flock (2 DC total!) & instanced fish school + floating dead fish (2 DC total!)
    if (this.birdFlock) syncBirdInstanceMatrices(this.birdFlock, this.birdRuntimes);
    if (this.fishSchool) syncFishInstanceMatrices(this.fishSchool, this.fishRuntimes);

    // 3. Update weather & burst VFX (dark-steel rain, snow, 2.5px shoreline fireflies, wet-clothing drying steam!)
    if (this.weatherVfx) {
      const pp = this.pseudoPlayer;
      pp.position.x = playerPos.x;
      pp.position.y = playerPos.y;
      pp.position.z = playerPos.z;
      pp.yaw = this.estPlayerYaw;
      pp.speed = this.estPlayerSpeed;
      pp.sprinting = options?.sprinting ?? this.estPlayerSpeed > 4.5;
      pp.swimming = options?.swimming ?? atmo.isUnderwater;
      const posExt = playerPos as Vec3 & { inShelter?: boolean };
      pp.inShelter = options?.inShelter ?? Boolean(posExt.inShelter);
      pp.crouching = false;

      // Find nearest lit campfire for automatic wet-clothing drying steam detection if not explicitly supplied
      let firePosForSteam = options?.nearestFirePos;
      if (!firePosForSteam) {
        let bestDist = 4.8;
        for (let i = 0; i < structures.length; i++) {
          const s = structures[i];
          if (s.type === 'campfire' && s.lit && s.fuel > 0) {
            const d = Math.hypot(playerPos.x - s.x, playerPos.z - s.z);
            if (d < bestDist) {
              bestDist = d;
              this.nearestFireScratch.x = s.x;
              this.nearestFireScratch.y = s.y;
              this.nearestFireScratch.z = s.z;
              firePosForSteam = this.nearestFireScratch;
            }
          }
        }
      }

      const ambientTempC = options?.ambientTempC ?? atmoExt.ambientTempC;
      this.weatherVfx.update(
        dt,
        elapsed,
        atmo,
        pp,
        this.camPosScratch,
        quality,
        ambientTempC,
        options?.dryingSteam,
        firePosForSteam,
        options?.playerWetness
      );
    }
  }

  public reset(): void {
    for (const cf of this.campfires.values()) {
      this.campfiresGroup.remove(cf.group);
      disposeCampfireVisual(cf);
    }
    this.campfires.clear();

    if (this.summitBeaconVisual) {
      this.campfiresGroup.remove(this.summitBeaconVisual.group);
      disposeCampfireVisual(this.summitBeaconVisual);
      this.summitBeaconVisual = null;
    }
    this.summitBeaconLit = false;
    this.torchLit = false;
    this.pendingWildlifeSounds.length = 0;
    this.floatingFishSeq = 1;
    this.setHiddenInReflection(false);
    this.weatherVfx?.clearAll();

    // Remove any spawned floating dead fish beyond the initial living trout count
    this.fishRuntimes = this.fishRuntimes.filter((r) => r.fish && r.fish.slotIndex < LIVING_FISH_COUNT);
    this.wildlife = this.wildlife.filter((w) => !w.id.startsWith('wildlife_fish_float_'));

    // Restore all 6 deer, 9 birds, and 16 trout to pristine dry-land / soaring / swimming starting state!
    for (let i = 0; i < this.wildlife.length; i++) {
      const snap = this.initialWildlifeSnapshots[i];
      if (snap) {
        this.wildlife[i] = { ...snap };
        const wr = this.wildlifeRuntimes.find((r) => r.entity.id === snap.id);
        if (wr) {
          wr.entity = this.wildlife[i];
          wr.entity.harvested = false;
          if (wr.entity.species === 'deer' && wr.deer) {
            wr.entity.state = i % 2 === 0 ? 'grazing' : 'wandering';
            wr.deer.root.visible = true;
            wr.deer.root.position.set(snap.x, snap.y, snap.z);
            wr.deer.root.rotation.set(0, snap.rotationY, 0);
            wr.deer.bodyGroup.rotation.set(0, 0, 0);
            wr.deer.deadRoll = 0;
            wr.deer.corpseTimer = 0;
            wr.deer.wasDead = false;
            wr.deer.collapseProgress = 0;
            wr.deer.bones[0].position.y = 0;
            wr.deer.bones[0].rotation.set(0, 0, 0);
            wr.deer.bones[1].rotation.set(0, 0, 0);
            wr.deer.bones[2].rotation.set(0, 0, 0);
            wr.deer.fleeTargetAngle = snap.rotationY;
            wr.deer.fleeDuration = 0;
            wr.deer.startleFleeTimer = 0;
            wr.deer.hoofStepTimer = 0.2;
          } else if (wr.entity.species === 'bird' && wr.bird) {
            wr.entity.state = 'soaring';
            wr.entity.x = snap.x;
            wr.entity.y = snap.y;
            wr.entity.z = snap.z;
            wr.bird.startleTimer = 0;
            wr.bird.startleSoundCooldown = 0;
            wr.bird.lakeCrossingTimer = 0;
            wr.bird.lastHealth = snap.health;
            wr.bird.orbitAltitude = wr.bird.baseAltitude;
            wr.bird.tumbleRotX = 0;
            wr.bird.tumbleRotZ = 0;
            wr.bird.currentFlapAngle = 0.15;
            wr.bird.bankAngle = 0;
            wr.bird.corpseTimer = 0;
            wr.bird.wasDead = false;
            wr.bird.hasFallTarget = false;
          } else if (wr.entity.species === 'fish' && wr.fish) {
            wr.entity.state = 'wandering';
            wr.entity.x = snap.x;
            wr.entity.y = snap.y;
            wr.entity.z = snap.z;
            wr.fish.spookTimer = 0;
            wr.fish.isFloatingDead = false;
            wr.fish.deadFloatTimer = 0;
            wr.fish.sinkOffsetY = 0;
          }
        }
      }
    }
    if (this.birdFlock) syncBirdInstanceMatrices(this.birdFlock, this.birdRuntimes);
    if (this.fishSchool) syncFishInstanceMatrices(this.fishSchool, this.fishRuntimes);
  }

  private clearAllSceneObjects(): void {
    for (const cf of this.campfires.values()) {
      disposeCampfireVisual(cf);
    }
    this.campfires.clear();

    if (this.summitBeaconVisual) {
      disposeCampfireVisual(this.summitBeaconVisual);
      this.summitBeaconVisual = null;
    }

    while (this.campfiresGroup.children.length > 0) {
      this.campfiresGroup.remove(this.campfiresGroup.children[0]);
    }

    if (this.birdFlock) {
      for (const g of this.birdFlock.ownedGeometries) g.dispose();
      for (const m of this.birdFlock.ownedMaterials) m.dispose();
      this.birdFlock = null;
    }

    if (this.fishSchool) {
      for (const g of this.fishSchool.ownedGeometries) g.dispose();
      for (const m of this.fishSchool.ownedMaterials) m.dispose();
      this.fishSchool = null;
    }

    while (this.wildlifeGroup.children.length > 0) {
      const c = this.wildlifeGroup.children[0];
      this.wildlifeGroup.remove(c);
      c.traverse((o) => {
        if (o instanceof THREE.SkinnedMesh) {
          o.geometry.dispose();
          o.skeleton.dispose();
        } else if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          if (Array.isArray(o.material)) o.material.forEach((m) => m.dispose());
          else o.material.dispose();
        }
      });
    }
    this.deerContactShadows = null;

    if (this.deerPalette) {
      this.deerPalette.coat.dispose();
      this.deerPalette.antler.dispose();
      this.deerPalette.dark.dispose();
      for (const t of this.deerPalette.ownedTextures) t.dispose();
      this.deerPalette = null;
    }

    if (this.weatherVfx) {
      this.reflectionHiddenGroup.remove(this.weatherVfx.group);
      this.weatherVfx = null;
    }
  }
}
