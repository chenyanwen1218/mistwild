# Wave 3 (v4) Surgical Polish Spec: Lush Meadow Carpet, Grounded Shadows, Fix Close Spruces & Summer Rain Frost (`src/rendering/ForestSystem.ts`, `forestShaders.ts`, `VegetationSystem.ts`, `vegetationShaders.ts`, `src/assets/**`)

Read `reviews/v3_review_A.md`, `reviews/v3_review_B.md`, and `reviews/v3_review_C.md` first. Exclusive ownership: `src/rendering/ForestSystem.ts`, `src/rendering/forestShaders.ts`, `src/rendering/VegetationSystem.ts`, `src/rendering/vegetationShaders.ts`, `src/assets/**`. Do NOT edit other files.

## Surgical Fixes Required

### 1. KILL "Bald Gray-Green Clay Meadow" & "Shadowless Floating Ground" (`01_title.jpg`, `02_gameplay_spawn.jpg`, `09_axe_chopping_tree.jpg`, `10_bow_drawn_hunt.jpg`)
- **Lush Dense Alpine Meadow Grass Carpet (`VegetationSystem.ts`, `vegetationShaders.ts`)**:
  - Currently `01`/`02`/`09`/`10` show large bare patches of smooth pale gray-green dirt with isolated dark-green tuft islands!
  - Upgrade the hero 18m meadow carpet around Spawn Overlook & Mirrorwater Tarn shore: broaden each grass tuft slightly (softer curved multi-blade lush alpine meadow patches with varied olive-emerald & sunlit golden-green tips, NOT isolated dark spiky brushes!) and boost foreground grass spread across the bare clay slope on the left of `02_gameplay_spawn.jpg` so the ground looks genuinely lush, green, and velvety!
  - Eliminate the weird "polka-dot black tufts on smooth yellow-brown hill" on the left slope below Frostspire Summit in `02_gameplay_spawn.jpg` (smooth grass-to-hill color transition so hill slopes blend organically into lush alpine turf!).
- **ENABLE GROUNDED SHADOWS ON HERO TREES, SHORE BOULDERS & NEAR GRASS (`ForestSystem.ts`, `VegetationSystem.ts`)**:
  - Enable `castShadow = true` on near hero conifers (`spruce`/`fir`/`pine` within 45m of player, using our tight `1024×1024 ±34m` shadow map!) and on near `rock_moss` boulders / `dead_log` / `stump` — instantly creating authentic sunlit tree & rock shadows across the meadow in `01`/`02`/`03`/`09`/`10` (kills "shadowless clay" while keeping 60 FPS!).

### 2. KILL "Solid-Spike Green Fan" Close Spruces & "Summer Rain Frost" (`02`/`09`/`04`)
- **Refine Close Conifer Canopy (`ForestSystem.ts`)**:
  - In `02_gameplay_spawn.jpg` and `09_axe_chopping_tree.jpg`, the left-edge foreground spruce shows oversized flat solid-green pointed fan blades right next to the camera!
  - Shrink individual foreground sprig width slightly, increase layered needle micro-gaps (using `alphaTest: 0.25` + `fwidth`-like soft edge), add a secondary delicate drooping fringe of fine needle sprays so even 1.5m from the lens, hero spruces look feathery and organic — NOT giant solid green paddles!
  - Also shift the closest left-edge framing spruce slightly outward (`2.5m` left) from `(-14, 38)` so it frames the left edge gracefully without jutting giant flat leaves across the left 15% of `02_gameplay_spawn.jpg`!
- **FIX Summer Rain Winter Frost Bug (`04_campfire_rain_dusk.jpg`, `ForestSystem.ts:2020-2040`)**:
  - **CRITICAL FIX caught by R3 Reviewers A & C**: In `04_campfire_rain_dusk.jpg` (`18:52 · 山雨 · 6°C`), `nightFactor` reached `1.0` at `sunElevation < 0.12` and triggered silver-white frost on low-elevation shoreline trees during a summer rainstorm!
  - Fix `forestShaders.ts`: frost & `snowPillowMesh` ONLY activate at true high alpine snowline (`vFoliageWorldPos.y > 16.5m`) — NEVER at lakeside elevation (`y < 8m`) during a 6°C summer rainstorm!
- **ZERO GC & 60 FPS**: Keep zero per-frame allocations and lean triangle counts so `axeChoppingTree` & `bowDrawnHunt` hit 55–60 FPS!

Verify zero TS errors in your owned files with `npx tsc --noEmit`, then post `[done] @指挥官`.
