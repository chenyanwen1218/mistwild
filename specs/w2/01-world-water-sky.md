# Wave 2 (v3) Spec: Photorealistic Terrain, Caustics, Shoreline Boulders, Astronomy Sky & Fast-Reflection Lake (`src/world/**`)

Read `reviews/v2_review_A.md`, `reviews/v2_review_B.md`, and `reviews/v2_review_C.md` first. Exclusive ownership: `src/world/**`. Do NOT edit other files.

## Surgical Fixes Required (Every Line Verified by 3 Independent R2 Reviewers)

### 1. `src/world/SkyWeatherSystem.ts` — Astronomical Alignment, Golden Hour, Storm Sky, Visible Moon, Smooth Stars & Tighter Shadows
- **FIX Morning Sun Azimuth (KILL north-sun whiteout on `02_gameplay_spawn.jpg`)**:
  - In `GameEngine.ts` / `SkyWeatherSystem.ts`: Morning `07:27` sun MUST rise from **East-Northeast** (`sunDir` pointing East-Southeast `(+0.62, elev, +0.48)` or East `+X` so golden cross-light sweeps across Mirrorwater Tarn & Spawn Overlook from the RIGHT/SIDE, NEVER shining straight from North `-Z` into the spawn camera lens!).
- **FIX Golden Hour Sun Elevation & Azimuth (MAKE `03_lake_shore.jpg` BREATHTAKING!)**:
  - At `17:15–18:15`, solar elevation MUST drop low (`sunElevation ≈ 0.12–0.18 rad`, i.e. 7°–10° above horizon!) and azimuth MUST sit in the **West-Northwest** (`-X, -Z` direction, visible ahead-left across Mirrorwater Tarn!) so warm amber-gold sunlight rakes across the jagged Dolomite peaks (Alpenglow!), stretches dramatic long pine shadows across the emerald meadow, and lights up Mirrorwater Tarn's ripples in liquid gold!
- **FIX Stormy Rain Dusk Sky (`04_campfire_rain_dusk.jpg`)**:
  - When `atmo.weather === 'rain' || atmo.weather === 'storm'`, **SUPPRESS bright pink/coral/lavender dusk horizon** (`lines 687-698`)! Render brooding, dramatic, deep steel-slate & charcoal-indigo storm clouds with cold blue-gray rain mist (NEVER pastel pink-lavender in a rainstorm!).
- **FIX Visible Moon Position (`08_night_campfire_lake.jpg`)**:
  - Export `getEffectiveSunDirection(out?: THREE.Vector3): THREE.Vector3` and `getMoonDirection(out?: THREE.Vector3): THREE.Vector3`!
  - Place the luminous, moon-crater-textured silver-blue full/gibbous moon visibly in the **North-Northeast night sky** (`moonDir ≈ normalize(+0.18, 0.28, -0.94)`, right above the snow-capped peaks in `08_night_campfire_lake.jpg`!) with a soft ethereal lunar halo!
- **FIX Pixelated Square Stars (`lines 1012-1035`)**:
  - Render crisp round optical-PSF stars using `fwidth()` anti-aliasing + radial `smoothstep` falloff + varying realistic star magnitudes & subtle Milky Way dust lane — ZERO blocky 2×2/4×4 square pixels!
- **FIX Overly Bright Flat Day Lighting & Enable Crisp Shadows**:
  - Lower daytime `hemiLight` from `0.76` → `0.44–0.50`, `bounceLight` from `0.38` → `0.18–0.22`, daytime `scene.environmentIntensity` to `0.58–0.66` (keeping night `0.06`!) so sunlit surfaces and shaded alpine valleys have REAL 3D sculptural contrast!
  - Tighten directional shadow map frustum around player (`±42m`, `normalBias = 0.018`, `bias = -0.0004`) for crisp grounded tree & rock shadows without acne!
- **FIX Lightning Hook**: Expose `lastLightningEvent: { dirX: number; dirZ: number; distance: number; timestamp: number } | null` so `AudioEngine` plays spatial delayed thunder in exact sync with visual lightning flashes!

### 2. `src/world/TerrainSystem.ts` & `src/world/terrainShader.ts` — Marshmallow Snow, Bald Clay Shoreline, Waffle Caustics & Chunked Frustum Culling
- **KILL "Marshmallow Snow" on Frostspire Summit (`07_frostspire_summit.jpg`)**:
  - REMOVE the `[0.68, 1.0]` brightness clamp on `snow_02` (`terrainShader.ts:556-562`)! Restore crisp high-contrast wind-carved snow grain (Sastrugi ripples, fine ice-crystal specular sparkle, cool blue shadows) AND break through exposed dark blue-gray alpine granite ridges/crag outcrops on steep & noisy slopes!
  - Sculpt Frostspire Summit `(-64, -78)` with a flat, stable wind-carved granite/snow **viewing plateau** (so standing there NEVER triggers `CLIFF_SLIDE_SLOPE` cliff sliding!) flanked by jagged dark alpine rock spires!
- **KILL "Waffle-Grid Caustics" on Mirrorwater Tarn (`03_lake_shore.jpg`)**:
  - REMOVE regular periodic Voronoi grid caustics in `terrainShader.ts:594-601`! Replace with gentle, low-contrast **Curl domain-warped organic water caustics** (or let `WaterSystem` render a single ultra-organic warped caustic layer ONLY, ZERO double/triple tiling grid!).
- **KILL "Mint-Clay Flat Meadow" & "Smooth Beige Dam Shoreline"**:
  - In `terrainShader.ts:473-479`, remove the 34% flat mint-green overlay! Deepen alpine meadow grass into rich, earthy, multi-tonal alpine olive-emerald with organic dry-earth patches, strong fine micro-normal detail, and natural dark wet pebble/mud shoreline band (`lines 503-506`) that blends organically instead of looking like a smooth beige clay bank!
- **FIX `rock.ao.channel` Global Mutation Bug (`terrainShader.ts:224`)**:
  - NEVER mutate shared `assets.terrain.rock.ao.channel`! Clone the texture (`ao.clone()`) before setting `.channel = 1`!
- **FIX Excessive Hazy Wash on Distant Mountains & Enable Alpenglow**:
  - Reduce excessive `rayleighLift` wash (`lines 778, 795`) so the 3 jagged alpine mountain tiers show crisp sunlit snow ridges & deeply shadowed cool granite faces, catching warm golden **Alpenglow** at `16:30–18:30`!
- **PERFORMANCE — Chunk Distant Peaks**: Split distant mountain tiers into 8 angular sector chunks (with proper bounding spheres & `frustumCulled = true`) so ~65% of behind-camera distant mountain triangles are culled automatically!

### 3. `src/world/WaterSystem.ts` — 60 FPS Lake Architecture, Organic Caustics, Exact Moon Alignment & Crisp Reflections
- **PERFORMANCE KILL #1 (Slash 1.5M redundant tris / 280 DC per frame!)**:
  - Add a dedicated `submergedGroup: THREE.Group` (export `getSubmergedGroup(): THREE.Group` or allow `addSubmergedProp(obj)`) holding the **drowned submerged pine trunks & lakebed props ONLY** (~15K–25K tris!).
  - **Refraction Pass (`renderScreenSpaceRefraction`)**:
    - ONLY run when `distToLake < 42m` AND `camera.position.y < 20m`!
    - REMOVE `|| camMoved` forcing full refraction every single frame! Throttle to every 3rd frame (or every 2nd frame when swimming/wading in the lake!).
    - Temporarily hide `vegetationGroup`, `wildlifeGroup`, `resourcesGroup`, `weatherVfx`, `fpTools` (passed via optional `filterGroupsForWaterPass(hiddenGroups)`) during BOTH reflection and refraction so refraction ONLY renders terrain + submerged drowned logs + fish (~30K tris / ~12 DC instead of 812K tris / 310 DC!).
  - **Planar Reflection Pass (`renderPlanarReflection`)**:
    - ONLY run when `distToLake < 95m && camera.position.y < 22m` (**NEVER run reflection/refraction when standing up on Frostspire Summit `y > 22m`!** Instant huge FPS boost on `07_frostspire_summit.jpg`!).
    - Also hide `vegetationGroup`, `wildlifeGroup`, `resourcesGroup`, `weatherVfx` during reflection (reflects crisp sky, jagged mountains, shoreline pines, landmarks, and warm campfire glow at just ~180K tris / ~45 DC!).
    - Throttle to every 3rd frame on High (every 2nd on Ultra) at crisp `640×448`!
  - **Early-out Ripple Loop**: Add `uRippleCount` uniform (`int`) in fragment shader so the ripple loop breaks immediately after active ripples (`<= 6` instead of unconditional 16 iterations across every lake pixel!).
- **FIX Exact Moonlight Alignment (`line 283`)**:
  - Accept `setSunMoonDirections(sunDir: THREE.Vector3, moonDir: THREE.Vector3): void` (and/or read `this.skyWeatherRef.getMoonDirection()`) so at night, the shimmering silver lunar reflection path on Mirrorwater Tarn aligns **100% EXACTLY beneath the visible glowing moon in the night sky**!
- **KILL Waffle-Grid Caustics & Tin-Foil Rain Water (`lines 1101, 1281-1299`)**:
  - Remove double/triple periodic Voronoi grid caustics from `WaterSystem.ts:1281-1299`! Replace with smooth **dual-octave Curl domain-warped organic sun-caustics**!
  - Replace coarse `scale = 1.85` blobby rain ripples (`line 1101`) with fine high-frequency micro-capillary raindrop pitter-patter ripples and anisotropic horizontal wave lines so reflections of campfire and moon shimmer as fine luminous silk threads (NOT blotchy gray tin foil!).
  - Add `splashRipple(x: number, z: number, strength: number)` (alias for `addRipple`) so falling trees crashing into Mirrorwater Tarn & jumping fish create dramatic expanding splash waves!

### 4. `src/world/LandmarkProps.ts` — Spatial Frustum Culling, Mossy Lakeshore Boulders & Summit Beacon Framing
- **PERFORMANCE**: Split the 5 landmarks into 5 separate spatial child groups (one per landmark!) so `frustumCulled = true` actually culls off-screen landmarks (instead of 1 giant 200m bounding sphere forcing 105K tris into every single pass!) and set `castShadow = false` on distant non-interactive clutter (keeping shadows only on close cabin/monoliths)!
- **FIX Global `rock.ao.channel = 0` Bug**: Never mutate shared `assets.terrain.rock.ao.channel`! Always `.clone()` textures before changing `.channel`!
- **FIX Blocking Center Signpost**: Move the Trailhead Signpost from `(-7.8, 32.8)` off to the trail's right edge `(-3.5, 34.5)` angled naturally so it frames the right third WITHOUT sitting dead-center in `01_title.jpg`!
- **ADD 40 Natural Wet Mossy Granite Lakeshore Boulders & Pebble Clusters**: Ring Mirrorwater Tarn's shoreline organically (half-submerged wet boulders, shoreline mossy rock clusters, natural lake-edge driftwood) so the far bank in `03_lake_shore.jpg` looks wild, rugged, and ancient — ZERO bare smooth beige dam!
- **UPGRADE Frostspire Summit Beacon (`(-64, -78)`)**: Position the ancient stone beacon brazier & fluttering alpine flag cleanly at the edge of the summit overlook so looking Southeast across the valley (`07_frostspire_summit.jpg`) frames the stone brazier + fluttering flag on one side AND the breathtaking unobstructed panorama of Mirrorwater Tarn & distant snow peaks!
- **Prevent Duplicate Summit Fire**: Keep `setSummitBeaconLit(lit: boolean)` controlling the stone brazier embers & fluttering banner + subtle beacon glow (while `VfxAndWildlifeSystem` handles the single colossal unified roaring summit beacon flame, OR coordinate cleanly so there is NEVER double overlapping flame meshes!). Expose `setLanterGlow` / warm lantern at the Abandoned Surveyor Camp for cozy environmental storytelling!

Verify zero TS errors in `src/world/**` with `npx tsc --noEmit`, then post `[done] @指挥官`.
