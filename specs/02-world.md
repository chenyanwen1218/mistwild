# Spec: World, Terrain, Water & Atmospheric Sky (`src/world/**`)

Read `src/types/game.ts` and `ARCHITECTURE.md` first. You may import `LoadedAssets` from `../assets/TextureLibrary` and `ITerrainSystem` (define and export `ITerrainSystem` in `src/world/TerrainSystem.ts`). Do NOT edit any files outside `src/world/**`.

## Deliverables

### 1. `src/world/TerrainSystem.ts` & `src/world/terrainShader.ts`
- Export `ITerrainSystem` interface and `export class TerrainSystem implements ITerrainSystem`.
- Deterministic 440m×440m sculpted alpine glacial valley (220×220 grid) built around `WORLD_CONFIG`:
  - Spawn bluff at `(-14, 38)` elevated (~6.5m) with unobstructed panoramic view north-east over Mirrorwater Tarn and north-west toward Frostspire Summit.
  - Mirrorwater Tarn lake basin centered around `(26, -18)` with organic irregular shoreline, pebble shallows, deep glacial trough down to `y = -4.8`.
  - Flowing mountain creek carved from `CREEK_START (-28, -118)` down into lake at `CREEK_END (2, -38)` with gentle cascade rapids.
  - Southern & western pine-meadow basin (`y ≈ 2..10m`), misty western hollow for Standing Stones `(-58, -20)`, eastern terrace for Abandoned Surveyor Camp `(34, -38)`, walkable granite ascent up north-west to Frostspire Summit `(-64, -78, y ≈ 34m)` with alpine snowline above `y ≈ 24m`.
  - Distant ring of towering jagged alpine granite & snow peaks surrounding the valley (radius 230m..620m, up to 135m tall) so there is ZERO void on any horizon!
  - Bake vertex AO, moisture, and shoreline-distance attributes into terrain geometry.
  - Implement `getHeight`, `getNormal`, `getSlope`, `getBiomeWeights`, `getSurfaceType`, `getWaterLevelAt`, `getWaterDepth`, `getLakeDistance`, `isInsideBounds`, `heightfield`, `heightSegments`, `size`, `group`, `init(assets: LoadedAssets)`, `update(dt, elapsed, atmo, playerPos)`, `getHeightmapTexture(): THREE.DataTexture`.
- `src/world/terrainShader.ts`: Extend `THREE.MeshStandardMaterial` via `onBeforeCompile` for AAA photorealistic terrain:
  - Triplanar rock mapping (zero stretching on steep cliffs!).
  - Seamless multi-biome blending (dark mossy pine-needle forest floor, lush alpine meadow grass with macro color variation to prevent tiling, wet dark lakeshore pebbles/mud near `LAKE_LEVEL`, fractured granite cliffs with upward moss tint, glistening alpine snowline).
  - Dynamic wetness & rain puddle shader uniforms (`uWetness`, `uRainIntensity`, `uTime`, `uSunDir`): darkens soil/rock in rain, drops roughness for wet specular sheen, forms animated raindrop-rippled puddles in flat spots!

### 2. `src/world/WaterSystem.ts`
- Export `export class WaterSystem` with `group: THREE.Group`, `init(assets: LoadedAssets, terrain: TerrainSystem, renderer: THREE.WebGLRenderer)`, `setQuality(preset: QualityPreset, reflectionsEnabled: boolean)`, `update(dt, elapsed, atmo, camera, playerPos, playerSpeed, playerSwimming)`.
- Gerstner multi-wave lake shader for Mirrorwater Tarn + sculpted shoreline clipping against terrain heightmap texture.
- Real-Time Planar Reflection Render Target (mirrored camera across `y = LAKE_LEVEL` rendering sky, mountains, trees, campfire with wave-slope distortion!).
- Schlick Fresnel, Beer-Lambert depth-based color absorption (crystal-clear emerald-amber shallows revealing submerged timber → deep glacial turquoise-teal), shoreline foam, sun sparkles, interactive concentric wake/ripple rings around player, raindrop ripples, and underwater surface Snell's window when submerged!
- Flowing mountain creek ribbon mesh from `CREEK_START` to `CREEK_END` with animated rapid foam.

### 3. `src/world/SkyWeatherSystem.ts`
- Export `export class SkyWeatherSystem` with `group: THREE.Group`, `sunLight: THREE.DirectionalLight`, `hemiLight: THREE.HemisphereLight`, `bounceLight: THREE.DirectionalLight`, `update(dt, elapsed, atmo, playerPos, quality)`, `applyAtmosphere(scene, atmo)`.
- Custom GLSL Rayleigh + Mie atmospheric scattering sky dome (Dawn, Morning, Noon, Golden Hour, Dusk, Starry Moonlit Night with sun disc, twilight band, moon, twinkling stars + Milky Way).
- Animated drifting sunlit FBM volumetric clouds with silver-lining forward scattering.
- High-res shadow-casting `DirectionalLight` (2048x2048 PCFSoftShadowMap tightly fitted & texel-snapped around player), physically-calibrated sky/ground `HemisphereLight` & opposite-horizon bounce light for rich GI approximation, and smooth exponential height fog / aerial perspective!

### 4. `src/world/LandmarkProps.ts`
- Export `export class LandmarkProps` with `group: THREE.Group`, `rustCachePos: Vec3`, `surveyorFirePos: Vec3`, `standingStonesPos: Vec3`, `summitBeaconPos: Vec3`, `init(terrain: TerrainSystem, assets: LoadedAssets)`, `update(dt, elapsed, atmo)`.
- Environmental storytelling landmarks flush on terrain height: Trailhead Stone Cairn & signpost at spawn, submerged drowned pine & lakeside driftwood at Mirrorwater Tarn, Abandoned Surveyor Camp `(34, -38)` (half-collapsed timber frame, wind-fluttering canvas tarp, stone hearth, rusted supply crate, hanging iron kettle, log bench), Ancient Standing Stones mossy monolith circle `(-58, -20)`, and Frostspire Summit Beacon stone brazier `(-64, -78)`.

Verify zero TS errors in `src/world/**` with `npx tsc --noEmit`, then post `[done]` to `@指挥官`.
