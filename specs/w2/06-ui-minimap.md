# Wave 2 (v3) Spec: AAA UI Polish, Live 120m Local Minimap, Zero Map Duplicates & Parchment Craft (`src/ui/**`, `src/styles.css`)

Read `reviews/v2_review_A.md`, `reviews/v2_review_B.md`, and `reviews/v2_review_C.md` first. Exclusive ownership: `src/ui/**`, `src/styles.css`. Do NOT edit other files.

## Surgical Fixes Required (Every Concrete Bug Caught by R2 Reviewers A, B & C!)

### 1. `src/ui/MinimapRenderer.ts` — KILL Duplicate `镜水冰湖` Label, Fix Clipped 5th Landmark & Live 120m Local Rotating HUD Minimap!
- **KILL Duplicate `镜水冰湖` Label (`06_topographic_map.jpg`, lines 310, 352, 356, 1314, 1538)**:
  - When landmark `mirrorwater_tarn` is discovered (or on the full Field Map), draw **ONLY ONE** elegant `镜水冰湖` label (NEVER both a blue lake name AND a duplicate framed `镜水冰湖` tag right next to it!).
- **FIX `霜顶主峰` vs `山 溪` Tight Overlap & Campfire/Player/Diamond Icon Overlap**:
  - Register campfire dots AND player arrow into `placedRects`, and apply clean radial de-overlap nudging (`>= 16px` separation) so the player arrow, campfire dot, and landmark diamond NEVER stack on top of each other!
  - Add extra clearance halo around `山溪` and `雾岭雪脊` so labels never touch border edges or dark terrain poorly.
- **UPGRADE Top-Right HUD Minimap to Live 120m Player-Centered Local Topographic Map!**
  - In `renderMinimap(canvas, snapshot)` (the compact HUD minimap), instead of always showing the entire 440m box with white snow-ringed corners, draw a **crisp, live, player-centered 110m×110m local topographic crop** centered on the player (`snapshot.player.position`) that smoothly follows the player as they hike through Mirrorwater Tarn, Surveyor Camp, Standing Stones, and Frostspire Summit (with clear cardinal N indicator, nearby campfire glow, and crisp cyan-amber player arrow)!
  - Keep the full 440m Swiss Alpine parchment map on the big Field Map (`[M]`)!

### 2. `src/ui/UIManager.ts` & `src/ui/formatters.ts` & `src/styles.css` — Fix Clipped Journal/Crafting, Warm Tactile Craft, Truthful Clothing & Save Button!
- **FIX 5th Landmark Card Clipping in `06_topographic_map.jpg` (`lines 871-925`)**:
  - Tighten vertical padding/gap slightly on `.mw-landmark-card` and make the 5-landmark list cleanly fit ALL 5 landmark cards INCLUDING the FULL text of `霜顶主峰` `"……整座山谷都将看见你的光芒。"` without cutting off the last two characters even at `1440×699`! Add subtle fade cue on scroll edges if viewport is tiny.
- **FIX Crafting Right-Column Bottom Clipping in `05_crafting_backpack.jpg`**:
  - Ensure the crafting recipe list has comfortable bottom padding and smooth scroll affordance so `水壶` and new clothing recipes are never half-cut off awkwardly!
- **ELEVATE Backpack & Crafting Visuals Beyond "Dark SaaS Admin" (`05_crafting_backpack.jpg`, `src/styles.css`, `icons.ts`)**:
  - Give the Crafting & Backpack modal warm, tactile **Expedition Leather & Aged Field-Journal Parchment accents** (subtle warm stitched-leather header trim, subtle aged-paper warmth in recipe cards, tactile amber wax-seal craft buttons, visible **Equipped Clothing / Warmth Gear slots** showing worn Deer Cloak / Alpine Poncho / Fur Wrap with clear warmth bonus badges, and warmer hand-crafted icon illumination)!
  - Keep **ZERO CSS `backdrop-filter: blur()`** (because `PostProcessPipeline` now renders real GPU 3D Bokeh Blur behind modals with zero browser compositor penalty!).
- **FIX Truthful Clothing Bonus Copy (`formatters.ts:94-99`)**:
  - Show exact truthful values matching `catalog.ts`: `鹿皮披肩 +4.8°C 保暖`、`防雨斗篷 68% 防雨`、`皮草护腕 +3.0°C 抗风寒` (NO exaggerated `+14°` lie!).
- **FIX Canteen Slot Ambiguous Text (`未制水壶 · 净水×1`)**:
  - When player owns `boiled_water` without a crafted `canteen`, clearly label `煮沸净水 ×1` and `水壶：未制作` so there is zero ambiguity!
- **ADD Save / Continue Expedition & Build Rotate Hint**:
  - Support `hasSaveData?: boolean` on `GameSnapshot` & `onContinueSave?: () => void` callback → show a sleek `"继续上次远征"` button right under `"踏入荒野 · 开始探索"` on Title Screen when a save exists!
  - Update Build Placement banner to display `[左键] 放置 · [R] 45°旋转 · [Q / 右键] 取消`!
  - Enhance **Frostspire Summit Victory Banner** (`triggerSummitVictory`) into an unforgettable, breathtaking full-width golden-bordered alpine legend moment (`霜顶烽火已点燃 · 破云天光倾泻雾岭山谷 · 按 [P] 定格电影瞬间`)!

Verify zero TS errors in `src/ui/**` with `npx tsc --noEmit`, then post `[done] @指挥官`.
