# Wave 3 (v4) Surgical Polish Spec: Fix Underwater Polka-Dot Screen, Bow Draw Right-Hand IK, Summit Beacon Exposure & Crisp Anti-Aliasing (`src/rendering/PostProcessPipeline.ts`, `src/rendering/FirstPersonTools.ts`)

Read `reviews/v3_review_A.md`, `reviews/v3_review_B.md`, and `reviews/v3_review_C.md` first. Exclusive ownership: `src/rendering/PostProcessPipeline.ts`, `src/rendering/FirstPersonTools.ts`. Do NOT edit other files.

## Surgical Fixes Required

### 1. `src/rendering/PostProcessPipeline.ts` — KILL Underwater Polka-Dot Blanket, Fix Summit Beacon Exposure & Upgrade Anti-Aliasing!
- **KILL `11_underwater_drowned_pines.jpg` Polka-Dot Static (`lines 801-808`)**:
  - **CRITICAL VISUAL FIX flagged by ALL 3 R3 reviewers!** In `COMPOSITE_FRAG`, the `uIsUnderwater` block currently overlays an 18px blocky `sin×cos` white dot grid across the top 60% of the screen!
  - Completely DELETE that blocky dot grid! Replace with serene, National Geographic–caliber underwater optics: crystal-clear emerald-aqua depth absorption, soft continuous organic light rays filtering downward from the shimmering water surface, crisp visibility of submerged drowned pine trunks and darting trout!
- **FIX `12_summit_beacon_night.jpg` Overexposed Left Light Wall (`lines 1490-1535`)**:
  - In `COMPOSITE_FRAG`, when multiple fire sources or the colossal Summit Beacon (`intensity > 1.8`) are close to the camera, clamp bloom & fire glare so the left side of `12_summit_beacon_night.jpg` shows **rich, detailed orange-gold dancing fire tongues & dark red-gold banner folds** instead of a blown-out flat white wall!
- **CRISP SMOOTH ANTI-ALIASING (`lines 476-884, 1171-1173`)**:
  - Upgrade `sampleSceneAA()` to crisp high-quality 9-tap directional contrast-adaptive FXAA / SMAA-lite + mild crisp edge clarity (without heavy blur) so pine needles, reeds, and distant peaks look razor-sharp and clean!
  - Slightly lighten UI modal scrim darkening when `setUiBlurAmount > 0` so `05_crafting_backpack.jpg` and `06_topographic_map.jpg` show warm, inviting golden-amber 3D bokeh depth behind the leather satchel and parchment map!

### 2. `src/rendering/FirstPersonTools.ts` — FIX `10_bow_drawn_hunt.jpg` Bow Right-Hand IK & Nocked Arrow + Visible Worn Clothing Cuffs!
- **FIX Full-Draw Bow Right-Hand Pose & Visible Nocked Arrow (`lines 2195-2295`)**:
  - **CRITICAL ANIMATION FIX flagged by ALL 3 R3 reviewers in `10_bow_drawn_hunt.jpg`!** Currently when `bowDrawAmount = 1.0`, the bow is upright with an arrow nocked, while the RIGHT gloved hand sits disconnected down in the bottom-right corner!
  - Implement authentic **2-handed Archery IK** when `bowDrawAmount > 0.02`:
    * Left hand holds the recurve bow steady on the left-center (`x ≈ -0.22, y ≈ -0.16, z ≈ -0.52`).
    * **Right hand smoothly tracks the arrow nock point** as `bowDrawAmount` goes `0 → 1` — drawing UP & INWARD toward the lower-right cheek/chest (`x ≈ +0.16 → +0.05, y ≈ -0.18 → -0.07, z ≈ -0.44 → -0.32`) with the right fingers pinched cleanly around the taut braided hemp bowstring & nocked flint arrow!
    * Make the nocked flint arrow (wooden shaft, feather fletching, dark flint broadhead) crisp, clearly visible resting across the bow riser at full draw (`bowDrawAmount > 0.15`)!
    * Zero NaNs, smooth lerp transition when lowering bow!
- **Visible Worn Clothing Cuffs (`setClothingVisuals(clothing)`)**:
  - Add `setClothingVisuals(clothing: Record<string, boolean>): void` so when the player crafts & wears `deer_cloak` (鹿皮披肩), `fur_wrap` (皮草护腕), or `alpine_poncho` (防雨斗篷), the first-person forearm cuffs visibly gain warm fur-trimmed leather bracers or waxed dark-green poncho cuffs!
- **Refine Hand & Axe Close-Up Craft**: Slightly deepen leather grain & stitch contrast on the Stone Handaxe rawhide binding and wool cuffs so `09_axe_chopping_tree.jpg` looks rich and tactile even up close!

Verify zero TS errors in `src/rendering/PostProcessPipeline.ts` and `src/rendering/FirstPersonTools.ts` with `npx tsc --noEmit`, then post `[done] @指挥官`.
