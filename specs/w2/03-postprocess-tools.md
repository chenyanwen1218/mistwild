# Wave 2 (v3) Spec: 60 FPS HDR Post-Process, GPU 3D Bokeh Modals & Natural Relaxed First-Person Hands (`src/rendering/PostProcessPipeline.ts`, `src/rendering/FirstPersonTools.ts`)

Read `reviews/v2_review_A.md`, `reviews/v2_review_B.md`, and `reviews/v2_review_C.md` first. Exclusive ownership: `src/rendering/PostProcessPipeline.ts`, `src/rendering/FirstPersonTools.ts`. Do NOT edit other files.

## Surgical Fixes Required (Every Line Verified by 3 Independent R2 Reviewers)

### 1. `src/rendering/FirstPersonTools.ts` — KILL "Toast-Fork Sausage-Finger Hands", 98 DC Overhead & Night Glowing Hands!
- **COMPLETELY FIX "烤面包叉手 / 木耙悬浮爪手" (`02`/`03`/`04`/`07`/`08`)**:
  - **Root cause caught by all 3 reviewers**: In idle empty-hand stance (`lines 2325-2339`), `rRotX = +0.24, lRotX = +0.24` pitched the 4 pale `0xd9b296` capsule fingertips STRAIGHT UPWARD into the bottom of the screen like two wooden toast forks!
  - **Sculpt Natural Relaxed Alpine Expedition Resting Pose**:
    * When empty-handed (`hands` equipped), lower the forearms gracefully (`y ≈ -0.44`, `z ≈ -0.34`, inward yaw `±0.22`) and **pitch palms slightly downward & inward** (`rotX ≈ -0.28`, `rotZ ≈ ∓0.18`) with **relaxed, softly curled fingers** tucked naturally into the leather fingerless alpine glove!
    * Show the rich textured **dark waxed wool alpine coat sleeves, ribbed oatmeal wool storm cuffs, and stitched saddle-leather gloved backs of the hands** resting subtly at the very bottom corners (at most 8–10% of screen height!) — **NEVER four upright pale sausage fingers poking into the frame!**
    * Tone down fingertip skin color to natural weathered alpine expedition tan-olive skin (`0xb9957d` / `0xc2a088`) with realistic subtle knuckle shading & normal bump (NOT bright pink-cream plastic!).
- **FIX Night Over-Bright Layer 1 Hands & Connect Campfire Warm Glow (`lines 1984-2000`)**:
  - **CRITICAL FIX**: At night without a lit torch or nearby campfire (`atmo.isNight && !torchLit`), slash Layer 1 `fpKeyLight` from `2.25` → **`0.55`**, `fpRimLight` from `1.10` → **`0.38`**, and `fpHemiLight` from `1.25` → **`0.26`**! Hands MUST sit quietly in natural moonlight shadow at night — NEVER glowing brighter than daytime!
  - Wire `setFireProximity(proximity: number, warmthPulse?: number): void` (0..1, called by `GameEngine.ts` when near lit campfire!) so when standing beside a roaring campfire (`04_campfire_rain_dusk.jpg`, `08_night_campfire_lake.jpg`), a warm flickering **underneath upward amber firelight (`PointLight` or warm lower `DirectionalLight` on Layer 1)** bathes the leather gloves, sleeves, and held tools in authentic dancing firelight!
- **PERFORMANCE KILL #2 (Cut 98 DC / 23K tris → <12 DC / <8K tris!)**:
  - Use `mergeGeometries` (from `three/examples/jsm/utils/BufferGeometryUtils.js`) to merge each hand's static sleeve + cuff + palm + knuckle guard + wrist strap + static finger segments per material! Reduce excessive `SphereGeometry(20,14)` segments on tiny3cm fingers to clean `SphereGeometry(10, 8)`!
  - **Export `createFirstPersonScene(): THREE.Scene`** (or `fpScene: THREE.Scene` containing the merged `FirstPersonTools` group + its 3 Layer 1 lights!) so `PostProcessPipeline` renders the tiny first-person gear in a dedicated ultra-lightweight pass WITHOUT re-rendering the entire 3D world scene! (Keep `this.group` accessible cleanly on `this.fpScene` and attached/synced cleanly — if `camera` transform is applied or `fpCamera` mirrors FOV & aspect, zero extra world traversal!)

### 2. `src/rendering/PostProcessPipeline.ts` — 60 FPS Bandwidth Surgery, True GPU 3D Bokeh UI Blur, Richer Shadows & Clean Dawn Mist
- **PERFORMANCE SURGERY (Cut 36 taps/pixel → ~13 taps/pixel for +10–15 FPS & unlock crisp smooth edges!)**:
  - In `COMPOSITE_FRAG` (`lines 476-884`):
    * Remove the redundant 4-tap full-res Sharpen pass (`lines 724-727`).
    * Replace the 3×9-tap `upsampleHalfScalar/RGBA` loops for AO/GodRays/ValleyMist with fast crisp 1-tap bilinear / lightweight 4-tap depth-guided upsample (cutting texture fetches by >60%!).
    * Skip `valleyMistRT` pass entirely when `targetMistStrength < 0.04` (e.g. clear noon / clear night!) — instant +3ms!
    * Skip `godRays` blur when `smoothedGodRayStrength < 0.008`!
  - **DEDICATED `fpScene` PASS (`lines 1322-1332`)**: When `fpScene` is provided (via `setFirstPersonScene(fpScene, fpCamera)`), render `fpScene` cleanly onto `mainRT` with `autoClear = false` (NO `scene.background` touch needed, ZERO traversal of world scene!). Fallback to existing Layer 1 fix if `fpScene` not set.
  - **Remove unnecessary `camera.updateProjectionMatrix()` every frame** (`line 1289` — only update if dirty or skip redundant call).
- **FIX Hazy White Morning Mist & Strengthen Shadow Contrast (`02`/`03`)**:
  - Reduce overly heavy morning `valleyMist` during `'misty'` + dawn (`lines 1555, 1569`): drop from `1.18` down to clear, atmospheric layered `0.52–0.64` so `02_gameplay_spawn.jpg` shows golden dawn light kissing the jagged peaks instead of a milky white curtain!
  - Lower SSAO dark floor from `0.38` → **`0.12`** (`lines 102-105`) and strengthen subtle contact grounding so sunlit grass, rocks, and trees have crisp, sculpted shadow depth!
  - Calibrate AgX/ACES tonemapper slightly richer contrast & saturation (reduce AgX desaturation wash from 58% → 38%) so emerald meadows, cobalt alpine skies, and fiery orange campfires pop like a Leica photograph!
- **TRUE GPU 3D BOKEH BLUR BEHIND UI MODALS (`05_crafting_backpack.jpg`, `06_topographic_map.jpg`)**:
  - Add `setUiBlurAmount(amount: number): void` (`0..1`)! When `screen === 'crafting' | 'map' | 'paused'`, smoothly apply a fast, silky **GPU depth-of-field bokeh blur** directly to the rendered 3D world behind the crisp UI panels (ZERO CSS `backdrop-filter` overhead, genuine cinematic 3D bokeh polish!).
- **SUBTLE CINEMATIC RAINDROP REFRACTION ON LENS (`04_campfire_rain_dusk.jpg`)**:
  - When `atmo.rainIntensity > 0.2 && !uiBlurActive`, add ultra-subtle, delicate out-of-focus raindrop refraction highlights on the periphery of the lens (tasteful, never distracting) + slightly deeper, moodier storm-dusk steel-blue grading (NOT pink/magenta!).

Verify zero TS errors in `src/rendering/PostProcessPipeline.ts` and `src/rendering/FirstPersonTools.ts` with `npx tsc --noEmit`, then post `[done] @指挥官`.
