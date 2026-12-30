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
  WildlifeRuntime,
  createAlpineDeer,
  createDeerSharedPalette,
  createLakeFish,
  createMountainBird,
  findNearestDryDeerSpot,
  startleNearbyWildlife,
  updateWildlifeRuntime,
  type DeerSharedPalette,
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
  private summitBeaconPos: Vec3 = { x: -64, y: 34.0, z: -78 };
  private torchLit = false;
  private externalWildlifeSoundCallback:
    | ((sound: 'deer_step' | 'bird_startle', x: number, y: number, z: number, volume?: number) => void)
    | null = null;

  private wildlifeRuntimes: WildlifeRuntime[] = [];
  private initialWildlifeSnapshots: WildlifeEntity[] = [];
  private deerPalette: DeerSharedPalette | null = null;

  private smokeTex: THREE.Texture | null = null;
  private sparkTex: THREE.Texture | null = null;

  // Smooth player motion estimation (reused scratch objects, zero per-frame GC)
  private prevPlayerPos: Vec3 = { x: WORLD_CONFIG.SPAWN_POS.x, y: 6.5, z: WORLD_CONFIG.SPAWN_POS.z };
  private estPlayerSpeed = 0;
  private estPlayerYaw = WORLD_CONFIG.SPAWN_YAW;
  private readonly camPosScratch = new THREE.Vector3();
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

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'VfxAndWildlifeSystem';
    this.campfiresGroup.name = 'CampfiresVfx';
    this.wildlifeGroup.name = 'WildlifeEcosystem';
    this.reflectionHiddenGroup = new THREE.Group();
    this.reflectionHiddenGroup.name = 'VfxReflectionHiddenGroup';
    this.group.add(this.campfiresGroup, this.wildlifeGroup, this.reflectionHiddenGroup);
  }

  public init(terrain: ITerrainSystem, assets: LoadedAssets): void {
    this.terrain = terrain;
    this.assets = assets;
    this.clearAllSceneObjects();

    this.wildlife = [];
    this.wildlifeRuntimes = [];
    this.initialWildlifeSnapshots = [];
    this.pendingWildlifeSounds = [];
    this.campfires.clear();
    this.summitBeaconVisual = null;
    this.summitBeaconLit = false;
    this.torchLit = false;

    // Resolve exact Frostspire Summit Beacon ground position
    const summitLm = DEFAULT_LANDMARKS.find((l) => l.id === 'frostspire_summit');
    const sx = summitLm ? summitLm.position.x : -64;
    const sz = summitLm ? summitLm.position.z : -78;
    this.summitBeaconPos = { x: sx, y: terrain.getHeight(sx, sz), z: sz };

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

  /**
   * Ignites or extinguishes the dramatic 4.5m-tall Frostspire Summit signal beacon fire!
   */
  public setSummitBeaconLit(lit: boolean): void {
    const prev = this.summitBeaconLit;
    this.summitBeaconLit = lit;
    if (lit && !prev) {
      // Dramatic ignition startles the alpine eagles circling Frostspire Summit!
      this.startleWildlife(this.summitBeaconPos, 46);
    }
    this.syncSummitBeaconVisual();
  }

  public isSummitBeaconLit(): boolean {
    return this.summitBeaconLit;
  }

  /**
   * Updates whether the player's pine-resin torch is currently burning (deer avoid torchlight day & night!).
   */
  public setTorchLit(lit: boolean): void {
    this.torchLit = lit;
  }

  /**
   * Hides or restores weather/mist/rain/snow/discovery glows during planar lake reflections.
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
   * Startles nearby soaring birds into flight with 'bird_startle' and alerts/flees nearby deer.
   */
  public startleWildlife(pos: Vec3, radius = 22): void {
    startleNearbyWildlife(this.wildlifeRuntimes, pos, radius, this.handleWildlifeSound);
  }

  /**
   * Returns all currently burning campfires + Frostspire Summit Beacon for lake reflection & post-process heat shimmer.
   */
  public getFireLightSources(): FireLightSource[] {
    const sources: FireLightSource[] = [];
    for (const cf of this.campfires.values()) {
      if (cf.litFactor > 0.05 && cf.fuelFactor > 0.01) {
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
        pos: { x: p.x, y: p.y + 2.4, z: p.z },
        intensity: 2.2,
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
    // 1. SIX SCULPTED ALPINE RED DEER — STRICTLY ON DRY SUNLIT MEADOW HILLS!
    // Verified against TerrainSystem: waterDepth === 0 && lakeDistance > 6.0
    // -----------------------------------------------------------------------
    if (!this.deerPalette) {
      this.deerPalette = createDeerSharedPalette();
    }

    // Scenic dry-land alpine meadows surrounding Mirrorwater Tarn (all verified strictly dry!)
    const deerHomes: Array<{ x: number; z: number; rot: number }> = [
      { x: -12.0, z: 22.0, rot: 0.55 }, // Sunlit SW meadow below Spawn Overlook (lakeDist ~20.8m)
      { x: 16.0, z: 26.0, rot: 2.35 },  // Sunlit south meadow above Mirrorwater Tarn (lakeDist ~13.8m)
      { x: -24.0, z: 6.0, rot: 1.15 },  // Lush western meadow toward Standing Stones (lakeDist ~14.3m)
      { x: 50.0, z: 22.0, rot: -1.45 }, // Sunlit eastern lakeside meadow (lakeDist ~10.6m)
      { x: -10.0, z: -28.0, rot: 0.25 }, // NW meadow between lake & creek valley (lakeDist ~8.5m)
      { x: 56.0, z: -32.0, rot: -2.1 }, // Eastern terrace meadow near Surveyor Camp (lakeDist ~10.3m)
    ];

    for (let i = 0; i < deerHomes.length; i++) {
      const h = deerHomes[i];
      // Strictly verify dry land (waterDepth === 0 && lakeDistance > 6.0 && creekDistance > 4.5)!
      const dry = findNearestDryDeerSpot(terrain, h.x, h.z);
      const x = dry.x;
      const z = dry.z;
      const y = terrain.getHeight(x, z);

      const entity: WildlifeEntity = {
        id: `wildlife_deer_${i + 1}`,
        species: 'deer',
        x,
        y,
        z,
        rotationY: h.rot,
        state: i % 2 === 0 ? 'grazing' : 'wandering',
        health: 3,
        maxHealth: 3,
        velocityX: 0,
        velocityZ: 0,
        animPhase: rng() * Math.PI * 2,
        harvested: false,
      };
      const built = createAlpineDeer(entity, rng, this.deerPalette);
      built.group.position.set(x, y, z);
      built.group.rotation.y = h.rot;
      this.wildlifeGroup.add(built.group);
      this.wildlife.push(entity);
      this.wildlifeRuntimes.push({ entity, deer: built.rig });
    }

    // -----------------------------------------------------------------------
    // 2. NINE SLEEK FEATHERED MOUNTAIN BIRDS (Golden Eagles & Alpine Choughs!)
    // -----------------------------------------------------------------------
    for (let i = 0; i < 9; i++) {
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
      const built = createMountainBird(entity, i, terrain, rng);
      this.wildlifeGroup.add(built.group);
      this.wildlife.push(entity);
      this.wildlifeRuntimes.push({ entity, bird: built.rig });
    }

    // -----------------------------------------------------------------------
    // 3. EIGHT SLEEK ALPINE LAKE TROUT (Mirrorwater Tarn clear shallows!)
    // -----------------------------------------------------------------------
    for (let i = 0; i < 8; i++) {
      const entity: WildlifeEntity = {
        id: `wildlife_fish_${i + 1}`,
        species: 'fish',
        x: WORLD_CONFIG.LAKE_CENTER.x,
        y: WORLD_CONFIG.LAKE_LEVEL - 0.22,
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
      const built = createLakeFish(entity, i, rng);
      this.wildlifeGroup.add(built.group);
      this.wildlife.push(entity);
      this.wildlifeRuntimes.push({ entity, fish: built.rig });
    }
  }

  /**
   * Synchronizes placed structures -> creates/updates/removes volumetric campfire visuals (castShadow = false ALWAYS!).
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
      if (s.lit && s.fuel > 0 && Math.hypot(s.x - sx, s.z - sz) < 13.5) {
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
    }

    for (const [id, cf] of this.campfires.entries()) {
      if (!existingIds.has(id)) {
        this.campfiresGroup.remove(cf.group);
        disposeCampfireVisual(cf);
        this.campfires.delete(id);
      }
    }

    // Auto-ignite the epic Frostspire Summit Beacon if a lit campfire is placed right at Frostspire Summit!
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
          warmthRadius: 11.0,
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
    } else if (this.summitBeaconVisual) {
      this.campfiresGroup.remove(this.summitBeaconVisual.group);
      disposeCampfireVisual(this.summitBeaconVisual);
      this.summitBeaconVisual = null;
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

  public spawnDiscoveryGlow(pos: Vec3): void {
    this.weatherVfx?.spawnDiscoveryGlow(pos);
  }

  public harvestWildlife(id: string): void {
    const entity = this.wildlife.find((w) => w.id === id);
    if (!entity) return;
    entity.harvested = true;
    entity.state = 'harvested';

    const rt = this.wildlifeRuntimes.find((r) => r.entity.id === id);
    if (rt?.deer) rt.deer.root.visible = false;
    if (rt?.bird) {
      // Spawn delicate alpine feather/smoke puff when harvesting a hunted bird!
      if (entity.y > 1) this.weatherVfx?.spawnSmokeBurst({ x: entity.x, y: entity.y, z: entity.z });
      rt.bird.root.visible = false;
    }
    if (rt?.fish) {
      this.spawnRipple({ x: entity.x, y: WORLD_CONFIG.LAKE_LEVEL + 0.03, z: entity.z });
      rt.fish.root.visible = false;
    }
  }

  /**
   * Optional 7th argument supports torchLit, ambientTempC, summitBeaconPos, playerSpeed & onWildlifeSound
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

    // Optional external summit beacon position update
    if (options?.summitBeaconPos) {
      const sp = options.summitBeaconPos;
      if (Math.hypot(sp.x - this.summitBeaconPos.x, sp.z - this.summitBeaconPos.z) > 0.5) {
        this.summitBeaconPos = {
          x: sp.x,
          y: this.terrain.getHeight(sp.x, sp.z),
          z: sp.z,
        };
        if (this.summitBeaconVisual) {
          this.summitBeaconVisual.group.position.set(this.summitBeaconPos.x, this.summitBeaconPos.y, this.summitBeaconPos.z);
        }
      }
    }

    // Detect torchLit from options or atmosphere or explicit setTorchLit()
    const atmoExt = atmo as AtmosphereState & { torchLit?: boolean; ambientTempC?: number };
    if (options?.torchLit !== undefined) {
      this.torchLit = options.torchLit;
    } else if (atmoExt.torchLit !== undefined) {
      this.torchLit = atmoExt.torchLit;
    }

    // Reconcile campfires seamlessly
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

    // 1. Update all active campfires (volumetric flame, ember cracks, sparks, warm-base smoke, ground light pool, castShadow = false!)
    for (const s of structures) {
      if (s.type !== 'campfire') continue;
      const cf = this.campfires.get(s.id);
      if (cf) {
        updateCampfireVisual(cf, s, dt, elapsed, atmo, this.camPosScratch);
      }
    }

    // 1b. Update epic Frostspire Summit Beacon when lit!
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
        warmthRadius: 11.0,
        heatOutput: 1.0,
      };
      updateCampfireVisual(this.summitBeaconVisual, beaconStruct, dt, elapsed, atmo, this.camPosScratch);
    }

    // 2. Update living wildlife (6 sculpted Alpine Red Deer, 9 feathered Mountain Birds, 8 Lake Trout)
    const emitFishRipple = (p: Vec3) => this.spawnRipple(p);
    const onWildlifeSound = options?.onWildlifeSound ?? this.externalWildlifeSoundCallback ?? this.handleWildlifeSound;
    const wildlifeCtx = {
      campfires: structures,
      torchLit: this.torchLit,
      summitBeaconLit: this.summitBeaconLit,
      summitBeaconPos: this.summitBeaconPos,
      onWildlifeSound,
    };

    for (let i = 0; i < this.wildlifeRuntimes.length; i++) {
      updateWildlifeRuntime(
        this.wildlifeRuntimes[i],
        dt,
        elapsed,
        atmo,
        playerPos,
        this.estPlayerSpeed,
        this.terrain,
        emitFishRipple,
        wildlifeCtx
      );
    }

    // 3. Update weather & burst VFX (soft depth-faded rain + splashes, 3D alpine snowflakes, wispy lake mist, grounded discovery shimmer)
    if (this.weatherVfx) {
      const pp = this.pseudoPlayer;
      pp.position.x = playerPos.x;
      pp.position.y = playerPos.y;
      pp.position.z = playerPos.z;
      pp.yaw = this.estPlayerYaw;
      pp.speed = this.estPlayerSpeed;
      pp.sprinting = this.estPlayerSpeed > 4.5;
      pp.swimming = atmo.isUnderwater;
      pp.inShelter = false;
      pp.crouching = false;
      const ambientTempC = options?.ambientTempC ?? atmoExt.ambientTempC;
      this.weatherVfx.update(dt, elapsed, atmo, pp, this.camPosScratch, quality, ambientTempC);
    }
  }

  public reset(): void {
    // Clear all placed campfires, summit beacon & burst effects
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
    this.setHiddenInReflection(false);
    this.weatherVfx?.clearAll();

    // Restore all wildlife to pristine dry-land starting state
    for (let i = 0; i < this.wildlife.length; i++) {
      const snap = this.initialWildlifeSnapshots[i];
      if (snap) {
        this.wildlife[i] = { ...snap };
        const wr = this.wildlifeRuntimes[i];
        if (wr) {
          wr.entity = this.wildlife[i];
          wr.entity.harvested = false;
          if (wr.entity.species === 'deer') {
            wr.entity.state = i % 2 === 0 ? 'grazing' : 'wandering';
            if (wr.deer) {
              wr.deer.root.visible = true;
              wr.deer.root.position.set(snap.x, snap.y, snap.z);
              wr.deer.root.rotation.set(0, snap.rotationY, 0);
              wr.deer.bodyGroup.position.set(0, 0, 0);
              wr.deer.bodyGroup.rotation.set(0, 0, 0);
              wr.deer.neckGroup.rotation.set(0, 0, 0);
              wr.deer.fleeTargetAngle = snap.rotationY;
              wr.deer.fleeDuration = 0;
              wr.deer.hoofStepTimer = 0.2;
            }
          } else if (wr.entity.species === 'bird') {
            wr.entity.state = 'soaring';
            if (wr.bird) {
              wr.bird.root.visible = true;
              wr.bird.root.position.set(snap.x, snap.y, snap.z);
              wr.bird.startleTimer = 0;
              wr.bird.startleSoundCooldown = 0;
              wr.bird.lastHealth = snap.health;
              wr.bird.orbitAltitude = wr.bird.baseAltitude;
            }
          } else if (wr.entity.species === 'fish') {
            wr.entity.state = 'wandering';
            if (wr.fish) {
              wr.fish.root.visible = true;
              wr.fish.root.position.set(snap.x, snap.y, snap.z);
              wr.fish.spookTimer = 0;
            }
          }
        }
      }
    }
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

    while (this.wildlifeGroup.children.length > 0) {
      const c = this.wildlifeGroup.children[0];
      this.wildlifeGroup.remove(c);
      c.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          if (Array.isArray(o.material)) o.material.forEach((m) => m.dispose());
          else o.material.dispose();
        }
      });
    }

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
