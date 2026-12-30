# Wave 3 (v4) Surgical Polish Spec: Kill Hunting Instant-Vanish Bug, Fix Beacon Freeze, Clean Physics/Audio/Save & UI Bugs (`src/physics/**`, `src/survival/**`, `src/audio/**`, `src/ui/**`, `src/styles.css`)

Read `reviews/v3_review_B.md` and `reviews/v3_review_C.md` first. Exclusive ownership: `src/physics/**`, `src/survival/**`, `src/audio/**`, `src/ui/**`, `src/styles.css`. Do NOT edit other files.

## Surgical Fixes Required (Every Concrete Bug Caught in R3 Reviews A, B & C!)

### 1. `src/survival/SurvivalSystem.ts` — FIX Hunting Instant-Vanish Bug, Summit Beacon Freeze, Swimming Stamina & Typo
- **CRITICAL GAMEPLAY BUG FIX — Hunting Corpse Persistence (`lines 2623, 2633`)**:
  - When an arrow kills a deer or bird (`health <= 0`), DO NOT set `harvestWildlifeId: w.id` in the `ActionResult` (which caused `GameEngine.ts` to immediately hide the animal so players could never press `[E]` to loot it!)!
  - Instead, set `w.state = 'dead', w.harvested = false` and return `sound: 'arrow_hit'` (plus notification `"猎物倒地 · 靠近按 [E] 剥取生肉与毛皮"`)! ONLY emit `harvestWildlifeId: w.id` when the player walks up to the dead animal and presses `[E]`!
- **CRITICAL BUG FIX — Summit Beacon Warmth (`lines 294-305, 3055`)**:
  - Fix summit night temperature (`lines 294-305`): clamp Frostspire Summit night ambient temperature to a crisp alpine `-1°C..2°C` (NOT `-4°C`!), AND when `this.summitBeaconLit === true`:
    * Anywhere within **22 meters** of `(-62.2, -76.2)` receives massive radiant warmth (`perceivedTempC = Math.max(perceivedTempC, 26.0)`), `warmth = Math.min(100, warmth + 40)`, `freezing = false`, `health` heals rapidly (`+12/s`), and `currentFrontWeather = 'clear'`! Nobody standing beside the blazing 5m Summit Beacon can EVER freeze to death!
  - Export `igniteSummitBeacon(): void` so `GameEngine.triggerSummitBeaconClimax()` can sync `survival.summitBeaconLit = true` directly!
- **FIX Swimming Stamina Copy-Paste Bug (`line 3325`)**: Replace `input.bowDrawHeld ? 2.5 : 3.2` with `canFastSwim ? 4.2 : 2.4`.
- **FIX Building Placement Typo (`line 1394`)**: Fix `s.type === 'shelter' || type === 'shelter'` → `s.type === 'shelter' && type === 'shelter'`.
- **FIX Frostspire Summit Beacon Coordinate**: Accept `(-62.2, -76.2)` as the beacon brazier center (within 4.5m of summit overlook) so `[E] 点燃霜顶烽火台` triggers effortlessly!

### 2. `src/physics/PhysicsController.ts` — Fix Photo Mode Double-Conflict, Reset Cleanup & Wildlife Colliders
- **Clean `photoActive` Free Flight (`lines 773-845`)**:
  - When `photoActive === true`, skip ALL gravity, cliff-slide, terrain-snapping, and buoyancy so `GameEngine` has 100% clean, conflict-free free-camera movement & underwater diving!
- **Add `clearFelledColliders(): void` & `clearArrows(): void`** so `resetExpedition()` leaves ZERO invisible stump/log walls!
- **Verify `setWildlifeColliders(colliders)`** works cleanly so players cannot walk through grazing deer!
- **Align Frostspire Summit Plateau (`(-62, -74)` & `(-63, -73)`)**: Ensure the entire summit viewing ledge around `(-63..-61, -76..-73)` has `onSummitPlateau = true` (no accidental cliff sliding when admiring the view!).

### 3. `src/audio/AudioEngine.ts` — Summit Beacon Fire Sound, Arrow Deduplication & Session Reset
- **Add `resetSessionState(): void`** so `resetExpedition()` cleanly resets thunder timers, summit chord played flag, and adaptive score state!
- **Support `terrain` in `init(terrain?)`** and pass/accept lit Frostspire Summit Beacon in `campfires` so standing beside the blazing 5m Summit Beacon fills your ears with rich roaring fire crackle!
- **Prevent double arrow-hit sound**: Guard `playArrowHit` against duplicate triggers within 35ms so a single arrow hit plays once crisply!

### 4. `src/ui/UIManager.ts` & `src/styles.css` — FIX Settings Button, Save Key Summary, Warm Bokeh Scrim & Landmark Copy
- **FIX HUD `[设置 Esc]` Button (`UIManager.ts:1473`)**:
  - Add `onPauseGame?: () => void` to `IUICallbacks` usage so clicking the HUD `[设置 Esc]` button ALWAYS opens the Pause & Settings modal cleanly!
- **FIX `detectLocalSaveSummary()` Key Mismatch (`UIManager.ts:190`)**:
  - Put `'mistwild_expedition_save_v3'` FIRST in the localStorage save key list and format a clean Chinese summary (`第${dayCount}天 · 已勘察${discovered}/5处印记`) for the Title Screen `"继续上次远征"` button!
- **FIX Map/Landmark Polish**:
  - Remove duplicate quote in `src/types/game.ts` if still present (`方向。””` → `方向。”`).
  - Slightly lighten `.mw-modal-overlay` scrim (`0.26–0.46` instead of `0.44–0.68`) so our GPU 3D Bokeh blur glows warmly and visibly behind `05_crafting_backpack.jpg` and `06_topographic_map.jpg`!
  - Fix `10_bow_drawn_hunt.jpg` interaction banner & ensure Photo Mode bar shows clean crisp controls!

Verify zero TS errors in your owned files with `npx tsc --noEmit`, then post `[done] @指挥官`.
