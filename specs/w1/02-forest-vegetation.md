# Wave 1 (v2) Upgrade Spec: Photorealistic Conifers, Snow Boughs, Lush Meadow Carpet & Instancing Surgery (`src/rendering/ForestSystem.ts`, `forestShaders.ts`, `VegetationSystem.ts`, `vegetationShaders.ts`, `src/assets/**`)

You are executing a **ruthless AAA visual + performance overhaul** based on independent 3-person review reports (`reviews/v1_review_A.md`, `reviews/v1_review_B.md`, `reviews/v1_review_C.md`).
Read those reviews first. Exclusive file ownership: `src/rendering/ForestSystem.ts`, `src/rendering/forestShaders.ts`, `src/rendering/VegetationSystem.ts`, `src/rendering/vegetationShaders.ts`, `src/assets/proceduralTextures.ts`, `src/assets/TextureLibrary.ts`, `src/assets/manifest.ts`. Do NOT edit other files.

Note: The Coordinator ALREADY upgraded `public/assets/textures/{forest,grass,gravel,rock,snow}` with authentic Poly Haven alpine textures & lush green grass calibration AND decimated all 5 GLTF models (`dead_log` 2.3k tris, `rock_moss` 2.4k/boulder, `stump` 1.3k tris, `fern` 2.4k tris, `fire_pit` 1.2k tris)!

## Critical Fixes & Upgrades Required

### 1. `src/assets/proceduralTextures.ts` & `TextureLibrary.ts`
- **Botanical Photorealistic Foliage Textures** (replacing crude 512px thick brush strokes!):
  - Upgrade `createNeedleFoliageTexture`: generate a **razor-crisp, dense, feathery botanical alpine spruce/pine bough sprig RGBA texture** (1024×1024!) with hundreds of fine 1–2px tapered evergreen pine needles radiating along delicate dark woody twigs, natural color variation (deep forest shadow green → rich alpine pine green → warm sunlit needle tips), subtle specular waxy highlight in roughness, and clean feathered alpha edge! NO chunky 4px paint smears!
  - Add `createAlpineFoliageClusterTexture(renderer, kind: 'shrub' | 'berry_leaf' | 'flower_daisy' | 'flower_lupine' | 'grass_blade' | 'reed_blade')` producing crisp, organic botanical leaf/petal/blade alpha textures (NOT glowing pixel crosses!).
  - Add `createAlpineGrassGroundPbr(renderer)` and ensure `assets.foliage.*` and `assets.tools.*` are clean, crisp 512–1024px PBR maps!
  - Optimize `TextureLibrary.load(...)`: keep fast startup (<1.2s), avoid wasting CPU on unused textures, generate `uv1` helper `ensureUv1(geometry)` so `aoMap` actually works in Three.js r172!

### 2. Photorealistic Alpine Conifer Forest (`ForestSystem.ts`, `forestShaders.ts`)
- **FIX critical `instanceMatrix` World Normal Bug** in `forestShaders.ts` (`lines 429, 605`): properly transform object normal by `mat3(instanceMatrix)` when `#ifdef USE_INSTANCING` is defined!
- **KILL giant flat jagged green paper-plane boughs!**
  - Redesign conifer geometry (Alpine Spruce, Mountain Fir, Tall Scots Pine, Dead Snag): build trees from **slender, natural, multi-tier radial clusters of small drooping feathery needle sprigs** arranged organically along real dark-barked ascending & drooping branches — irregular airy silhouettes where sky peeks through delicate outer pine tips, deep rich shadowed canopy interior (baked canopy AO in vertex colors: dark interior → warm-lit outer tips!), and slender realistic trunk tapering!
  - Keep triangle count super lean per tree (~350–650 tris per tree × ~240 trees = <140k tris total!) using smart multi-sprig crossed feathery needle fans rather than giant solid paper triangles!
- **KILL "white origami paper umbrella" snow trees on Frostspire Summit (`07_frostspire_summit.jpg`)!**
  - Replace `forestShaders.ts:475` flat white overwrite! Instead:
    * Keep needle undersides & inner twigs deep dark alpine evergreen green!
    * Accumulate organic granular snow cushions (`snowMask`) STRICTLY on upward-facing outer branches (`worldNormal.y > 0.25` + organic FBM clump noise × needle alpha brightness), shaded with cool ice-blue shadow (`vec3(0.74, 0.84, 0.96)`) to crisp sunlit powder white (`vec3(0.97, 0.99, 1.0)`), so snowy conifers look like real snow-laden Alpine spruces!
    * Add subtle drifting alpine snowflake particles around Frostspire Summit (`y > 22m`)!
- **KILL night-brightening diffuse hack (`forestShaders.ts:499`)**: Multiply foliage lighting strictly by real `uSunIntensity` / `uNightFactor` so trees become rich dark silhouettes at night (NEVER glowing bright neon green at 21:48!).
- **PERFORMANCE**:
  - Enable `frustumCulled = true` (group distant static trees into 4–6 spatial sector `InstancedMesh` groups of ~40 trees each so frustum culling actually works!).
  - Instance decimated `dead_log` and `stump` via `InstancedMesh` (`castShadow = false` for distant forest decor, or `true` only for nearby hero logs — huge FPS win!).
  - For the ~26 choppable hero trees: share materials with a single instanced `aShudder` attribute instead of cloning 26 separate `MeshStandardMaterial` shader programs!

### 3. Lush Alpine Meadow Carpet, Realistic Shrubs/Flowers & 1,900-DC Instancing Surgery (`VegetationSystem.ts`, `vegetationShaders.ts`)
- **KILL "bald mud with 3,000 sparse black spikes"**:
  - Build a **player-centered / dense valley 26,000-blade curved GPU Alpine Meadow Grass Carpet** (plus dense concentration around Spawn Overlook, Mirrorwater Tarn shoreline, Surveyor Camp, and Standing Stones!) using ultra-lightweight curved multi-blade grass tuft geometry (3 curved blades per tuft = 9 tris/tuft, instanced, ZERO shadow casting, subtle dark root-to-sunlit-tip vertex gradient matched directly to the terrain's lush emerald-olive alpine grass color so ground looks like a seamless, velvety Alpine meadow like *Ghost of Tsushima* / *The Witcher 3*!).
  - Enable wind waves rippling across the meadow in real time, and darken smoothly at night (`uNightFactor`) so grass NEVER glows green in the dark!
- **KILL cartoon green icosphere + neon red ball berry bushes (`lines 1028-1052`)**:
  - Rebuild `berry_bush` using a slender woody branch framework + lush leafy botanical foliage alpha-cutout sprigs (deep natural alpine green) + delicate clusters of small matte deep-crimson / indigo blueberries tucked organically inside the leaves — **ZERO emissive glow**!
- **KILL glowing purple/white pixel-cross flowers**:
  - Rebuild wildflowers as natural, delicate botanical alpine blooms (soft lavender lupine spikes, cream-white mountain daisies with golden centers, subtle buttercup accents — **ZERO emissive!**) in natural organic drifts!
- **Upgrade lakeshore reeds/cattails** with curved veined botanical leaf blades & warm velvety brown cattail heads!
- **MASSIVE PERFORMANCE SURGERY (Cut ~1,900 Draw Calls → <25 Draw Calls!)**:
  - Replace ALL 139 individually created `THREE.Mesh` harvestable `ResourceNode`s (`branch`, `stone`, `berry_bush`, `mushroom`, `herb`, `driftwood`) AND all decimated `fern` instances with **batched `THREE.InstancedMesh` pools per resource type**!
  - When `collectResource(id)` is called, simply hide that instance by setting its matrix scale to `(0, 0, 0)`! When `spawnBranchAt`/`spawnStoneAt` is called, activate the next available slot in the branch/stone pool!
  - Keep `this.resources: ResourceNode[]` array with identical `id`, `kind`, `x`, `y`, `z`, `collected`, `respawnTimer` API so `SurvivalSystem` works seamlessly!
  - Remove `frustumCulled = false` on grass/ferns/reeds where safe or partition into spatial tiles so off-screen geometry is culled!
  - Remove hardcoded night-brightening diffuse in `vegetationShaders.ts` (`line 314`)!

Verify zero TS errors in your owned files with `npx tsc --noEmit`, then post `[done] @指挥官`.
