# Wave 1 (v2) Upgrade Spec: Roaring Campfires, Cinematic Rain, Sculpted Red Deer & Zero Yellow Pillar (`src/vfx/**`)

You are executing a **ruthless AAA visual + performance overhaul** based on independent 3-person review reports (`reviews/v1_review_A.md`, `reviews/v1_review_B.md`, `reviews/v1_review_C.md`).
Read those reviews first. Exclusive file ownership: `src/vfx/**`. Do NOT edit other files.

## Critical Fixes & Upgrades Required

### 1. `src/vfx/weatherParticles.ts`
- **COMPLETELY DELETE the 6.5m giant translucent yellow cylinder (`lines 368-458`)!**
  - Replace `spawnDiscoveryGlow(pos)` with a **subtle, poetic grounded golden spark & delicate moss-light shimmer** (max height 1.3m, soft radial falloff, strict depth test, fades to zero within 3.5m of camera, lasts 2.2s) — NEVER obscures the viewport!
- **UPGRADE CINEMATIC RAIN**:
  - Replace harsh 1px white `LineSegments` (`lines 113-187`) with **multi-layer depth-faded translucent rain streaks** (soft tapered alpha gradient in custom GLSL shader, angled cleanly by wind, darker/softer in background, crisp near-camera, zero MS-Paint white lines!) PLUS dynamic splash-ring ripples on ground/water!
- **ENHANCE VALLEY MIST & ADD ALPINE SNOW FLURRIES**:
  - Upgrade low valley mist ribbons over Mirrorwater Tarn during dawn/misty/rain so they look like genuine wispy volumetric alpine mist.
  - Add subtle **3D falling alpine snowflakes** automatically visible when `ambientTempC < 3.0 && playerPos.y > 18` (or during snow weather)!
  - Add `setHiddenInReflection(hidden: boolean)` (or `getReflectionHiddenGroup()`) so rain/mist/glows don't corrupt lake reflections!

### 2. `src/vfx/campfireVfx.ts`
- **PERFORMANCE KILL #1 (`line 319, 379`)**:
  - **SET `light.castShadow = false` ALWAYS!** Never enable 6-face cube shadows on `PointLight`! Replace with a soft animated radial warm light-pool decal right on the ground beneath the fire + pulsing ember glow! (Instant **+35–45 FPS** and **-2.0M triangles**!)
- **CINEMATIC ROARING VOLUMETRIC CAMPFIRE**:
  - Make built campfires look EXTRAORDINARY in both rain and starry night: richer, taller, multi-layered dancing GLSL fire tongues (white-gold core → curling amber flame → crimson base), glowing charred firewood logs with pulsing red ember cracks, drifting bright sparks swirling up into the night sky, thick wind-bent smoke column (warm-lit amber near flame base, silver-blue higher up)!
  - Ensure `fire_pit` stone ring uses our newly decimated 1.2k-tri model with `castShadow = false`!
  - Add `summitBeaconLit: boolean` state (`setSummitBeaconLit(lit: boolean)`): when true, ignites a **DRAMATIC 4.5m-tall roaring alpine signal beacon fire + swirling ember column + towering subtle warm smoke/beacon glow at Frostspire Summit** visible across the valley!

### 3. `src/vfx/wildlifeModels.ts` & `src/vfx/VfxAndWildlifeSystem.ts`
- **KILL PS1 blocky toy deer (`wildlifeModels.ts:75-238`)!**
  - Rebuild Alpine Red Deer as a **sleek, anatomically sculpted graceful animal**: smooth contoured torso with deep chest and tapered hindquarters, graceful sloping neck & sculpted elongated head with dark wet nose & swiveling ears, slender articulated multi-segment legs with natural knee/hock joints & dark hooves, pale buff rump patch & dark dorsal back stripe using a procedural fur-grain PBR coat texture (`albedo` + subtle `normal` + `roughness`), and organic curving branching antlers on stags! Keep deer meshes cleanly merged/batched per body part (low Draw Calls, NO 30 separate shadow-casting spheres per deer!).
  - Replace boxy plank birds (`lines 243-330`) with sleek swept curved feathered wings & tapered tail silhouette!
- **KILL deer standing in Mirrorwater Tarn OR next to campfires!**
  - Fix deer spawn positions in `VfxAndWildlifeSystem.ts:119-135`: ALL 6 deer MUST spawn strictly on DRY sunlit meadow/shore hills where `terrain.getWaterDepth(x, z) === 0 && terrain.getLakeDistance(x, z) > 6.0` (e.g. `(-12, 22)`, `(16, 26)`, `(-24, 6)`, `(18, 8)`, `(-8, 34)`, `(36, 4)` — verify every single one is dry land in `TerrainSystem`!).
  - **FIX water avoidance EVERY SINGLE FRAME (even while `grazing` or `alert`!)**: if `terrain.getWaterDepth(x, z) > 0.01` OR `terrain.getWaterDepth(nextX, nextZ) > 0.02`, NEVER enter the water — smoothly steer tangent away from the lake shoreline! Only occasionally drink from dry shore (feet strictly on dry land `lakeDistance ≈ 0.5..1.8m`)!
  - **ADD FIRE AVOIDANCE & PREDATOR/NOISE AVOIDANCE**: Pass active campfire positions (plus `torchLit`) into `VfxAndWildlifeSystem.update(...)`! Deer MUST flee/steer away from ANY lit campfire within `16m` (and NEVER walk up to campfires!). Keep deer alert to players at night too! When fleeing around lake edges, steer cleanly along shoreline tangent so deer NEVER freeze!
  - **ACTIVATE WILDLIFE AUDIO**: Accept optional `onWildlifeSound?: (sound: 'deer_step' | 'bird_startle', x: number, y: number, z: number) => void` callback (or expose `pendingWildlifeSounds` array!) so fleeing deer actually play spatial `deer_step` hoofbeats and startled birds actually burst into flight with `bird_startle` wingbeats!
  - Support **hunting soaring birds** as well as deer and lake fish!
  - Keep public API 100% compatible (`group`, `wildlife`, `init`, `syncStructures`, `spawnWoodChips`, `spawnTreeFallBurst`, `spawnSmokeBurst`, `spawnRipple`, `spawnDiscoveryGlow`, `harvestWildlife`, `update`, `reset`) PLUS new methods `setSummitBeaconLit(lit: boolean)` and `setTorchLit(lit: boolean)`.

Verify zero TS errors in `src/vfx/**` with `npx tsc --noEmit`, then post `[done] @指挥官`.
