# Spec: Rendering Pipeline, Forest, Vegetation, First-Person Tools & VFX/Wildlife (`src/rendering/**`, `src/vfx/**`)

Read `src/types/game.ts` and `ARCHITECTURE.md` first. You may import `LoadedAssets` from `../assets/TextureLibrary`, `TerrainSystem`/`ITerrainSystem` from `../world/TerrainSystem`, and `PlayerTransform` from `../types/game`. Do NOT edit files outside `src/rendering/**` and `src/vfx/**`.

## Deliverables

### 1. `src/rendering/PostProcessPipeline.ts`
- Export `export class PostProcessPipeline` with `constructor(renderer: THREE.WebGLRenderer, width: number, height: number)`, `setSize(w: number, h: number, pixelRatio: number)`, `setQuality(preset: QualityPreset)`, `render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, atmo: AtmosphereState, settings: GameSettings, firePositions: Array<{ pos: Vec3; intensity: number }>, warmth?: number, exposureBias?: number)`, `dispose()`.
- True multi-pass HDR post-processing (`WebGLRenderTarget` HalfFloatType + DepthTexture):
  1. Main HDR scene pass (MSAA 4x on Ultra/High).
  2. GTAO / High-Quality Contact SSAO pass (depth-reconstructed normals + hemisphere sampling + bilateral blur). Respect `settings.ssaoEnabled`.
  3. Volumetric Crepuscular God Rays pass (radial occlusion raymarch from projected sun position, subtle & physical!). Respect `settings.godRaysEnabled`.
  4. Composite pass: localized campfire heat-shimmer UV refraction, SSAO contact grounding, subtle sun shafts, underwater aqueous absorption & caustics when `atmo.isUnderwater`, subtle freezing frost vignette when `warmth < 28`, ACES Filmic tone mapping + smooth dynamic eye-adaptation exposure + subtle cinematic split-toning & micro-contrast + gentle vignette. Keep image CRYSTAL CLEAR and photorealistic (never muddy, never over-bloomed!).

### 2. `src/rendering/ForestSystem.ts`
- Export `export class ForestSystem` with `group: THREE.Group`, `trees: TreeInstance[]`, `init(terrain: ITerrainSystem, assets: LoadedAssets)`, `chopTree(id: string, hitDirX: number, hitDirZ: number): { felled: boolean; fallPos?: Vec3 }`, `update(dt: number, elapsed: number, atmo: AtmosphereState)`, `reset()`.
- Photorealistic alpine conifer forest (NOT basic cones!): 4 archetypes (Alpine Spruce, Scots Pine with tall canopy & visible trunk, Mountain Fir, weathered Dead Snag) built with layered drooping bough skirts + alpha-tested needle-cluster PBR textures + textured bark trunks + custom wind-sway & sun-backlit subsurface vertex/fragment shader!
- ~240-300 instanced conifers framing the valley WITHOUT blocking the spawn overlook vista to Mirrorwater Tarn & Frostspire Summit, PLUS ~30 individually choppable hero pines/spruces along the playable valley floor that shudder on axe hits, topple smoothly along a realistic parabolic timber-felling arc over 2.6s, and leave splintered stumps!

### 3. `src/rendering/VegetationSystem.ts`
- Export `export class VegetationSystem` with `group: THREE.Group`, `resources: ResourceNode[]`, `init(terrain: ITerrainSystem, assets: LoadedAssets)`, `collectResource(id: string)`, `spawnBranchAt(x: number, y: number, z: number)`, `spawnStoneAt(x: number, y: number, z: number)`, `update(dt: number, elapsed: number, atmo: AtmosphereState)`, `reset()`.
- Lush organic `InstancedMesh` undergrowth with custom wind-wave shaders: ~3,000 alpine grass tufts in meadow drifts, ~450 arched woodland ferns in shade, ~350 alpine wildflowers (lupine, arnica, daisies), ~220 lakeshore cattails/reeds, and harvestable 3D `ResourceNode[]` (`branch`, `stone`, `berry_bush` with visible berries, `mushroom`, `herb`, `driftwood`).

### 4. `src/rendering/FirstPersonTools.ts`
- Export `export class FirstPersonTools` with `group: THREE.Group`, `setEquipped(slot: ToolSlot)`, `setBowDraw(amount: number)`, `triggerSwing()`, `triggerUse()`, `triggerPlace()`, `update(dt: number, elapsed: number, player: PlayerTransform, atmo: AtmosphereState, torchLit: boolean)`.
- Detailed articulated first-person expedition sleeves, gloved hands, and PBR-crafted tools positioned for camera child attachment (`camera.add(tools.group)`): Flint/Hardwood Handaxe, Curved Recurve Hunting Bow with bending flex/string/nocked arrow, Glowing Pine-Resin Torch with dynamic warm flame + PointLight, Crafted Canteen, and natural bare hands — with breathing sway, walk/sprint bob, swing anticipation/strike curve, and bow tension!

### 5. `src/vfx/VfxAndWildlifeSystem.ts`
- Export `export class VfxAndWildlifeSystem` with `group: THREE.Group`, `wildlife: WildlifeEntity[]`, `init(terrain: ITerrainSystem, assets: LoadedAssets)`, `syncStructures(structures: PlacedStructure[])`, `spawnWoodChips(pos: Vec3, dir: Vec3, count?: number)`, `spawnTreeFallBurst(pos: Vec3)`, `spawnSmokeBurst(pos: Vec3)`, `spawnRipple(pos: Vec3)`, `spawnDiscoveryGlow(pos: Vec3)`, `harvestWildlife(id: string)`, `update(dt: number, elapsed: number, atmo: AtmosphereState, playerPos: Vec3, structures: PlacedStructure[], quality: QualityPreset)`, `reset()`.
- Dynamic Campfires (volumetric GLSL flame, ember bed, rising sparks, wind-bent smoke column, flickering shadow-casting PointLight), 3D wind-slanted rain streaks, low valley morning mist ribbons over lake/hollows, sunlit pollen motes, cold visible breath vapor when chilly, chop wood chips, tree fall dust/needles, discovery glow.
- Living Wildlife (`this.wildlife`): 6 articulated Alpine Deer (sculpted torso, neck, head, antlers, 4 articulated legs with realistic grazing & fleeing bound gait, terrain-following!), 9 Soaring Mountain Birds circling peaks & taking off when startled, 8 Lake Fish swimming in Mirrorwater Tarn shallows!

Verify zero TS errors in `src/rendering/**` and `src/vfx/**` with `npx tsc --noEmit`, then post `[done]` to `@指挥官`.
