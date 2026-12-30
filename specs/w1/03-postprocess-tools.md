# Wave 1 (v2) Upgrade Spec: Cinematic HDR Post-Processing, Night Lighting & Alyx-Grade First-Person Hands/Tools (`src/rendering/PostProcessPipeline.ts`, `src/rendering/FirstPersonTools.ts`)

You are executing a **ruthless AAA visual + performance overhaul** based on independent 3-person review reports (`reviews/v1_review_A.md`, `reviews/v1_review_B.md`, `reviews/v1_review_C.md`).
Read those reviews first. Exclusive file ownership: `src/rendering/PostProcessPipeline.ts`, `src/rendering/FirstPersonTools.ts`. Do NOT edit other files.

## Critical Fixes & Upgrades Required

### 1. `src/rendering/PostProcessPipeline.ts`
- **FIX catastrophic 21:48 white night exposure (`line 1101`)**:
  - Current code sets `targetExposure = 1.52 - nearestFireNorm * 0.28` at night — BRIGHTER than daytime!
  - Replace with physically calibrated **Day/Night Exposure Curve**:
    * Bright alpine day: `targetExposure = 1.08` (crisp luminous daylight, rich contrast!)
    * Dawn / Golden Hour: `targetExposure = 1.15` (warm cinematic glow!)
    * Stormy / Rainy dusk: `targetExposure = 1.06` (moody storm clarity!)
    * **Starry Night (`atmo.isNight`)**: `targetExposure = 0.84 - nearestFireNorm * 0.14`! So night is genuinely rich deep midnight indigo, moonlit silver lake shimmers softly, and **warm campfire light radiates dramatically against the deep cold blue night!**
- **AAA Filmic Color Grade & Volumetric Atmosphere**:
  - Implement refined **AgX / ACES Filmic Tone Mapping** with authentic split-toning (crisp cool blue-indigo shadows + warm luminous golden highlights by day; rich sapphire night shadows + glowing warm amber firelight at night), subtle filmic micro-contrast, gentle realistic selective bloom (bright sun disc, moon shimmer, roaring campfire embers — ZERO muddy washed-out screen!), and **depth-aware low-lying valley mist** (subtle raymarched height mist clinging to Mirrorwater Tarn during dawn, misty weather, and rain!).
  - Support optional Photo Mode color filter presets (`uColorGrade`: `0` Natural Alpine, `1` Misty Slate, `2` Golden Amber, `3` Silver Night) passed cleanly or exposed via method `setColorGrade(mode)`.
- **MASSIVE PERFORMANCE SURGERY**:
  - **DISABLE 4× HalfFloat MSAA** on `high`/`ultra` (was burning ~108 MB/frame bandwidth on Intel Arc!); use crisp fast single-pass FXAA + subtle luminance sharpen!
  - Run SSAO & God Rays at **half resolution (`0.5×` width/height)** with edge-aware upsample — 2.5× faster AND smoother!
  - Optimize heat-shimmer loop & reuse all vectors/arrays (zero per-frame GC!).

### 2. `src/rendering/FirstPersonTools.ts`
- **COMPLETELY REPLACE the ugly dark brown LEGO brick fists & blocky black stone axe!**
- Add `init(assets: LoadedAssets): void` method (we will call it from `GameEngine.ts`!) so you ACTUALLY USE `assets.tools.{leather, cloth, flint, iron}` and `assets.wood` 512px PBR textures!
- **Sculpt Anatomically Natural Alpine Expedition Hands & Sleeves**:
  - Build smooth, contoured **expedition coat sleeves** (textured alpine wool/canvas cuffs with leather wrist straps) transitioning into **anatomically sculpted leather-gloved hands** (curved palm, stitched knuckle guard, naturally curved individual fingers + opposing thumb — NOT blocky `BoxGeometry` bricks!).
  - Fix dark double-multiplication bug (`color: 0xb0947e` × dark leather turned black!): use bright natural warm leather/canvas tints (`0xd8c2aa`, `0xc29a72`, `0xd9d2c5`) over the real PBR maps!
  - **Natural Resting Framing**: When empty-handed (no tool equipped), rest the gloved hands gracefully lower and subtly inward at the very bottom edge of the frame (`y ≈ -0.34`, slight natural breath sway) so they look like authentic first-person arms in *Firewatch* / *The Long Dark* — NEVER two brown wood blocks ruining landscape photography!
  - **Dedicated Layer 1 Lighting (FIX scene pollution!)**: Remove the global `fpFill` `DirectionalLight` that was lighting the ENTIRE 3D world at night! Instead, put all first-person tool meshes on `layers.set(1)` (and enable `camera.layers.enable(1)`) and attach a subtle soft `PointLight` / `DirectionalLight` strictly on `layers.set(1)` (plus gentle warm campfire tint when near fire!) — ZERO world lighting pollution AND hands/tools are ALWAYS beautifully lit with natural rim & key light!
- **Sculpt AAA Wilderness Tools**:
  - **Stone / Flint Handaxe**: Ergonomic curved hand-carved wooden haft (lathe/tapered wood cylinder with woodgrain PBR), intricate criss-cross braided rawhide lashings, knapped dark flint wedge blade with sharp pale chipped cutting bevel & subtle edge gleam!
  - **Recurve Hunting Bow**: Graceful curved laminated wooden limbs with horn nocks, thick braided 3D hemp bowstring (NOT invisible 1px line!) that stretches cleanly with bow draw, and realistic wooden arrow with feather fletching & knapped flint arrowhead! Hide nocked arrow when `arrowCount <= 0`!
  - **Pine-Resin Torch**: Charred knotted pine staff with resin-soaked cloth head, dynamic volumetric GLSL torch flame & rising embers + warm flickering PointLight illuminating dark woods!
  - **Crafted Canteen**: Stitched leather-wrapped alpine flask with cork stopper & braided strap!
  - **Full Air-Swing & Impact Feel**: `triggerSwing()` ALWAYS plays a weighted anticipation → rapid downstroke → muscle recovery arc (even swinging at air!), with subtle impact kick!

Verify zero TS errors in `src/rendering/PostProcessPipeline.ts` and `src/rendering/FirstPersonTools.ts` with `npx tsc --noEmit`, then post `[done] @指挥官`.
