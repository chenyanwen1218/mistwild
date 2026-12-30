import * as THREE from 'three';
import {
  AtmosphereState,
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
  createLakeFish,
  createMountainBird,
  updateWildlifeRuntime,
} from './wildlifeModels';
import { WeatherAndBurstVfx } from './weatherParticles';

export class VfxAndWildlifeSystem {
  public group: THREE.Group;
  public wildlife: WildlifeEntity[] = [];

  private terrain: ITerrainSystem | null = null;
  private assets: LoadedAssets | null = null;

  private campfiresGroup = new THREE.Group();
  private wildlifeGroup = new THREE.Group();
  private weatherVfx: WeatherAndBurstVfx | null = null;

  private campfires = new Map<string, CampfireInstanceVisual>();
  private wildlifeRuntimes: WildlifeRuntime[] = [];
  private initialWildlifeSnapshots: WildlifeEntity[] = [];

  private smokeTex: THREE.Texture | null = null;
  private sparkTex: THREE.Texture | null = null;

  // Track smooth player movement/yaw delta for breath vapor & deer startle speed
  private prevPlayerPos: Vec3 = { x: WORLD_CONFIG.SPAWN_POS.x, y: 6.5, z: WORLD_CONFIG.SPAWN_POS.z };
  private estPlayerSpeed = 0;
  private estPlayerYaw = WORLD_CONFIG.SPAWN_YAW;
  private camPosScratch = new THREE.Vector3();

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'VfxAndWildlifeSystem';
    this.campfiresGroup.name = 'CampfiresVfx';
    this.wildlifeGroup.name = 'WildlifeEcosystem';
    this.group.add(this.campfiresGroup, this.wildlifeGroup);
  }

  public init(terrain: ITerrainSystem, assets: LoadedAssets): void {
    this.terrain = terrain;
    this.assets = assets;
    this.clearAllSceneObjects();

    this.wildlife = [];
    this.wildlifeRuntimes = [];
    this.initialWildlifeSnapshots = [];
    this.campfires.clear();

    this.smokeTex = assets.particles?.smoke || createSoftSmokeTexture();
    this.sparkTex = assets.particles?.spark || this.createFallbackSparkTexture();

    this.weatherVfx = new WeatherAndBurstVfx(
      this.smokeTex,
      this.sparkTex,
      assets.wood?.albedo ?? null
    );
    this.group.add(this.weatherVfx.group);

    this.spawnWildlifeEcosystem(terrain);
    this.initialWildlifeSnapshots = this.wildlife.map((w) => ({ ...w }));
  }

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
    // 1. SIX ARTICULATED ALPINE DEER (grassy valley & eastern Mirrorwater shore!)
    // -----------------------------------------------------------------------
    const deerPalette = {
      coat: new THREE.MeshStandardMaterial({ color: 0x8f6544, roughness: 0.88 }),
      belly: new THREE.MeshStandardMaterial({ color: 0xdcd1be, roughness: 0.9 }),
      antler: new THREE.MeshStandardMaterial({ color: 0xc9baa2, roughness: 0.78 }),
      dark: new THREE.MeshStandardMaterial({ color: 0x1e1814, roughness: 0.55 }),
    };

    const deerHomes: Array<{ x: number; z: number; rot: number }> = [
      { x: -4.5, z: 16.0, rot: 0.6 },
      { x: 4.0, z: 12.5, rot: 2.2 },
      { x: 46.5, z: -10.0, rot: -1.4 }, // Eastern Mirrorwater Tarn drinking meadow!
      { x: 48.0, z: -22.0, rot: -1.8 },
      { x: -28.0, z: -14.0, rot: 1.2 }, // Western valley meadow below Standing Stones
      { x: 12.0, z: -44.0, rot: 0.3 }, // Northern creek meadow
    ];

    for (let i = 0; i < deerHomes.length; i++) {
      const h = deerHomes[i];
      let x = h.x;
      let z = h.z;
      // Ensure dry ground
      if (terrain.getWaterDepth(x, z) > 0.05) {
        x += x < WORLD_CONFIG.LAKE_CENTER.x ? -5.5 : 5.5;
      }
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
      const built = createAlpineDeer(entity, rng, deerPalette);
      built.group.position.set(x, y, z);
      built.group.rotation.y = h.rot;
      this.wildlifeGroup.add(built.group);
      this.wildlife.push(entity);
      this.wildlifeRuntimes.push({ entity, deer: built.rig });
    }

    // -----------------------------------------------------------------------
    // 2. NINE SOARING MOUNTAIN BIRDS (circling peaks & Mirrorwater Tarn!)
    // -----------------------------------------------------------------------
    for (let i = 0; i < 9; i++) {
      const entity: WildlifeEntity = {
        id: `wildlife_bird_${i + 1}`,
        species: 'bird',
        x: WORLD_CONFIG.LAKE_CENTER.x,
        y: 24,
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
    // 3. EIGHT LAKE FISH (Mirrorwater Tarn crystal-clear shallows!)
    // -----------------------------------------------------------------------
    for (let i = 0; i < 8; i++) {
      const entity: WildlifeEntity = {
        id: `wildlife_fish_${i + 1}`,
        species: 'fish',
        x: WORLD_CONFIG.LAKE_CENTER.x,
        y: WORLD_CONFIG.LAKE_LEVEL - 0.25,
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
   * Synchronizes placed structures -> creates/updates/removes volumetric campfire visuals.
   */
  public syncStructures(structures: PlacedStructure[]): void {
    if (!this.assets) return;
    const smokeTex = this.smokeTex || createSoftSmokeTexture();
    const existingIds = new Set<string>();

    for (const s of structures) {
      if (s.type !== 'campfire') continue;
      existingIds.add(s.id);
      if (!this.campfires.has(s.id)) {
        const visual = createCampfireVisual(
          s,
          smokeTex,
          this.sparkTex,
          this.assets.terrain?.rock?.albedo ?? null,
          this.assets.bark?.albedo ?? null,
          this.assets.models?.fire_pit ?? null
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
    if (rt?.bird) rt.bird.root.visible = false;
    if (rt?.fish) rt.fish.root.visible = false;
  }

  public update(
    dt: number,
    elapsed: number,
    atmo: AtmosphereState,
    playerPos: Vec3,
    structures: PlacedStructure[],
    quality: QualityPreset
  ): void {
    if (!this.terrain) return;

    // Reconcile campfires seamlessly (handles newly added or removed campfires every frame)
    this.syncStructures(structures);

    // Track smoothed player speed & movement heading
    const dx = playerPos.x - this.prevPlayerPos.x;
    const dz = playerPos.z - this.prevPlayerPos.z;
    const frameSpeed = Math.hypot(dx, dz) / Math.max(dt, 0.001);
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

    // 1. Update all active campfires (volumetric flame, coals, sparks, wind-bent smoke, flickering shadow light)
    for (const s of structures) {
      if (s.type !== 'campfire') continue;
      const cf = this.campfires.get(s.id);
      if (cf) {
        updateCampfireVisual(cf, s, dt, elapsed, atmo, this.camPosScratch);
      }
    }

    // 2. Update living wildlife (6 Alpine Deer, 9 Soaring Mountain Birds, 8 Mirrorwater Tarn Fish)
    const emitFishRipple = (p: Vec3) => this.spawnRipple(p);
    for (const wr of this.wildlifeRuntimes) {
      updateWildlifeRuntime(
        wr,
        dt,
        elapsed,
        atmo,
        playerPos,
        this.estPlayerSpeed,
        this.terrain,
        emitFishRipple
      );
    }

    // 3. Update weather & burst VFX (3D rain streaks, valley morning mist ribbons, pollen, fireflies, cold breath, bursts)
    if (this.weatherVfx) {
      const pseudoPlayer: PlayerTransform = {
        position: playerPos,
        velocity: { x: 0, y: 0, z: 0 },
        yaw: this.estPlayerYaw,
        pitch: 0,
        speed: this.estPlayerSpeed,
        grounded: true,
        crouching: false,
        sprinting: this.estPlayerSpeed > 4.5,
        swimming: atmo.isUnderwater,
        wading: false,
        bobPhase: 0,
        landingImpact: 0,
        lean: 0,
        inShelter: false,
      };
      this.weatherVfx.update(dt, elapsed, atmo, pseudoPlayer, this.camPosScratch, quality);
    }
  }

  public reset(): void {
    // Clear all placed campfires & burst effects
    for (const cf of this.campfires.values()) {
      this.campfiresGroup.remove(cf.group);
      disposeCampfireVisual(cf);
    }
    this.campfires.clear();
    this.weatherVfx?.clearAll();

    // Restore all wildlife to pristine starting state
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
            }
          } else if (wr.entity.species === 'bird') {
            wr.entity.state = 'soaring';
            if (wr.bird) {
              wr.bird.root.visible = true;
              wr.bird.root.position.set(snap.x, snap.y, snap.z);
            }
          } else if (wr.entity.species === 'fish') {
            wr.entity.state = 'wandering';
            if (wr.fish) {
              wr.fish.root.visible = true;
              wr.fish.root.position.set(snap.x, snap.y, snap.z);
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

    if (this.weatherVfx) {
      this.group.remove(this.weatherVfx.group);
      this.weatherVfx = null;
    }
  }
}
