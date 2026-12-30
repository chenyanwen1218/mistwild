import * as THREE from 'three';
import type { LoadedAssets, PbrTextureSet } from '../assets/TextureLibrary';
import {
  WORLD_CONFIG,
  type AtmosphereState,
  type Vec3,
} from '../types/game';
import type { TerrainSystem } from './TerrainSystem';
import { clamp, createSeededRng } from './noise';

export interface LandmarkCollider {
  x: number;
  z: number;
  radius: number;
}

/**
 * AAA Environmental Storytelling Landmark Props System:
 * All landmarks sit flush on exact terrain.getHeight(x, z) with authentic PBR materials:
 * - Trailhead Stone Cairn & carved wooden signpost at Spawn Overlook (-14, 36)
 * - Submerged drowned pines & lakeside driftwood logs at Mirrorwater Tarn shallows
 * - Abandoned Surveyor Camp (34, -38): half-collapsed timber frame, wind-fluttering canvas tarp,
 *   stone hearth (surveyorFirePos), hanging iron kettle, rusted supply crate (rustCachePos) & log bench
 * - Ancient Standing Stones mossy monolith circle (-58, -20)
 * - Frostspire Summit Beacon snowy granite stone brazier (-64, -78)
 */
export class LandmarkProps {
  public readonly group: THREE.Group;

  public rustCachePos: Vec3 = { x: 36.6, y: 3.55, z: -36.0 };
  public surveyorFirePos: Vec3 = { x: 31.4, y: 3.55, z: -36.4 };
  public standingStonesPos: Vec3 = { x: -58, y: 9.5, z: -20 };
  public summitBeaconPos: Vec3 = { x: -64, y: 34.0, z: -78 };
  public overlookCairnPos: Vec3 = { x: -18.2, y: 6.5, z: 35.4 };
  public surveyorShelterPos: Vec3 = { x: 34.2, y: 3.55, z: -39.6 };
  public readonly colliders: LandmarkCollider[] = [];

  // Animated & wetness-reactive props
  private tarpMesh: THREE.Mesh | null = null;
  private tarpBasePositions: Float32Array | null = null;
  private tarpMaterial: THREE.MeshStandardMaterial | null = null;
  private kettlePivot: THREE.Group | null = null;
  private pennantMesh: THREE.Mesh | null = null;
  private pennantBasePositions: Float32Array | null = null;
  private rustCacheLid: THREE.Group | null = null;
  private rustCacheOpened = false;
  private rustCacheLidAngle = 0;
  private summitEmberMesh: THREE.Mesh | null = null;
  private summitEmberMat: THREE.MeshStandardMaterial | null = null;
  private summitBeaconLit = false;

  private weatherableMaterials: Array<{ mat: THREE.MeshStandardMaterial; baseRoughness: number; baseColor: THREE.Color }> = [];
  private disposedTextures: THREE.Texture[] = [];
  private initialized = false;

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'LandmarkProps';
  }

  public init(terrain: TerrainSystem, assets: LoadedAssets): void {
    this.clearGroup();
    this.colliders.length = 0;
    this.weatherableMaterials.length = 0;

    // Shared PBR materials grounded in loaded Poly Haven / procedural asset library
    const mats = this.createSharedMaterials(assets);

    // 1. Trailhead Stone Cairn & carved wooden signpost at Spawn Overlook (-14, 36)
    this.buildTrailheadOverlook(terrain, assets, mats);

    // 2. Submerged drowned pines & lakeside weathered driftwood at Mirrorwater Tarn
    this.buildMirrorwaterShoreAndDrownedPines(terrain, assets, mats);

    // 3. Abandoned Surveyor Camp at (34, -38)
    this.buildAbandonedSurveyorCamp(terrain, assets, mats);

    // 4. Ancient Standing Stones mossy monolith circle at (-58, -20)
    this.buildStandingStonesCircle(terrain, assets, mats);

    // 5. Frostspire Summit Beacon snowy granite brazier at (-64, -78)
    this.buildFrostspireSummitBeacon(terrain, assets, mats);

    this.initialized = true;
  }

  public setRustCacheOpened(opened: boolean): void {
    this.rustCacheOpened = opened;
  }

  public setSummitBeaconLit(lit: boolean): void {
    this.summitBeaconLit = lit;
    if (this.summitEmberMesh) {
      this.summitEmberMesh.visible = lit;
    }
  }

  public update(dt: number, elapsed: number, atmo: AtmosphereState): void {
    if (!this.initialized) return;

    const windSpeed = clamp(atmo.windSpeed, 0, 1.5);
    const windX = atmo.windDirX;
    const windZ = atmo.windDirZ;
    const wetness = clamp(atmo.wetness, 0, 1);
    const flutterAmt = 0.25 + windSpeed * 1.15 + atmo.rainIntensity * 0.35;

    // 1. Wind-fluttering canvas tarp on Abandoned Surveyor Camp
    if (this.tarpMesh && this.tarpBasePositions) {
      const posAttr = this.tarpMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const arr = posAttr.array as Float32Array;
      const base = this.tarpBasePositions;
      for (let i = 0; i < arr.length; i += 3) {
        const bx = base[i];
        const by = base[i + 1];
        const bz = base[i + 2];
        // Pin upper & inner edge (by near top / bz near back), let hanging lower edge flutter freely!
        const hangFactor = clamp(1.0 - (by + 0.15) * 1.1, 0.05, 1.0) * clamp((bz + 0.55) * 1.35, 0.1, 1.0);
        const wave1 = Math.sin(elapsed * (3.2 + windSpeed * 3.5) + bx * 3.4 + bz * 2.2);
        const wave2 = Math.cos(elapsed * (5.1 + windSpeed * 4.0) - bx * 5.1 + bz * 4.3);
        const flap = (wave1 * 0.024 + wave2 * 0.011) * flutterAmt * hangFactor;
        arr[i] = bx + (wave2 * 0.008 * flutterAmt * hangFactor * windX);
        arr[i + 1] = by + flap * 0.55;
        arr[i + 2] = bz + flap + (wave1 * 0.01 * flutterAmt * hangFactor * windZ);
      }
      posAttr.needsUpdate = true;
      this.tarpMesh.geometry.computeVertexNormals();
    }

    // 2. Wind-swaying hanging iron kettle above Surveyor Camp hearth
    if (this.kettlePivot) {
      const swayX = Math.sin(elapsed * (2.1 + windSpeed * 1.8)) * (0.03 + windSpeed * 0.065);
      const swayZ = Math.cos(elapsed * (1.7 + windSpeed * 1.5)) * (0.02 + windSpeed * 0.05);
      this.kettlePivot.rotation.x = swayX;
      this.kettlePivot.rotation.z = swayZ;
    }

    // 3. Wind-fluttering frayed summit pennant on Frostspire Summit
    if (this.pennantMesh && this.pennantBasePositions) {
      const posAttr = this.pennantMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const arr = posAttr.array as Float32Array;
      const base = this.pennantBasePositions;
      for (let i = 0; i < arr.length; i += 3) {
        const bx = base[i];
        const by = base[i + 1];
        const freeEnd = clamp(bx / 0.95, 0, 1);
        const wave =
          Math.sin(elapsed * (5.2 + windSpeed * 4.5) - bx * 7.5) * 0.065 * flutterAmt * freeEnd;
        arr[i + 1] = by + wave * 0.45;
        arr[i + 2] = base[i + 2] + wave;
      }
      posAttr.needsUpdate = true;
      this.pennantMesh.geometry.computeVertexNormals();
    }

    // 4. Smooth rust supply crate lid animation when looted
    if (this.rustCacheLid) {
      const target = this.rustCacheOpened ? -1.18 : 0.0;
      this.rustCacheLidAngle += (target - this.rustCacheLidAngle) * clamp(dt * 5.0, 0, 1);
      this.rustCacheLid.rotation.x = this.rustCacheLidAngle;
    }

    // 5. Frostspire Summit beacon warm ember pulse when lit
    if (this.summitBeaconLit && this.summitEmberMat) {
      const pulse = 0.85 + 0.15 * Math.sin(elapsed * 5.8) * Math.cos(elapsed * 3.7);
      this.summitEmberMat.emissiveIntensity = 2.4 * pulse;
    }

    // 6. Rain wetness darkening & wet specular sheen on timber, stone, and camp canvas
    const nightDim = atmo.isNight ? 0.82 : 1.0;
    for (let i = 0; i < this.weatherableMaterials.length; i++) {
      const entry = this.weatherableMaterials[i];
      entry.mat.roughness = entry.baseRoughness * (1.0 - wetness * 0.45);
      const dark = nightDim * (1.0 - wetness * 0.32);
      entry.mat.color.setRGB(
        entry.baseColor.r * dark,
        entry.baseColor.g * dark,
        entry.baseColor.b * dark
      );
    }
  }

  public dispose(): void {
    this.clearGroup();
    for (let i = 0; i < this.disposedTextures.length; i++) {
      this.disposedTextures[i].dispose();
    }
    this.disposedTextures.length = 0;
    this.initialized = false;
  }

  // =========================================================================
  // 1. TRAILHEAD STONE CAIRN & SIGNPOST AT SPAWN OVERLOOK (-14, 36)
  // =========================================================================

  private buildTrailheadOverlook(
    terrain: TerrainSystem,
    assets: LoadedAssets,
    mats: ReturnType<LandmarkProps['createSharedMaterials']>
  ): void {
    const rng = createSeededRng(1001);
    const g = new THREE.Group();
    g.name = 'TrailheadOverlookCairn';

    // Place stacked stone cairn slightly left of spawn (-14, 38) so player spawns cleanly with panoramic view
    // and title camera orbit never intersects the cairn or signpost
    const cairnX = -18.2;
    const cairnZ = 35.4;
    const cairnY = terrain.getHeight(cairnX, cairnZ);
    this.overlookCairnPos = { x: cairnX, y: cairnY, z: cairnZ };

    const cairnGroup = new THREE.Group();
    cairnGroup.position.set(cairnX, cairnY, cairnZ);

    // 7 hand-stacked irregular weathered alpine granite stones tapering to a summit capstone
    let yStack = 0;
    const stoneRadii = [0.44, 0.37, 0.32, 0.27, 0.22, 0.18, 0.14];
    const stoneHeights = [0.22, 0.19, 0.17, 0.16, 0.14, 0.13, 0.15];
    for (let i = 0; i < stoneRadii.length; i++) {
      const r = stoneRadii[i];
      const h = stoneHeights[i];
      const stone = this.createIrregularRock(r, h, rng, i === 0 ? mats.mossyStone : mats.graniteStone);
      stone.position.set((rng() - 0.5) * 0.07, yStack + h * 0.42, (rng() - 0.5) * 0.07);
      stone.rotation.set((rng() - 0.5) * 0.14, rng() * Math.PI * 2, (rng() - 0.5) * 0.14);
      stone.castShadow = true;
      stone.receiveShadow = true;
      cairnGroup.add(stone);
      yStack += h * 0.82;
    }

    // Tucked weathered birch trail-plaque in the stone crevice ("听松风辨方向，循溪水可求生")
    const plaqueTex = this.createTrailPlaqueTexture(
      '听松风辨方向',
      '循溪水可求生'
    );
    const plaqueMat = new THREE.MeshStandardMaterial({
      map: plaqueTex,
      roughness: 0.84,
      metalness: 0.02,
      color: 0xe8dfcf,
    });
    this.disposedTextures.push(plaqueTex);

    const plaque = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.24, 0.028), plaqueMat);
    plaque.position.set(0.04, 0.42, 0.33);
    plaque.rotation.set(-0.22, 0.18, 0.09);
    plaque.castShadow = true;
    cairnGroup.add(plaque);

    g.add(cairnGroup);
    this.colliders.push({ x: cairnX, z: cairnZ, radius: 0.62 });

    // Weathered carved wooden directional signpost slightly right of spawn (-8.6, 35.2)
    const signX = -8.6;
    const signZ = 35.2;
    const signY = terrain.getHeight(signX, signZ);
    const signGroup = new THREE.Group();
    signGroup.position.set(signX, signY, signZ);
    signGroup.rotation.y = -0.35;

    // Weathered timber post
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.095, 2.15, 7), mats.weatheredWood);
    post.position.y = 1.0;
    post.rotation.z = 0.04;
    post.rotation.x = -0.03;
    post.castShadow = true;
    post.receiveShadow = true;
    signGroup.add(post);

    // 3 directional wooden arrow planks pointing toward Mirrorwater Tarn, Surveyor Camp, Standing Stones & Frostspire
    const directions: Array<{ label: string; sub: string; y: number; rotY: number; tiltZ: number; width: number }> = [
      { label: '镜水冰湖  ↗', sub: 'Mirrorwater Tarn', y: 1.82, rotY: -0.58, tiltZ: -0.04, width: 0.92 },
      { label: '测绘营地  ↑', sub: 'Surveyor Camp', y: 1.54, rotY: -0.28, tiltZ: 0.03, width: 0.88 },
      { label: '霜顶主峰  ↖', sub: 'Frostspire Summit', y: 1.26, rotY: 0.62, tiltZ: -0.03, width: 0.96 },
      { label: '苔痕石环  ←', sub: 'Standing Stones', y: 0.98, rotY: 1.48, tiltZ: 0.05, width: 0.86 },
    ];
    for (let i = 0; i < directions.length; i++) {
      const d = directions[i];
      const plankTex = this.createSignboardTexture(d.label, d.sub);
      this.disposedTextures.push(plankTex);
      const plankMat = new THREE.MeshStandardMaterial({
        map: plankTex,
        roughness: 0.88,
        metalness: 0.02,
      });
      const plank = new THREE.Mesh(new THREE.BoxGeometry(d.width, 0.21, 0.045), plankMat);
      plank.position.set(0, d.y, 0);
      plank.rotation.set(0.03, d.rotY, d.tiltZ);
      plank.castShadow = true;
      plank.receiveShadow = true;
      signGroup.add(plank);
    }
    g.add(signGroup);
    this.colliders.push({ x: signX, z: signZ, radius: 0.35 });

    // Low natural mossy granite outcrop stones framing the scenic bluff edge overlooking Mirrorwater Tarn
    const rimStones: Array<[number, number, number, number]> = [
      [-6.8, 31.8, 0.72, 0.36],
      [-5.2, 30.8, 0.55, 0.28],
      [-19.6, 32.0, 0.65, 0.32],
      [-18.2, 30.8, 0.48, 0.25],
    ];
    for (let i = 0; i < rimStones.length; i++) {
      const [rx, rz, rad, h] = rimStones[i];
      const ry = terrain.getHeight(rx, rz);
      const rock = this.createIrregularRock(rad, h, rng, mats.mossyStone);
      rock.position.set(rx, ry + h * 0.25, rz);
      rock.rotation.set((rng() - 0.5) * 0.2, rng() * 6.28, (rng() - 0.5) * 0.2);
      rock.castShadow = true;
      rock.receiveShadow = true;
      g.add(rock);
    }
    this.tryPlaceAssetModel(g, assets, 'rock_moss', -19.4, terrain.getHeight(-19.4, 36.4), 36.4, 1.2, 1.05);
    this.tryPlaceAssetModel(g, assets, 'rock_moss', -6.2, terrain.getHeight(-6.2, 32.2), 32.2, -0.7, 0.92);

    this.group.add(g);
  }

  // =========================================================================
  // 2. SUBMERGED DROWNED PINES & LAKESIDE DRIFTWOOD AT MIRRORWATER TARN
  // =========================================================================

  private buildMirrorwaterShoreAndDrownedPines(
    terrain: TerrainSystem,
    assets: LoadedAssets,
    mats: ReturnType<LandmarkProps['createSharedMaterials']>
  ): void {
    const rng = createSeededRng(2002);
    const g = new THREE.Group();
    g.name = 'MirrorwaterTarnTimber';

    // A. Submerged drowned ancient pines resting on the crystal-clear shallow glacial lakebed
    // (Clearly visible through emerald-amber shallows with dancing refracted light!)
    const drownedSpecs: Array<{ x: number; z: number; len: number; rad: number; yaw: number; tilt: number }> = [
      { x: 13.5, z: 8.2, len: 5.4, rad: 0.27, yaw: 0.55, tilt: 0.06 },
      { x: 17.8, z: 5.6, len: 6.2, rad: 0.30, yaw: 1.95, tilt: -0.05 },
      { x: 7.4, z: 4.2, len: 4.8, rad: 0.24, yaw: -0.45, tilt: 0.04 },
      { x: 23.5, z: 6.8, len: 5.8, rad: 0.28, yaw: 2.68, tilt: 0.07 },
      { x: 41.2, z: 2.4, len: 5.1, rad: 0.26, yaw: 1.25, tilt: -0.04 },
      { x: 15.2, z: -28.4, len: 4.4, rad: 0.22, yaw: -0.9, tilt: 0.05 },
    ];

    for (let i = 0; i < drownedSpecs.length; i++) {
      const s = drownedSpecs[i];
      const bedY = terrain.getHeight(s.x, s.z);
      const logGroup = this.createGnarledPineLog(
        s.len,
        s.rad,
        rng,
        mats.waterloggedPine,
        mats.bleachedWood,
        true
      );
      logGroup.position.set(s.x, bedY + s.rad * 0.52, s.z);
      logGroup.rotation.set(s.tilt, s.yaw, (rng() - 0.5) * 0.08);
      logGroup.castShadow = true;
      logGroup.receiveShadow = true;
      g.add(logGroup);
    }

    // B. Lakeside weathered driftwood logs & gnarled stumps resting flush on Mirrorwater Tarn shorelines
    const driftSpecs: Array<{ x: number; z: number; len: number; rad: number; yaw: number; tilt: number; stump?: boolean }> = [
      { x: 6.6, z: 13.8, len: 3.4, rad: 0.22, yaw: 0.82, tilt: 0.05 },
      { x: 13.4, z: 13.1, len: 4.1, rad: 0.25, yaw: -0.35, tilt: -0.04 },
      { x: 21.2, z: 12.2, len: 3.2, rad: 0.21, yaw: 1.42, tilt: 0.03 },
      { x: 51.8, z: -3.2, len: 4.6, rad: 0.26, yaw: 2.25, tilt: 0.04 },
      { x: 54.4, z: -12.5, len: 3.6, rad: 0.22, yaw: -1.15, tilt: -0.05 },
      { x: 15.8, z: -29.2, len: 3.8, rad: 0.23, yaw: 0.32, tilt: 0.02 },
      { x: 26.2, z: -29.4, len: 1.35, rad: 0.34, yaw: 0.4, tilt: 0.08, stump: true },
    ];

    for (let i = 0; i < driftSpecs.length; i++) {
      const s = driftSpecs[i];
      const gy = terrain.getHeight(s.x, s.z);
      if (s.stump) {
        const stump = this.createWeatheredStump(s.rad, 0.85, rng, mats.waterloggedPine);
        stump.position.set(s.x, gy - 0.06, s.z);
        stump.rotation.y = s.yaw;
        stump.castShadow = true;
        stump.receiveShadow = true;
        g.add(stump);
        this.colliders.push({ x: s.x, z: s.z, radius: 0.46 });
      } else {
        const log = this.createGnarledPineLog(s.len, s.rad, rng, mats.bleachedWood, mats.waterloggedPine, true);
        log.position.set(s.x, gy + s.rad * 0.45, s.z);
        log.rotation.set(s.tilt, s.yaw, (rng() - 0.5) * 0.07);
        log.castShadow = true;
        log.receiveShadow = true;
        g.add(log);
      }
    }

    // C. Scattered wet granite shoreline boulders along Mirrorwater Tarn coves
    const shoreBoulders: Array<[number, number, number, number]> = [
      [4.8, 12.2, 0.78, 0.44],
      [10.8, 13.6, 0.62, 0.34],
      [28.5, 12.4, 0.92, 0.52],
      [47.8, 4.6, 0.84, 0.46],
      [56.4, -8.8, 0.95, 0.55],
      [20.4, -28.8, 0.74, 0.40],
    ];
    for (let i = 0; i < shoreBoulders.length; i++) {
      const [bx, bz, br, bh] = shoreBoulders[i];
      const by = terrain.getHeight(bx, bz);
      const boulder = this.createIrregularRock(br, bh, rng, mats.wetShoreStone);
      boulder.position.set(bx, by + bh * 0.25, bz);
      boulder.rotation.set((rng() - 0.5) * 0.2, rng() * 6.28, (rng() - 0.5) * 0.2);
      boulder.castShadow = true;
      boulder.receiveShadow = true;
      g.add(boulder);
    }
    this.tryPlaceAssetModel(g, assets, 'dead_log', 9.8, terrain.getHeight(9.8, 13.8), 13.8, 0.35, 1.0);
    this.tryPlaceAssetModel(g, assets, 'dead_log', 52.6, terrain.getHeight(52.6, -6.4), -6.4, 1.75, 1.15);
    this.tryPlaceAssetModel(g, assets, 'rock_moss', 5.4, terrain.getHeight(5.4, 11.4), 11.4, 0.9, 1.15);
    this.tryPlaceAssetModel(g, assets, 'rock_moss', 50.2, terrain.getHeight(50.2, -4.5), -4.5, -0.4, 1.25);

    this.group.add(g);
  }

  // =========================================================================
  // 3. ABANDONED SURVEYOR CAMP AT (34, -38)
  // =========================================================================

  private buildAbandonedSurveyorCamp(
    terrain: TerrainSystem,
    assets: LoadedAssets,
    mats: ReturnType<LandmarkProps['createSharedMaterials']>
  ): void {
    const rng = createSeededRng(3003);
    const g = new THREE.Group();
    g.name = 'AbandonedSurveyorCamp';

    const campX = 34.0;
    const campZ = -38.0;
    const campY = terrain.getHeight(campX, campZ);
    this.surveyorShelterPos = { x: campX + 0.4, y: campY, z: campZ - 1.8 };

    // 1. Half-collapsed timber frame lean-to shelter facing south-west toward Mirrorwater Tarn
    const shelterX = 34.4;
    const shelterZ = -39.6;
    const shelterY = terrain.getHeight(shelterX, shelterZ);
    const shelter = new THREE.Group();
    shelter.position.set(shelterX, shelterY, shelterZ);
    shelter.rotation.y = 0.34; // opens toward Mirrorwater Tarn

    // Back upright pine posts (left intact, right snapped & leaning!)
    const postBackL = this.createTimberPost(0.11, 2.25, mats.weatheredWood);
    postBackL.position.set(-1.55, 1.05, -1.15);
    postBackL.rotation.z = 0.06;
    shelter.add(postBackL);

    const postBackR = this.createTimberPost(0.11, 1.48, mats.weatheredWood);
    postBackR.position.set(1.48, 0.72, -1.12);
    postBackR.rotation.z = -0.28;
    postBackR.rotation.x = 0.14;
    shelter.add(postBackR);

    // Front upright posts (left intact, right collapsed diagonally onto ground!)
    const postFrontL = this.createTimberPost(0.10, 1.82, mats.weatheredWood);
    postFrontL.position.set(-1.55, 0.88, 1.15);
    postFrontL.rotation.z = -0.05;
    shelter.add(postFrontL);

    const postFrontR = this.createTimberPost(0.10, 1.85, mats.weatheredWood);
    postFrontR.position.set(1.18, 0.45, 1.12);
    postFrontR.rotation.z = -1.18; // collapsed post resting on ground!
    postFrontR.rotation.y = 0.25;
    shelter.add(postFrontR);

    // Sloping ridge crossbeams & back horizontal beam
    const backBeam = this.createLogBeam(3.25, 0.095, mats.weatheredWood);
    backBeam.position.set(-0.1, 2.02, -1.15);
    backBeam.rotation.z = -0.16;
    shelter.add(backBeam);

    const frontBeam = this.createLogBeam(2.1, 0.088, mats.weatheredWood);
    frontBeam.position.set(-0.62, 1.66, 1.15);
    frontBeam.rotation.z = 0.08;
    shelter.add(frontBeam);

    // 5 rafters connecting back beam to front beam (two broken/sagging on the right half!)
    const rafterXs = [-1.48, -0.78, -0.05, 0.72, 1.38];
    for (let i = 0; i < rafterXs.length; i++) {
      const rx = rafterXs[i];
      const isBroken = i >= 3;
      const len = isBroken ? 1.9 : 2.58;
      const rafter = this.createLogBeam(len, 0.062, mats.roughTimber);
      if (!isBroken) {
        rafter.position.set(rx, 1.92, 0.0);
        rafter.rotation.y = Math.PI / 2;
        rafter.rotation.z = 0.0;
        rafter.rotateX(0.24);
      } else {
        // Sagging/collapsed broken rafter on the ruined right side
        rafter.position.set(rx + 0.12, 1.05, -0.15);
        rafter.rotation.set(0.22, Math.PI / 2 - 0.25, 0.52);
      }
      shelter.add(rafter);
    }

    // Partially collapsed weathered timber roof shakes/planks over the intact left half
    for (let i = 0; i < 5; i++) {
      const plank = new THREE.Mesh(
        new THREE.BoxGeometry(0.42 + rng() * 0.14, 0.05, 1.85 + rng() * 0.45),
        i % 2 === 0 ? mats.roughTimber : mats.weatheredWood
      );
      plank.position.set(-1.42 + i * 0.48, 2.01 - i * 0.07 + (rng() - 0.5) * 0.06, -0.18);
      plank.rotation.set(0.22 + (rng() - 0.5) * 0.08, (rng() - 0.5) * 0.12, -0.08 + (rng() - 0.5) * 0.06);
      plank.castShadow = true;
      plank.receiveShadow = true;
      shelter.add(plank);
    }

    // Back vertical windbreak slats half-intact
    for (let i = 0; i < 4; i++) {
      const slat = new THREE.Mesh(
        new THREE.BoxGeometry(0.34, 1.45 + rng() * 0.35, 0.045),
        mats.weatheredWood
      );
      slat.position.set(-1.32 + i * 0.44, 1.05, -1.18);
      slat.rotation.z = (rng() - 0.5) * 0.1;
      slat.castShadow = true;
      slat.receiveShadow = true;
      shelter.add(slat);
    }

    // Wind-fluttering weathered canvas tarp draped over the front-left roof & side!
    const tarpTex = this.createCanvasTarpTexture();
    this.disposedTextures.push(tarpTex);
    this.tarpMaterial = new THREE.MeshStandardMaterial({
      map: tarpTex,
      color: 0xcbc0a4,
      roughness: 0.92,
      metalness: 0.01,
      side: THREE.DoubleSide,
    });
    this.weatherableMaterials.push({
      mat: this.tarpMaterial,
      baseRoughness: 0.92,
      baseColor: new THREE.Color(0xcbc0a4),
    });

    const tarpGeo = new THREE.PlaneGeometry(2.15, 1.95, 14, 12);
    // Drape & curve tarp organically over the shelter's front-left frame
    const tPos = tarpGeo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < tPos.count; i++) {
      const lx = tPos.getX(i);
      const ly = tPos.getY(i);
      const u = (lx / 2.15) + 0.5;
      const v = (ly / 1.95) + 0.5;
      // Top anchors near front-left beam, bottom drapes down & outward with weathered fabric folds
      const worldX = -1.65 + u * 2.15;
      const worldY = 1.85 - (1.0 - v) * 1.25 - u * 0.28 - Math.sin(u * Math.PI) * 0.16;
      const worldZ = -0.45 + (1.0 - v) * 1.72 + Math.sin(u * 7.0) * 0.04;
      tPos.setXYZ(i, worldX, worldY, worldZ);
    }
    tarpGeo.computeVertexNormals();
    this.tarpBasePositions = new Float32Array(tPos.array);
    this.tarpMesh = new THREE.Mesh(tarpGeo, this.tarpMaterial);
    this.tarpMesh.castShadow = true;
    this.tarpMesh.receiveShadow = true;
    shelter.add(this.tarpMesh);

    // Rope lashings on front-left & back-left joints
    const ropeMat = mats.rope;
    const lash1 = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.028, 6, 12), ropeMat);
    lash1.position.set(-1.52, 1.82, 1.12);
    lash1.rotation.x = Math.PI / 2;
    shelter.add(lash1);
    const lash2 = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.028, 6, 12), ropeMat);
    lash2.position.set(-1.52, 2.02, -1.12);
    lash2.rotation.x = Math.PI / 2;
    shelter.add(lash2);

    g.add(shelter);
    this.colliders.push({ x: shelterX - 1.55, z: shelterZ - 1.15, radius: 0.28 });
    this.colliders.push({ x: shelterX - 1.55, z: shelterZ + 1.15, radius: 0.28 });
    this.colliders.push({ x: shelterX + 1.48, z: shelterZ - 1.12, radius: 0.28 });

    // 2. Stone Hearth / Cold Campfire Ring (this.surveyorFirePos)
    const fireX = 31.4;
    const fireZ = -36.4;
    const fireY = terrain.getHeight(fireX, fireZ);
    this.surveyorFirePos = { x: fireX, y: fireY, z: fireZ };

    const hearth = new THREE.Group();
    hearth.position.set(fireX, fireY, fireZ);

    // Dark charred ash bed disc
    const ashBed = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.68, 0.08, 14), mats.charredWood);
    ashBed.position.y = 0.03;
    ashBed.receiveShadow = true;
    hearth.add(ashBed);

    // 11 soot-blackened river stones forming a fire ring
    for (let i = 0; i < 11; i++) {
      const a = (i / 11) * Math.PI * 2;
      const rad = 0.78 + (rng() - 0.5) * 0.08;
      const sRad = 0.18 + rng() * 0.08;
      const stone = this.createIrregularRock(sRad, 0.16 + rng() * 0.08, rng, i % 3 === 0 ? mats.sootyStone : mats.graniteStone);
      stone.position.set(Math.cos(a) * rad, 0.11, Math.sin(a) * rad);
      stone.rotation.set((rng() - 0.5) * 0.25, rng() * 6.28, (rng() - 0.5) * 0.25);
      stone.castShadow = true;
      stone.receiveShadow = true;
      hearth.add(stone);
    }

    // If photoscanned fire_pit stone hearth model loaded, nest it flush around the burnt logs!
    this.tryPlaceAssetModel(hearth, assets, 'fire_pit', 0, 0.0, 0, 0.3, 1.15);

    // Charred half-burnt firewood logs stacked in teepee/crisscross inside hearth
    const burntLog1 = this.createLogBeam(0.95, 0.085, mats.charredWood);
    burntLog1.position.set(0.05, 0.16, -0.05);
    burntLog1.rotation.set(0.18, 0.6, 0.14);
    hearth.add(burntLog1);

    const burntLog2 = this.createLogBeam(0.88, 0.08, mats.charredWood);
    burntLog2.position.set(-0.06, 0.18, 0.08);
    burntLog2.rotation.set(-0.22, -0.95, -0.1);
    hearth.add(burntLog2);

    g.add(hearth);

    // 3. Hanging Iron Kettle suspended from a crooked wooden/iron crane over the hearth edge
    const craneX = fireX - 0.35;
    const craneZ = fireZ - 0.95;
    const craneY = terrain.getHeight(craneX, craneZ);
    const crane = new THREE.Group();
    crane.position.set(craneX, craneY, craneZ);

    const uprightPole = this.createTimberPost(0.055, 1.62, mats.weatheredWood);
    uprightPole.position.set(-0.32, 0.78, -0.12);
    uprightPole.rotation.z = 0.14;
    crane.add(uprightPole);

    const crossArm = this.createLogBeam(1.15, 0.042, mats.weatheredWood);
    crossArm.position.set(0.18, 1.54, 0.26);
    crossArm.rotation.set(0.35, 0.58, 0.06);
    crane.add(crossArm);

    // Iron chain / S-hook hanging down from crane tip
    const chainMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.42, 6), mats.rustedIron);
    chainMesh.position.set(0.44, 1.32, 0.56);
    chainMesh.castShadow = true;
    crane.add(chainMesh);

    // Pivoting cast-iron kettle gently swaying in the alpine wind
    this.kettlePivot = new THREE.Group();
    this.kettlePivot.position.set(0.44, 1.12, 0.56);

    const kettleBody = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.21, 0.26, 12), mats.rustedIron);
    kettleBody.position.y = -0.26;
    kettleBody.castShadow = true;
    kettleBody.receiveShadow = true;
    this.kettlePivot.add(kettleBody);

    const kettleLid = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.17, 0.05, 12), mats.darkIron);
    kettleLid.position.y = -0.12;
    this.kettlePivot.add(kettleLid);

    const kettleBail = new THREE.Mesh(
      new THREE.TorusGeometry(0.17, 0.014, 6, 16, Math.PI),
      mats.darkIron
    );
    kettleBail.position.y = -0.14;
    this.kettlePivot.add(kettleBail);

    const kettleSpout = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.05, 0.16, 8), mats.rustedIron);
    kettleSpout.position.set(0.21, -0.22, 0.02);
    kettleSpout.rotation.z = -1.05;
    this.kettlePivot.add(kettleSpout);

    crane.add(this.kettlePivot);
    g.add(crane);

    // 4. Rusted Supply Crate (this.rustCachePos) right beside the camp shelter!
    const cacheX = 36.6;
    const cacheZ = -36.0;
    const cacheY = terrain.getHeight(cacheX, cacheZ);
    this.rustCachePos = { x: cacheX, y: cacheY, z: cacheZ };

    const crate = new THREE.Group();
    crate.position.set(cacheX, cacheY, cacheZ);
    crate.rotation.y = -0.42;

    const boxW = 0.86;
    const boxH = 0.54;
    const boxD = 0.58;
    const crateBody = new THREE.Mesh(new THREE.BoxGeometry(boxW, boxH, boxD), mats.roughTimber);
    crateBody.position.y = boxH * 0.5;
    crateBody.castShadow = true;
    crateBody.receiveShadow = true;
    crate.add(crateBody);

    // Rusted iron reinforcement bands & corner brackets
    for (const bx of [-0.26, 0.26]) {
      const band = new THREE.Mesh(new THREE.BoxGeometry(0.075, boxH + 0.02, boxD + 0.025), mats.rustedIron);
      band.position.set(bx, boxH * 0.5, 0);
      crate.add(band);
    }

    // Hinged crate lid pivoted along the back top edge (can swing open on looting!)
    this.rustCacheLid = new THREE.Group();
    this.rustCacheLid.position.set(0, boxH, -boxD * 0.5);
    const lidMesh = new THREE.Mesh(new THREE.BoxGeometry(boxW + 0.04, 0.10, boxD + 0.04), mats.weatheredWood);
    lidMesh.position.set(0, 0.05, boxD * 0.5);
    lidMesh.castShadow = true;
    lidMesh.receiveShadow = true;
    this.rustCacheLid.add(lidMesh);
    for (const bx of [-0.26, 0.26]) {
      const lidBand = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.115, boxD + 0.055), mats.rustedIron);
      lidBand.position.set(bx, 0.05, boxD * 0.5);
      this.rustCacheLid.add(lidBand);
    }
    crate.add(this.rustCacheLid);

    // Heavy rusted iron padlock & latch on front face
    const hasp = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.18, 0.05), mats.rustedIron);
    hasp.position.set(0, boxH - 0.04, boxD * 0.5 + 0.02);
    crate.add(hasp);
    const padlock = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.11, 0.07), mats.rustedIron);
    padlock.position.set(0, boxH - 0.11, boxD * 0.5 + 0.055);
    crate.add(padlock);

    g.add(crate);
    this.colliders.push({ x: cacheX, z: cacheZ, radius: 0.58 });

    // 5. Weathered Log Bench beside the hearth
    const benchX = 33.4;
    const benchZ = -35.1;
    const benchY = terrain.getHeight(benchX, benchZ);
    const bench = new THREE.Group();
    bench.position.set(benchX, benchY, benchZ);
    bench.rotation.y = 0.22;

    const benchStump1 = this.createTimberPost(0.17, 0.42, mats.waterloggedPine);
    benchStump1.position.set(-0.68, 0.19, 0);
    bench.add(benchStump1);
    const benchStump2 = this.createTimberPost(0.17, 0.42, mats.waterloggedPine);
    benchStump2.position.set(0.68, 0.19, 0);
    bench.add(benchStump2);

    const benchLog = this.createLogBeam(1.85, 0.21, mats.bleachedWood);
    benchLog.position.set(0, 0.44, 0);
    bench.add(benchLog);
    g.add(bench);
    this.colliders.push({ x: benchX, z: benchZ, radius: 0.65 });

    // 6. Abandoned surveyor's transit tripod & weathered wooden survey stake
    const stakeX = 29.2;
    const stakeZ = -38.2;
    const stakeY = terrain.getHeight(stakeX, stakeZ);
    const tripod = new THREE.Group();
    tripod.position.set(stakeX, stakeY, stakeZ);
    tripod.rotation.z = 0.18;
    tripod.rotation.y = 0.6;
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const leg = this.createTimberPost(0.035, 1.38, mats.roughTimber);
      leg.position.set(Math.cos(a) * 0.26, 0.62, Math.sin(a) * 0.26);
      leg.rotation.z = Math.cos(a) * 0.22;
      leg.rotation.x = -Math.sin(a) * 0.22;
      tripod.add(leg);
    }
    const scope = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 0.36, 10), mats.rustedIron);
    scope.position.set(0, 1.28, 0);
    scope.rotation.z = 0.35;
    scope.castShadow = true;
    tripod.add(scope);
    g.add(tripod);

    // Scattered firewood stack beside shelter
    for (let i = 0; i < 4; i++) {
      const fx = 36.2 + (i % 2) * 0.22;
      const fz = -39.2 - Math.floor(i / 2) * 0.18;
      const fy = terrain.getHeight(fx, fz);
      const log = this.createLogBeam(0.72 + rng() * 0.15, 0.08, mats.bark);
      log.position.set(fx, fy + 0.09 + (i >= 2 ? 0.14 : 0), fz);
      log.rotation.y = 0.45 + (rng() - 0.5) * 0.18;
      log.castShadow = true;
      g.add(log);
    }
    this.tryPlaceAssetModel(g, assets, 'stump', 32.4, terrain.getHeight(32.4, -40.2), -40.2, 0.8, 1.0);
    this.tryPlaceAssetModel(g, assets, 'rock_moss', 38.2, terrain.getHeight(38.2, -38.4), -38.4, 1.3, 0.95);

    this.group.add(g);
  }

  // =========================================================================
  // 4. ANCIENT STANDING STONES MOSSY MONOLITH CIRCLE (-58, -20)
  // =========================================================================

  private buildStandingStonesCircle(
    terrain: TerrainSystem,
    assets: LoadedAssets,
    mats: ReturnType<LandmarkProps['createSharedMaterials']>
  ): void {
    const rng = createSeededRng(4004);
    const g = new THREE.Group();
    g.name = 'AncientStandingStones';

    const cx = -58.0;
    const cz = -20.0;
    const cy = terrain.getHeight(cx, cz);
    this.standingStonesPos = { x: cx, y: cy, z: cz };

    // Central low weathered mossy altar stone in the center of the circle
    const altar = this.createIrregularRock(1.18, 0.46, rng, mats.carvedMossMonolith);
    altar.position.set(cx, cy + 0.16, cz);
    altar.scale.set(1.22, 0.85, 0.96);
    altar.rotation.y = 0.4;
    altar.castShadow = true;
    altar.receiveShadow = true;
    g.add(altar);
    this.colliders.push({ x: cx, z: cz, radius: 1.15 });

    // 7 towering mossy granite monoliths forming an ancient slightly irregular megalith circle
    const count = 7;
    const circleRadius = 4.15;
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + 0.25 + (rng() - 0.5) * 0.14;
      const r = circleRadius + (rng() - 0.5) * 0.55;
      const mx = cx + Math.cos(angle) * r;
      const mz = cz + Math.sin(angle) * r;
      const my = terrain.getHeight(mx, mz);

      const height = 2.55 + (i % 3) * 0.55 + rng() * 0.42;
      const width = 0.92 + rng() * 0.34;
      const depth = 0.56 + rng() * 0.22;

      const monolith = this.createMonolithGeometry(width, height, depth, rng, mats.carvedMossMonolith);
      monolith.position.set(mx, my - 0.22, mz);
      // Face roughly toward center of circle with ancient weathered lean!
      monolith.rotation.set(
        (rng() - 0.5) * 0.16,
        -angle + Math.PI * 0.5 + (rng() - 0.5) * 0.22,
        (rng() - 0.5) * 0.16
      );
      monolith.castShadow = true;
      monolith.receiveShadow = true;
      g.add(monolith);

      // Lush mossy boulder footing nestled at the base of each monolith
      const mossFoot = this.createIrregularRock(0.58, 0.28, rng, mats.mossyStone);
      mossFoot.position.set(mx + (rng() - 0.5) * 0.8, my + 0.08, mz + (rng() - 0.5) * 0.8);
      mossFoot.castShadow = true;
      mossFoot.receiveShadow = true;
      g.add(mossFoot);

      this.colliders.push({ x: mx, z: mz, radius: 0.78 });
    }

    // 1 Fallen mossy monolith half-sunken into the misty alpine meadow
    const fallX = cx + 3.6;
    const fallZ = cz + 3.2;
    const fallY = terrain.getHeight(fallX, fallZ);
    const fallenStone = this.createMonolithGeometry(1.05, 3.1, 0.62, rng, mats.carvedMossMonolith);
    fallenStone.position.set(fallX, fallY + 0.14, fallZ);
    fallenStone.rotation.set(1.46, 0.72, 0.18);
    fallenStone.castShadow = true;
    fallenStone.receiveShadow = true;
    g.add(fallenStone);
    this.tryPlaceAssetModel(g, assets, 'rock_moss', cx - 3.4, terrain.getHeight(cx - 3.4, cz - 3.1), cz - 3.1, 2.1, 1.15);
    this.tryPlaceAssetModel(g, assets, 'rock_moss', cx + 4.1, terrain.getHeight(cx + 4.1, cz - 2.2), cz - 2.2, 0.4, 1.05);

    this.group.add(g);
  }

  // =========================================================================
  // 5. FROSTSPIRE SUMMIT BEACON STONE BRAZIER (-64, -78)
  // =========================================================================

  private buildFrostspireSummitBeacon(
    terrain: TerrainSystem,
    assets: LoadedAssets,
    mats: ReturnType<LandmarkProps['createSharedMaterials']>
  ): void {
    const rng = createSeededRng(5005);
    const g = new THREE.Group();
    g.name = 'FrostspireSummitBeacon';

    const bx = -64.0;
    const bz = -78.0;
    const by = terrain.getHeight(bx, bz);
    this.summitBeaconPos = { x: bx, y: by, z: bz };

    const beacon = new THREE.Group();
    beacon.position.set(bx, by, bz);

    // Circular ancient dry-laid granite stone dais platform on Frostspire Summit
    const platformGeo = new THREE.CylinderGeometry(2.15, 2.42, 0.36, 14);
    const platform = new THREE.Mesh(platformGeo, mats.alpineSnowStone);
    platform.position.y = 0.12;
    platform.receiveShadow = true;
    platform.castShadow = true;
    beacon.add(platform);

    // Perimeter flat flagstones ringing the dais edge
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const flag = this.createIrregularRock(0.42 + rng() * 0.12, 0.18, rng, mats.alpineSnowStone);
      flag.position.set(Math.cos(a) * 1.85, 0.25, Math.sin(a) * 1.85);
      flag.rotation.y = rng() * 6.28;
      flag.castShadow = true;
      flag.receiveShadow = true;
      beacon.add(flag);
    }

    // Ancient waist-high stone signal-fire brazier (2 stacked stone rings + iron basket + charred pyre!)
    const brazierStones = 13;
    for (let tier = 0; tier < 2; tier++) {
      const yTier = 0.32 + tier * 0.30;
      const rad = 1.12 - tier * 0.06;
      for (let i = 0; i < brazierStones; i++) {
        const a = ((i + tier * 0.5) / brazierStones) * Math.PI * 2;
        const stone = this.createIrregularRock(
          0.28 + rng() * 0.07,
          0.24 + rng() * 0.06,
          rng,
          i % 2 === 0 ? mats.alpineSnowStone : mats.sootyStone
        );
        stone.position.set(Math.cos(a) * rad, yTier, Math.sin(a) * rad);
        stone.rotation.set((rng() - 0.5) * 0.15, -a, (rng() - 0.5) * 0.15);
        stone.castShadow = true;
        stone.receiveShadow = true;
        beacon.add(stone);
      }
    }

    // Heavy wrought-iron fire-basket ring crowning the stone brazier
    const ironRing = new THREE.Mesh(new THREE.TorusGeometry(0.98, 0.045, 8, 22), mats.rustedIron);
    ironRing.position.y = 0.86;
    ironRing.rotation.x = Math.PI / 2;
    ironRing.castShadow = true;
    beacon.add(ironRing);

    // Charred timber pyre stacked neatly inside the Frostspire signal brazier
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const pyreLog = this.createLogBeam(1.12, 0.09, mats.charredWood);
      pyreLog.position.set(Math.cos(a) * 0.22, 0.52 + (i % 2) * 0.14, Math.sin(a) * 0.22);
      pyreLog.rotation.set(0.18, a + Math.PI / 2, 0.12);
      pyreLog.castShadow = true;
      beacon.add(pyreLog);
    }

    // Subtle glowing coal bed (hidden until player ignites Frostspire Summit signal fire!)
    this.summitEmberMat = new THREE.MeshStandardMaterial({
      color: 0x2a0e05,
      emissive: new THREE.Color(1.0, 0.42, 0.08),
      emissiveIntensity: 2.4,
      roughness: 0.95,
    });
    this.summitEmberMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.82, 0.72, 0.18, 12), this.summitEmberMat);
    this.summitEmberMesh.position.y = 0.48;
    this.summitEmberMesh.visible = this.summitBeaconLit;
    beacon.add(this.summitEmberMesh);

    g.add(beacon);
    this.colliders.push({ x: bx, z: bz, radius: 1.55 });

    // Weathered alpine summit trail mast & wind-whipped signal pennant beside the beacon
    const mastX = bx - 2.65;
    const mastZ = bz + 1.85;
    const mastY = terrain.getHeight(mastX, mastZ);
    const mast = new THREE.Group();
    mast.position.set(mastX, mastY, mastZ);
    mast.rotation.z = 0.08;
    mast.rotation.x = -0.05;

    const pole = this.createTimberPost(0.075, 2.75, mats.bleachedWood);
    pole.position.y = 1.25;
    pole.castShadow = true;
    mast.add(pole);

    // Frayed crimson-ochre weathered signal pennant fluttering atop Frostspire Summit!
    const pennantGeo = new THREE.PlaneGeometry(1.05, 0.34, 10, 3);
    pennantGeo.translate(0.525, 0, 0);
    this.pennantBasePositions = new Float32Array(pennantGeo.getAttribute('position').array);
    const pennantMat = new THREE.MeshStandardMaterial({
      color: 0x9c3b26,
      roughness: 0.92,
      side: THREE.DoubleSide,
    });
    this.pennantMesh = new THREE.Mesh(pennantGeo, pennantMat);
    this.pennantMesh.position.set(0.06, 2.46, 0);
    this.pennantMesh.castShadow = true;
    mast.add(this.pennantMesh);
    g.add(mast);
    this.colliders.push({ x: mastX, z: mastZ, radius: 0.32 });

    // Wind-swept snowy granite cairn beside summit beacon
    const cairn2X = bx + 2.85;
    const cairn2Z = bz - 1.5;
    const cairn2Y = terrain.getHeight(cairn2X, cairn2Z);
    let yOff = 0;
    for (let i = 0; i < 5; i++) {
      const s = this.createIrregularRock(0.34 - i * 0.05, 0.18, rng, mats.alpineSnowStone);
      s.position.set(cairn2X + (rng() - 0.5) * 0.06, cairn2Y + yOff + 0.08, cairn2Z + (rng() - 0.5) * 0.06);
      s.castShadow = true;
      g.add(s);
      yOff += 0.15;
    }
    this.tryPlaceAssetModel(g, assets, 'rock_moss', bx - 3.1, terrain.getHeight(bx - 3.1, bz - 2.1), bz - 2.1, 0.6, 0.9);

    this.group.add(g);
  }

  /**
   * Optionally clones a photoscanned CC0 Poly Haven GLTF prop from assets.models flush onto y = 0.
   */
  private tryPlaceAssetModel(
    parent: THREE.Object3D,
    assets: LoadedAssets,
    modelKey: string,
    x: number,
    y: number,
    z: number,
    rotationY: number,
    scale: number
  ): void {
    const src = assets?.models?.[modelKey];
    if (!src) return;
    const clone = src.clone(true);
    clone.position.set(x, y, z);
    clone.rotation.y = rotationY;
    clone.scale.setScalar(scale);
    clone.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });
    parent.add(clone);
  }

  // =========================================================================
  // GEOMETRIC & TACTILE MATERIAL BUILDERS
  // =========================================================================

  private createSharedMaterials(assets: LoadedAssets) {
    const makePbrMat = (
      set: PbrTextureSet | undefined,
      tintHex: number,
      roughness: number,
      metalness: number,
      normalScale = 1.0
    ): THREE.MeshStandardMaterial => {
      const mat = new THREE.MeshStandardMaterial({
        color: tintHex,
        roughness,
        metalness,
        normalScale: new THREE.Vector2(normalScale, normalScale),
      });
      if (set) {
        mat.map = set.albedo;
        mat.normalMap = set.normal;
        mat.roughnessMap = set.roughness;
        if (set.ao) {
          mat.aoMap = set.ao;
          mat.aoMapIntensity = 0.85;
        }
      }
      this.weatherableMaterials.push({
        mat,
        baseRoughness: roughness,
        baseColor: new THREE.Color(tintHex),
      });
      return mat;
    };

    const rockSet = assets?.terrain?.rock;
    const woodSet = assets?.wood;
    const barkSet = assets?.bark;
    const ironSet = assets?.tools?.iron;
    const snowSet = assets?.terrain?.snow;

    const graniteStone = makePbrMat(rockSet, 0xe4e8ee, 0.86, 0.04, 1.15);
    const mossyStone = makePbrMat(rockSet, 0xa4b38d, 0.92, 0.01, 1.25);
    const wetShoreStone = makePbrMat(rockSet, 0x9aa2a6, 0.64, 0.05, 1.15);
    const sootyStone = makePbrMat(rockSet, 0x66625e, 0.94, 0.02, 1.1);
    // Frost-dusted alpine snow-granite for Frostspire Summit Beacon
    const alpineSnowStone = new THREE.MeshStandardMaterial({
      map: snowSet?.albedo ?? rockSet?.albedo ?? null,
      normalMap: rockSet?.normal ?? null,
      roughnessMap: snowSet?.roughness ?? rockSet?.roughness ?? null,
      normalScale: new THREE.Vector2(0.95, 0.95),
      color: 0xeef4fa,
      roughness: 0.82,
      metalness: 0.02,
    });
    this.weatherableMaterials.push({
      mat: alpineSnowStone,
      baseRoughness: 0.82,
      baseColor: new THREE.Color(0xeef4fa),
    });

    const weatheredWood = makePbrMat(woodSet, 0xd8cab6, 0.88, 0.02, 1.0);
    const roughTimber = makePbrMat(woodSet, 0xc6b194, 0.91, 0.02, 1.15);
    const bleachedWood = makePbrMat(woodSet, 0xe2dbcf, 0.84, 0.02, 1.0);
    const waterloggedPine = makePbrMat(barkSet ?? woodSet, 0x867d6d, 0.76, 0.02, 1.2);
    const bark = makePbrMat(barkSet, 0x9a856d, 0.93, 0.01, 1.25);
    const charredWood = makePbrMat(barkSet ?? woodSet, 0x3c3936, 0.96, 0.03, 1.35);

    const rustedIron = makePbrMat(ironSet, 0xb86e4c, 0.72, 0.52, 1.15);
    const darkIron = makePbrMat(ironSet, 0x4b5058, 0.54, 0.76, 0.8);
    const rope = makePbrMat(assets?.tools?.leather, 0xcab594, 0.94, 0.0, 0.8);

    // Ancient Standing Stones carved mossy monolith material with bright weathered granite & lush alpine moss
    const monolithTex = this.createCarvedMonolithTexture();
    this.disposedTextures.push(monolithTex);
    const carvedMossMonolith = new THREE.MeshStandardMaterial({
      map: monolithTex,
      normalMap: rockSet?.normal ?? null,
      roughnessMap: rockSet?.roughness ?? null,
      normalScale: new THREE.Vector2(1.25, 1.25),
      color: 0xe6ebe2,
      roughness: 0.90,
      metalness: 0.02,
    });
    this.weatherableMaterials.push({
      mat: carvedMossMonolith,
      baseRoughness: 0.90,
      baseColor: new THREE.Color(0xe6ebe2),
    });

    return {
      graniteStone,
      mossyStone,
      wetShoreStone,
      sootyStone,
      alpineSnowStone,
      weatheredWood,
      roughTimber,
      bleachedWood,
      waterloggedPine,
      bark,
      charredWood,
      rustedIron,
      darkIron,
      rope,
      carvedMossMonolith,
    };
  }

  private createIrregularRock(
    radius: number,
    height: number,
    rng: () => number,
    material: THREE.Material
  ): THREE.Mesh {
    const geo = new THREE.DodecahedronGeometry(radius, 1);
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const sy = height / Math.max(radius * 1.4, 0.05);
    const sx = 0.85 + rng() * 0.35;
    const sz = 0.85 + rng() * 0.35;
    const phase = rng() * 10;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      const jitter = 0.84 + 0.32 * Math.sin(x * 4.3 + phase) * Math.cos(z * 3.9 - phase) + (rng() - 0.5) * 0.14;
      x *= sx * jitter;
      z *= sz * jitter;
      y = y * sy * jitter;
      // Flatten underside slightly so rock sits flush on terrain
      if (y < -height * 0.35) y = -height * 0.35;
      pos.setXYZ(i, x, y, z);
    }
    geo.computeVertexNormals();
    return new THREE.Mesh(geo, material);
  }

  private createMonolithGeometry(
    width: number,
    height: number,
    depth: number,
    rng: () => number,
    material: THREE.Material
  ): THREE.Mesh {
    const geo = new THREE.BoxGeometry(width, height, depth, 3, 5, 2);
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const phase = rng() * Math.PI * 2;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      const v = (y / height) + 0.5; // 0 at base, 1 at crown
      // Taper slightly toward rugged rounded top crown
      const taper = 1.0 - v * 0.28;
      const chisel = 0.88 + 0.24 * Math.sin(x * 5.0 + y * 2.1 + phase) * Math.cos(z * 6.0 - y * 1.7);
      x *= taper * chisel;
      z *= taper * chisel;
      // Irregular slanted weathered crown
      if (v > 0.78) {
        y += Math.sin(x * 3.2 + phase) * height * 0.08;
      }
      pos.setXYZ(i, x, y + height * 0.5, z);
    }
    geo.computeVertexNormals();
    return new THREE.Mesh(geo, material);
  }

  private createGnarledPineLog(
    length: number,
    radius: number,
    rng: () => number,
    trunkMat: THREE.Material,
    limbMat: THREE.Material,
    includeRootBall: boolean
  ): THREE.Group {
    const grp = new THREE.Group();

    // Main tapered gnarled trunk lying horizontally along X
    const trunkGeo = new THREE.CylinderGeometry(radius * 0.56, radius * 1.05, length, 9, 4);
    trunkGeo.rotateZ(Math.PI / 2);
    const pos = trunkGeo.getAttribute('position') as THREE.BufferAttribute;
    const bendPhase = rng() * 6.28;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      const bow = Math.sin((x / length + 0.5) * Math.PI) * radius * 0.35;
      const gnarl = 1.0 + 0.14 * Math.sin(x * 2.5 + bendPhase);
      y = y * gnarl + bow;
      z = z * gnarl + Math.cos(x * 1.9 + bendPhase) * radius * 0.18;
      pos.setXYZ(i, x, y, z);
    }
    trunkGeo.computeVertexNormals();
    const trunk = new THREE.Mesh(trunkGeo, trunkMat);
    grp.add(trunk);

    // Broken weathered side branches jutting off trunk
    const branchCount = 3 + Math.floor(rng() * 3);
    for (let i = 0; i < branchCount; i++) {
      const bx = (rng() - 0.5) * length * 0.78;
      const bLen = 0.45 + rng() * 0.95;
      const bRad = radius * (0.22 + rng() * 0.16);
      const br = new THREE.Mesh(new THREE.CylinderGeometry(bRad * 0.45, bRad, bLen, 6), limbMat);
      br.position.set(bx, radius * 0.35, (rng() - 0.5) * radius * 0.5);
      br.rotation.set((rng() - 0.5) * 1.1, rng() * Math.PI * 2, (rng() - 0.5) * 1.1);
      grp.add(br);
    }

    // Exposed gnarled root crown at thick base end of fallen pine
    if (includeRootBall) {
      const rx = -length * 0.5;
      const rootCount = 4 + Math.floor(rng() * 3);
      for (let i = 0; i < rootCount; i++) {
        const a = (i / rootCount) * Math.PI * 2 + rng() * 0.4;
        const rLen = 0.42 + rng() * 0.52;
        const root = new THREE.Mesh(
          new THREE.CylinderGeometry(radius * 0.12, radius * 0.34, rLen, 6),
          limbMat
        );
        root.position.set(rx - Math.cos(a) * rLen * 0.28, Math.sin(a) * rLen * 0.32, Math.sin(a * 1.3) * rLen * 0.35);
        root.rotation.z = Math.PI * 0.5 + (rng() - 0.5) * 0.6;
        root.rotation.x = Math.cos(a) * 0.75;
        grp.add(root);
      }
    }

    return grp;
  }

  private createWeatheredStump(
    radius: number,
    height: number,
    rng: () => number,
    material: THREE.Material
  ): THREE.Group {
    const g = new THREE.Group();
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.88, radius * 1.35, height, 9), material);
    trunk.position.y = height * 0.45;
    trunk.castShadow = true;
    trunk.receiveShadow = true;
    g.add(trunk);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + rng() * 0.3;
      const root = new THREE.Mesh(new THREE.ConeGeometry(radius * 0.42, radius * 1.6, 5), material);
      root.position.set(Math.cos(a) * radius * 1.1, 0.12, Math.sin(a) * radius * 1.1);
      root.rotation.z = Math.cos(a) * 1.15;
      root.rotation.x = -Math.sin(a) * 1.15;
      g.add(root);
    }
    return g;
  }

  private createTimberPost(radius: number, height: number, material: THREE.Material): THREE.Mesh {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.85, radius * 1.1, height, 7), material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  private createLogBeam(length: number, radius: number, material: THREE.Material): THREE.Mesh {
    const geo = new THREE.CylinderGeometry(radius * 0.92, radius, length, 8);
    geo.rotateZ(Math.PI / 2);
    const mesh = new THREE.Mesh(geo, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  // =========================================================================
  // TACTILE PROCEDURAL ENVIRONMENTAL STORYTELLING TEXTURES
  // =========================================================================

  private createTrailPlaqueTexture(line1: string, line2: string): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;

    // Weathered pale birch wood grain background
    ctx.fillStyle = '#d8ccb6';
    ctx.fillRect(0, 0, 512, 256);
    for (let y = 0; y < 256; y += 4) {
      const shade = 175 + Math.floor(Math.sin(y * 0.12) * 14 + Math.cos(y * 0.37) * 8);
      ctx.fillStyle = `rgba(${shade}, ${shade - 12}, ${shade - 26}, 0.25)`;
      ctx.fillRect(0, y, 512, 2);
    }
    // Subtle weathered dark knots & edges
    ctx.strokeStyle = 'rgba(72, 54, 38, 0.45)';
    ctx.lineWidth = 10;
    ctx.strokeRect(6, 6, 500, 244);

    ctx.fillStyle = '#2b2017';
    ctx.font = 'bold 44px "Noto Serif SC", "Songti SC", "SimSun", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(line1, 256, 92);
    ctx.font = 'bold 40px "Noto Serif SC", "Songti SC", "SimSun", serif';
    ctx.fillText(line2, 256, 174);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private createSignboardTexture(title: string, subtitle: string): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;

    // Dark aged cedar plank woodgrain
    ctx.fillStyle = '#6f5b47';
    ctx.fillRect(0, 0, 512, 128);
    for (let y = 0; y < 128; y += 3) {
      const c = 78 + Math.floor(Math.sin(y * 0.19) * 16 + Math.cos(y * 0.07) * 12);
      ctx.fillStyle = `rgba(${c}, ${c - 14}, ${c - 26}, 0.35)`;
      ctx.fillRect(0, y, 512, 2);
    }
    ctx.strokeStyle = 'rgba(30, 22, 16, 0.55)';
    ctx.lineWidth = 6;
    ctx.strokeRect(4, 4, 504, 120);

    ctx.fillStyle = '#e6dcc8';
    ctx.font = 'bold 42px "Noto Serif SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(title, 256, 50);
    ctx.fillStyle = 'rgba(224, 214, 194, 0.72)';
    ctx.font = '22px Georgia, serif';
    ctx.fillText(subtitle, 256, 94);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private createCanvasTarpTexture(): THREE.CanvasTexture {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const rng = createSeededRng(9090);

    // Weathered expedition khaki-olive canvas base
    ctx.fillStyle = '#b2a68b';
    ctx.fillRect(0, 0, size, size);

    // Cross-woven canvas fabric fibers
    for (let i = 0; i < size; i += 3) {
      const alpha = 0.06 + rng() * 0.06;
      ctx.fillStyle = i % 6 === 0 ? `rgba(70, 62, 48, ${alpha})` : `rgba(220, 210, 190, ${alpha})`;
      ctx.fillRect(i, 0, 2, size);
      ctx.fillRect(0, i, size, 2);
    }

    // Rain streaks, damp mildew spots & weathered frayed lower edge
    for (let i = 0; i < 45; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const r = 14 + rng() * 56;
      const grad = ctx.createRadialGradient(x, y, 2, x, y, r);
      grad.addColorStop(0, y > 340 ? 'rgba(52, 68, 44, 0.24)' : 'rgba(68, 58, 42, 0.18)');
      grad.addColorStop(1, 'rgba(68, 58, 42, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Stitched expedition tarp seam lines
    ctx.strokeStyle = 'rgba(64, 54, 40, 0.45)';
    ctx.lineWidth = 3;
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.moveTo(size * 0.33, 0);
    ctx.lineTo(size * 0.33, size);
    ctx.moveTo(size * 0.67, 0);
    ctx.lineTo(size * 0.67, size);
    ctx.stroke();

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.needsUpdate = true;
    return tex;
  }

  private createCarvedMonolithTexture(): THREE.CanvasTexture {
    const w = 512;
    const h = 512;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    const rng = createSeededRng(4040);

    // Highland lichen-streaked weathered granite base
    ctx.fillStyle = '#9da3a0';
    ctx.fillRect(0, 0, w, h);

    for (let i = 0; i < 400; i++) {
      const x = rng() * w;
      const y = rng() * h;
      const rad = 4 + rng() * 26;
      const v = 118 + Math.floor(rng() * 68);
      ctx.fillStyle = `rgba(${v}, ${v + 4}, ${v + 2}, 0.28)`;
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
    }

    // Ancient vertical weathered carved rune channels running down monolith face
    ctx.strokeStyle = 'rgba(34, 40, 32, 0.65)';
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    const runes = [
      [[256, 140], [256, 340]],
      [[205, 185], [256, 145], [307, 185]],
      [[205, 265], [256, 225], [307, 265]],
      [[218, 325], [294, 325]],
    ];
    for (const pts of runes) {
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        if (i === 0) ctx.moveTo(pts[i][0], pts[i][1]);
        else ctx.lineTo(pts[i][0], pts[i][1]);
      }
      ctx.stroke();
    }

    // Rich lush alpine moss blanketing top crown and creeping down crevices!
    const mossGrad = ctx.createLinearGradient(0, 0, 0, h * 0.48);
    mossGrad.addColorStop(0, 'rgba(52, 84, 38, 0.92)');
    mossGrad.addColorStop(0.65, 'rgba(68, 98, 46, 0.52)');
    mossGrad.addColorStop(1, 'rgba(68, 98, 46, 0.0)');
    ctx.fillStyle = mossGrad;
    ctx.fillRect(0, 0, w, h * 0.5);

    // Bottom turf moss creep
    const baseMoss = ctx.createLinearGradient(0, h, 0, h * 0.72);
    baseMoss.addColorStop(0, 'rgba(48, 78, 36, 0.88)');
    baseMoss.addColorStop(1, 'rgba(48, 78, 36, 0.0)');
    ctx.fillStyle = baseMoss;
    ctx.fillRect(0, h * 0.7, w, h * 0.3);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private clearGroup(): void {
    while (this.group.children.length > 0) {
      const child = this.group.children[0];
      this.group.remove(child);
      child.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
        }
      });
    }
    this.tarpMesh = null;
    this.tarpBasePositions = null;
    this.tarpMaterial = null;
    this.kettlePivot = null;
    this.pennantMesh = null;
    this.pennantBasePositions = null;
    this.rustCacheLid = null;
    this.summitEmberMesh = null;
    this.summitEmberMat = null;
  }
}
