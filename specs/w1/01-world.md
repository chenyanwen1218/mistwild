# Wave 1 (v2) Upgrade Spec: World, Dramatic Alpine Peaks, Photorealistic Lake & IBL Sky (`src/world/**`)

You are executing a **ruthless AAA visual + performance overhaul** based on independent 3-person review reports (`reviews/v1_review_A.md`, `reviews/v1_review_B.md`, `reviews/v1_review_C.md`).
Read those reviews first, plus `src/types/game.ts`. Do NOT edit any files outside `src/world/**`.

## Critical Fixes & Upgrades Required

### 1. `src/world/TerrainSystem.ts` & `src/world/terrainShader.ts`
- **Dramatic 3-Layer Alpine Distant Mountains (KILL smooth beige clay hills!)**:
  - Rebuild `buildDistantMountainRingMesh` with 3 depth tiers (180–320m forested granite cliffs, 320–540m sharp craggy Dolomites/Matterhorn-like jagged alpine spires using ridged multifractal `pow(ridged, 1.85)` + glacial U-valleys, 540–880m towering snow-capped horizon peaks) with much higher jagged silhouette detail.
  - Sculpt **Frostspire Summit (`(-64, -78)`)** into a dramatic wind-carved granite ridge with dark rock outcrops & crisp snow cornices (NOT a flat beige concrete dome!).
  - Fix terrain `castShadow = false` (terrain receives shadows, does NOT need to cast its own 200m mesh into the shadow map — huge FPS win!).
- **`terrainShader.ts` Photorealism & Night Fix**:
  - **CRITICAL BUG FIX**: Snow MUST use `assets.terrain.snow.normal` (NOT `uGrassNormal`!) and clean cool-blue-white crystalline snow shading (NEVER yellow-beige!). Bind `aoMap` cleanly and use proper micro-detail normal + roughness variation so alpine grass, pine needle humus, wet lakeshore pebbles, granite cliffs, and powder snow look genuinely photorealistic!
  - **CRITICAL NIGHT BUG FIX**: Distant mountains MUST darken properly at night (`uIsNight`, `uNightFactor` derived from `atmo.isNight` & `atmo.sunElevation`) with deep midnight alpine indigo-blue tones `[0.02, 0.035, 0.075]` — NEVER bright beige at 21:48! Also cool the daytime distant granite albedo (shift `rock_face_04` slightly cooler blue-slate granite, NOT warm yellow!).
  - Connect fog uniforms cleanly so `skyWeather.registerFogTarget(this.sharedFogUniforms)` drives unified Rayleigh cold-blue aerial perspective on distant peaks by day and deep indigo at night!

### 2. `src/world/WaterSystem.ts`
- **KILL ugly 360° white swimming-pool foam outline**: Remove unconditional white foam along the entire lake edge! Replace with subtle wet-shore meniscus darkening + delicate wind-driven gentle ripples ONLY in shallowest dynamic wave laps (alpha ≤ 0.14) + crisp pebble shoals visible through crystal-clear shallows.
- **Real Screen-Space Refraction Buffer (Refraction RT)**: Capture scene color behind water so submerged drowned pine logs, pebbles, and darting fish refract authentically through wave normals with Beer-Lambert depth absorption (clear alpine emerald-amber shallows → deep glacial sapphire-teal abyss)!
- **Real-Time Campfire & Moonlight Reflections on Lake**: Add `setFireSources(fires: Array<{ pos: Vec3; intensity: number }>): void` so lit campfires (and Frostspire Summit Beacon!) cast flickering warm golden-orange light streaks across nearby lake ripples — breathtaking in rain & starry night!
- **Performance & Reflection Hygiene**:
  - Tighten lake surface mesh bounds to snugly cover ONLY Mirrorwater Tarn (avoid 76% dry-land fragment `discard` overdraw!).
  - Remove global `renderer.clippingPlanes` switching! Instead use oblique clip plane OR clean `y >= LAKE_LEVEL` discard uniform on reflection materials / skip below-water props, AND add optional `hiddenObjects?: THREE.Object3D[]` parameter in `update(...)` so `fpTools` and `vfx` are hidden during planar reflection!
  - Update planar reflection every 2nd frame on High/Balanced (every frame on Ultra) at 512×384 for huge FPS savings.
  - Remove per-frame `new THREE.Color()` GC allocations.

### 3. `src/world/SkyWeatherSystem.ts`
- **ACTIVATE HDRI IBL (`scene.environment`)**:
  - Export `initEnvironment(renderer: THREE.WebGLRenderer, scene: THREE.Scene, assets: LoadedAssets): void` which uses `THREE.PMREMGenerator` to bake `assets.hdri` (plus procedural dawn/night tinting or dynamic `scene.environmentIntensity` & `scene.environmentRotation`) so EVERY PBR material in the world (wet rocks, wood, flint, leather, lake pebbles) gets real alpine sky IBL reflections!
  - Export `registerFogTarget(target: Record<string, THREE.IUniform>): void` so terrain & custom shaders share exact unified atmospheric height fog!
- **Cinematic Day & True Starry Night Lighting**:
  - Daytime/Morning/Golden Hour: Crisp alpine cobalt-blue zenith, warm luminous sunlit horizon, dramatic sculpted clouds with silver lining, strong warm golden sunlight + cool blue sky fill (real cinematic contrast, NO flat muddy gray sky!).
  - **STARRY NIGHT FIX**: At `atmo.isNight`, SKY IS DEEP VELVET MIDNIGHT INDIGO (`#040814` zenith → `#0a162c` horizon) with a bright glowing silver moon disc, dense twinkling stars & visible Milky Way band! Slash `sunLight` (moonlight) to `0.16` (cool silver-blue `[0.52, 0.68, 1.0]`), slash `hemiLight` to `0.10`, `bounceLight` to `0.04`, and `scene.environmentIntensity = 0.08` — so the night forest & mountains are authentic deep blue silhouettes illuminated gently by silver moonlight (NEVER bright beige daylight!).

### 4. `src/world/LandmarkProps.ts`
- Merge static landmark sub-meshes by material (or keep clean batched meshes) so landmarks cost <25 Draw Calls total (NOT 300+!). Fix `uv1` on meshes using `aoMap`.
- Fix Trailhead Overlook Cairn & Signpost near spawn: move cairn slightly off-center-left `(-18.5, 35.5)` so it frames the opening vista beautifully WITHOUT sitting right in front of the camera lens at `(-14, 38)`! Ensure carved Chinese signpost text faces the trail cleanly.
- Upgrade Frostspire Summit Beacon (`setSummitBeaconLit(lit)`) with a dramatic stone beacon ring, fluttering weathered banner, and glowing ember bed so when lit at night it's visible across the entire valley!
- Keep exact public API compatibility (`group`, `rustCachePos`, `surveyorFirePos`, `standingStonesPos`, `summitBeaconPos`, `colliders`, `init`, `update`, `setRustCacheOpened`, `setSummitBeaconLit`).

Verify zero TS errors in `src/world/**` with `npx tsc --noEmit`, then post `[done] @指挥官`.
