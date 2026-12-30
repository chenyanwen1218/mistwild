# Wave 2 (v3) Spec: Zero White-X Mist Streaks, Non-Cropped Cinematic Campfire, 22-DC Sculpted Red Deer & Summit Climax (`src/vfx/**`)

Read `reviews/v2_review_A.md`, `reviews/v2_review_B.md`, and `reviews/v2_review_C.md` first. Exclusive ownership: `src/vfx/**`. Do NOT edit other files.

## Surgical Fixes Required (Every Line Verified by 3 Independent R2 Reviewers)

### 1. `src/vfx/weatherParticles.ts` — KILL "White X Laser Scratches" on Mirrorwater Tarn & Tiny Embers
- **COMPLETELY DELETE the 20 rotated giant flat mist ribbon planes (`lines 575-650`)!**
  - All 3 independent reviewers flagged `04_campfire_rain_dusk.jpg` and `08_night_campfire_lake.jpg` having sharp white X-shaped laser scratches across Mirrorwater Tarn caused directly by `buildValleyMistRibbons`!
  - Delete those flat ribbon planes completely (`0` mist ribbon meshes, saving **-20 Draw Calls** too!). Lake & valley mist is now rendered purely by our upgraded 3D raymarched depth-aware volume mist in `PostProcessPipeline.ts` — silky, soft, zero sharp lines, zero X artifacts!
- **Refine Rain Streaks & Fireflies (`04`/`08`)**:
  - Upgrade rain streaks with softer tapered alpha gradient and subtle dark-steel translucency (NO harsh white scratch lines!).
  - Shrink dusk fireflies (`line 1477`) to subtle delicate 2.5px warm-golden specks tucked mostly over shoreline reeds — NOT large orange polka-dots floating across the whole viewport in `08_night_campfire_lake.jpg`!
- **Add Wet-Clothing Campfire Steam Effect**:
  - Add `setDryingSteam(active: boolean, firePos?: Vec3)` so when a wet player warms up beside a campfire, delicate translucent wisps of rising white steam curl off them!

### 2. `src/vfx/campfireVfx.ts` — Photorealistic Blackbody Campfire (NO Overexposed Flat White Strip!) & Unified Epic Summit Beacon
- **KILL Overexposed Flat Pale-Yellow Flame (`lines 220-228, 923-960`)**:
  - Reduce linear HDR additive fire brightness from `vec3(6.2, 4.85, 2.55)` down to physically layered blackbody values (`crimson base [1.2, 0.22, 0.04]` → `rich curling orange tongues [2.8, 0.95, 0.18]` → `warm golden core [4.2, 2.4, 0.85]`) with proper alpha premultiplication/weighting so the flame shows rich, translucent, layered dancing orange tongues AND **glowing dark charred firewood logs with pulsing crimson ember cracks clearly visible inside the stone firepit**!
  - Shrink spark/ember particle max size from `18px` → **`6.5px`** (`line 549`) so sparks look like authentic tiny glowing embers drifting into the night sky instead of large orange polka-dots!
  - Add rain-hit steam hiss particles curling upward from the fire when raining (`atmo.rainIntensity > 0.3`)!
  - Keep `light.castShadow = false` (60 FPS!) + warm ground light pool decal + warm flickering campfire light!
- **UNIFIED EPIC FROSTSPIRE SUMMIT BEACON (`lines 673-770`)**:
  - Remove any visual overlap with `LandmarkProps` (we will coordinate: `VfxAndWildlifeSystem` owns the single colossal 5m-tall roaring alpine beacon fire + swirling golden ember vortex + distant valley-visible warm fire pillar at Frostspire Summit when `setSummitBeaconLit(true)` is called — NO double overlapping fires!).
  - Enhance summit beacon climax: dramatic soaring flame tongues, spiraling sparks drifting up into the stars, and warm golden atmospheric glow!

### 3. `src/vfx/wildlifeModels.ts` & `src/vfx/VfxAndWildlifeSystem.ts` — Cut 164 DC → ~24 DC, Strict Dry-Land Deer, 2-Bone Grounding & Floating Fish + Birds Climax!
- **PERFORMANCE KILL #3 (Slash 164 DC → ~24 DC!)**:
  - **Deer (`wildlifeModels.ts`)**: Currently each of 6 deer uses ~14 separate meshes (~90 DC + 18 shadow DC)! Merge static body parts per material (fur coat mesh + antler/hoof mesh + eyes mesh = **3 DC per deer** × 6 = **18 DC total**, `castShadow = false` on legs/antlers, soft grounded contact shadow disc!).
  - **Birds**: Instance or merge into 2 `InstancedMesh`es (body + feathered wings = **2 DC total** for all 9 birds instead of 27 DC!).
  - **Fish**: Instance or merge into 2 `InstancedMesh`es (**2 DC total** for all 8 fish instead of 16 DC!).
  - Total `VfxAndWildlifeSystem` Draw Calls drop from **164 DC → ~26 DC**!
- **KILL "Deer Standing in Mirrorwater Tarn Shallow Water" (`03_lake_shore.jpg`!)**:
  - **CRITICAL FIX caught by R2 Reviewer B in `03_lake_shore.jpg`!** Even though `getWaterDepth()` returned 0 for `h ∈ [0, 0.07]`, `WaterSystem` renders water up to `y = +0.14m` — so deer standing at `lakeSdf = 0.55` looked knee-deep in lake water!
  - Fix strictly:
    * Spawn ALL 6 deer strictly where `terrain.getLakeDistance(x, z) > 7.5m && terrain.getHeight(x, z) > 1.2m`!
    * Enforce **`nextLakeSdf >= 2.2m && terrain.getHeight(x, z) >= 0.45m`** EVERY SINGLE FRAME (even while grazing or shore-drinking — NEVER allow hooves into Mirrorwater Tarn!). Even dry-shore drinking stays strictly on dry pebble bank `lakeDistance >= 2.0m`!
- **UPGRADE Deer Visual Realism & Movement**:
  - Slightly improve neck/shoulder silhouette (shorter, more muscular sloping red-deer neck instead of stiff giraffe tube!), add subtle fur rim-lighting, ensure startled deer flee faster (`7.2 m/s`) when player sprints, swings an axe (`startleWildlife`), or lights a campfire!
- **Floating Dead Fish & Birds Summit Climax**:
  - When a lake fish is shot (`harvestWildlife` or `killFish`), spawn brief water splash burst + a floating fish belly-up on the lake surface for 20s before sinking so the player can wade up and press `[E]` to collect it!
  - Add `launchAllBirdsAcrossLake()` method so lighting the Frostspire Summit Beacon sends the entire flock of mountain birds soaring dramatically across Mirrorwater Tarn!

Verify zero TS errors in `src/vfx/**` with `npx tsc --noEmit`, then post `[done] @指挥官`.
