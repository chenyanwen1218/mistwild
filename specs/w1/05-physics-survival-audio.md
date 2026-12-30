# Wave 1 (v2) Upgrade Spec: Physics, Balanced Survival Loop, Organic Spatial Audio & Adaptive Score (`src/physics/**`, `src/survival/**`, `src/audio/**`)

You are executing a **ruthless AAA quality + bug-fix overhaul** based on independent 3-person review reports (`reviews/v1_review_A.md`, `reviews/v1_review_B.md`, `reviews/v1_review_C.md`).
Read those reviews first. Exclusive file ownership: `src/physics/**`, `src/survival/**`, `src/audio/**`. Do NOT edit other files.

## Critical Fixes & Upgrades Required

### 1. `src/survival/SurvivalSystem.ts` & `src/survival/catalog.ts`
- **FIX catastrophic temperature bugs (`line 112, 1223-1231`)**:
  - Fix `ALTITUDE_LAPSE_C_PER_M` from `0.36` → **`0.08`** °C/m (realistic playable alpine cooling on 34m summit: ~2.7°C cooler than valley floor!).
  - Fix diurnal cosine curve: `dayCycle = Math.cos(((atmo.timeOfDay - 14.5) / 24) * Math.PI * 2)` (peak warmth at 14:30, coolest at 02:30!), `baseTempC = 13.5 + dayCycle * 6.2` → Morning 07:30 ≈ `10.5°C`, Noon 13:00 ≈ `19.5°C`, Golden Hour 17:18 ≈ `15.5°C`, Dusk 18:42 rain ≈ `6.5°C` (clamped `≥ 3.5°C` for rain so it NEVER rains at `-4°C`!), Starry Night 21:48 ≈ `6.0°C`, Frostspire Summit 16:48 ≈ `7.5°C` (NOT `-17°C`!).
  - Export `computeInstantTemperature(atmo: AtmosphereState, playerY: number): { ambientC: number; perceivedC: number }` so Title Screen & Field Map show the EXACT same accurate live temperature!
- **FIX water bottle infinite-drink exploit (`line 573-580`)**:
  - Track `canteenCharges: number` (0..3) on `inventory` (or `vitals` / `survival`, expose `canteenCharges: number` on `SurvivalSystem` & `GameSnapshot`!). Drinking from canteen consumes 1 charge; when 0, prompt tells player to refill at Mirrorwater Tarn / mountain creek (`[E]` refill water / `[E]` drink directly from lake); boiling lake water at a lit campfire refills safe boiled water & canteen!
- **Surveyor Camp Ruin Shelter Fix (`line 1234`)**:
  - Standing under the Abandoned Surveyor Camp tarp ruin `(34, 3.5, -38)` within radius `3.6m` MUST grant `isSheltered = true` (blocks rain & wind chill)!
- **Lean Wilderness Start & Real Survival Progression**:
  - Leaner, more rewarding starting pack: `stick: 2, stone: 1, flint: 1, berry: 2, boiled_water: 1` (NO free starting bow or canteen — player crafts their own stone axe, torch, bow, and earns survival mastery! Wait: let's keep `bow: 0, arrow: 0, axe: 0, torch: 0, canteen: 0` so crafting feels genuinely rewarding, AND make early gathering slightly more generous near the trailhead!).
  - Add **3 warm alpine clothing recipes** in `catalog.ts` (`deer_cloak` 鹿皮披肩, `alpine_poncho` 防雨斗篷, `fur_wrap` 皮草护腕 — crafted from deer hide/wood/fibers/herbs!) that directly grant warmth retention & rain protection bonuses! Add `deer_hide` dropped when harvesting deer!
  - Add **Dynamic Weather Fronts**: smoothly transition weather over time during gameplay (Clear → Misty Dawn → Breeze Clouds → Rain Shower → Clearing!) unless the player manually locked weather in settings!
  - Add **Real `[F]` toggle campfire ignite/extinguish** (separate from `[E]` interact/stoke!) AND allow burning in rain if sheltered (unsheltered campfire weakens in storm unless stoked!).
  - **Frostspire Summit Beacon Firestorm**: lighting a campfire near Frostspire Summit triggers an epic celebration, signals the valley, calms storms / opens golden sky break!
  - **No face-blocking instant discovery popup at spawn**: set initial `overlook_cairn` discovery to require player moving 5m OR pressing `[E]` near cairn (or keep discovery clean & synced directly onto the passed `landmarks` array!). **CRITICAL**: In `init(terrain, landmarks)`, DO NOT clone `landmarks` into a detached array if `GameEngine` needs live sync — mutate the passed `landmarks` objects directly OR keep `this.landmarks` synced so `discoveredCount` is ALWAYS 100% accurate `1/5..5/5`!
  - Allow shooting soaring birds with arrows (remove `if (w.species === 'bird') continue;` restriction so skilled archers can hunt birds too!).

### 2. `src/physics/PhysicsController.ts`
- **Real Vertical Collision & Step-Up**:
  - Add `stepHeight = 0.45m` and vertical surface support heights on colliders so the player can **walk & jump onto felled logs, boulders, and stumps** instead of clipping through them!
  - Add `addFelledTreeCollider(x, y, z, radius, height)` and `addLogCollider(...)` so felled trunks & stumps have real solid collision!
  - Track fallen arrows embedded in trees/ground as retrievable (`retrievableArrows`), allowing `[E]` to pull & recover arrows!
  - Trigger `onFallDamage(damage: number)` callback when taking hard fall damage (`landedImpact` > threshold) so `GameEngine` triggers `'hurt'` sound + red screen flash!
  - Add subtle creek current push when wading in the mountain creek!

### 3. `src/audio/AudioEngine.ts`
- **Fix Lake Shore Spatial Positioning (`line 234-240`)**: Instead of pinning lake wave sound 40m away at `LAKE_CENTER`, smoothly position 4 shore-wave `PannerNode`s around Mirrorwater Tarn's actual shoreline perimeter nearest the player so waves lap intimately right beside your feet!
- **Spatial Directional Delayed Thunder**: Add `playSpatialThunder(dirX: number, dirZ: number, distance: number): void` (and trigger automatically on storm lightning!) so thunder rumbles from the EXACT lightning azimuth after realistic `distance / 340s` delay with alpine mountain slap-back echo!
- **Dynamic Acoustic Reverb Switching**: Smoothly transition between cozy short wooden shelter reverb when `isSheltered` and wide alpine canyon echo outdoors!
- **Activate ALL Dead-Code Sounds & Fix Node Leaks**: Ensure `deer_step`, `bird_startle`, `hurt`, `arrow_hit` (wood/flesh/water), wet-rain footsteps, and progressive tree wood-creak all sound rich and realistic; explicitly disconnect `PannerNode` & `rGain` in `onended` callbacks to eliminate audio node leaks!
- **AAA Adaptive Ambient Wilderness Score**: Add a gentle, breathing, non-intrusive procedural ambient score (warm plucked acoustic guitar/harp harmonics + soft airy alpine pad swells) that enters organically during dawn sunrise, warm night campfire glow, landmark discovery, and swells into a soaring, unforgettable alpine chord upon lighting the Frostspire Summit Beacon!

Verify zero TS errors in `src/physics/**`, `src/survival/**`, `src/audio/**` with `npx tsc --noEmit`, then post `[done] @指挥官`.
