# Wave 2 (v3) Spec: True 60 FPS Physics, Bug-Free Survival Loop, Solid Tree/Log Physics & Spatial Audio (`src/physics/**`, `src/survival/**`, `src/audio/**`)

Read `reviews/v2_review_B.md` and `reviews/v2_review_C.md` first. Exclusive ownership: `src/physics/**`, `src/survival/**`, `src/audio/**`. Do NOT edit other files.

## Surgical Fixes Required (Every Concrete Bug Caught by R2 Reviewers B & C!)

### 1. `src/physics/PhysicsController.ts` — Real Tree/Log Solid Physics, Photo Mode Zero-Gravity & Shallow-Water Fall Damage
- **FIX Photo Mode Free-Fly vs Gravity (`line 864`)**:
  - When `photoActive === true`, DO NOT apply gravity (`grav = 17.6`) or cliff sliding — allow smooth, responsive free-camera flight (`WASD` horizontal, `Space` ascend, `C` descend, zero fighting gravity)!
- **FIX Shallow-Water Fall Damage Immunity (`line 965`)**:
  - Jumping off a cliff into `0.2m` shallow water MUST still cause fall damage! Only cushion fall damage when `nextWaterDepth > 0.85m` (genuinely deep lake plunge!).
- **FIX Summiting Frostspire Summit Cliff Slide (`(-64, -78)`)**:
  - Ensure the flat summit plateau around `(-64, -78)` (radius ~4.5m) has `onSummitPlateau = true` so the player can stand proudly on Frostspire Summit admiring the view without sliding off an invisible cliff edge!
- **FIX Arrow Collision with Rocks/Logs & Clean Retrieval (`lines 1480-1537`)**:
  - Arrows colliding with boulders/logs/landmarks also stick cleanly; when `retrieveArrow(id)` is called, IMMEDIATELY set `arrow.active = false` so the retrieved arrow mesh vanishes cleanly from the tree/ground instead of floating vertically for 90s!
- **FIX Real Felled Tree & Log Colliders**:
  - Ensure `addFelledTreeCollider(x, y, z, radius, height)` works cleanly for stumps AND `addLogCollider(...)` creates solid walkable capsule colliders along fallen trunks!
  - Add `setTeleportedSafe(x, z)` / ensure `setSpawn` resets `verticalVel = 0`, `landingImpact = 0`, `grounded = true`, `inShelter = false` cleanly!

### 2. `src/survival/SurvivalSystem.ts` & `src/survival/catalog.ts` — Fix Broken Survival Loops & Zero Ghost Wood
- **FIX Unboiled Canteen Water Exploit (`lines 1007-1097`)**:
  - Track `canteenRawCharges: number` (0..3) vs safe boiled water! Refilling canteen at Mirrorwater Tarn puts **raw lake water** into the canteen (`canteenRawCharges += 3`). Drinking raw lake water gives `+24` hydration but causes `"饮下生湖水 · 寒意侵体，久饮易腹泻生病（营火旁煮沸更安全）"` with `health: -6, stamina: -15, warmth: -6` unless boiled at a lit campfire! Boiling at campfire turns it into crisp `boiled_water` (`+48 thirst, +6 health, +6 warmth`)! (Clear mountain creek water is slightly safer: mild `-2` warmth, no sickness!)
- **FIX Structure Placement Tree Collision (`line 2398`)**:
  - Accept optional `trees?: TreeInstance[]` in `getStructurePreviewPos(playerPos, lookDir, terrain, trees?)` AND check standing tree trunks so players can NEVER clip a shelter or campfire inside a standing pine tree!
- **FIX Arrow Retrieval Bug (`line 2522`)**:
  - When retrieving a stuck arrow, call `retrievableArrow.onRetrieve?.()` AND return `retrievedArrowId: arrow.id` in `ActionResult` so the arrow mesh vanishes immediately AND plays the pull-arrow animation!
- **FIX Tree Felling & Hunting Depth**:
  - Pass `deer.health = 2.0` (clean archery hunting!) and allow harvesting floating dead fish (`species === 'fish' && state === 'dead'`) when wading near them!
  - Add **Dismantle Structure** interaction (`[E]` on your own built shelter/cairn when holding axe -> refunds half materials!) and **Rest / Wait at Shelter** (`[E]` inside shelter -> restores +25 health/+15 warmth & optionally advances dusk/dawn!).
  - Add **`'snow'` Weather Support**: when `ambientTempC < 1.8°C` (e.g. Frostspire Summit or cold night), cold precipitation is `'snow'` / snow flurries!
  - Fix `clothing` bonus display consistency (`deer_cloak: +4.8°C`, `alpine_poncho: 68% rain resist`, `fur_wrap: +3.0°C`) and prevent re-crafting already-worn clothing!
  - Support **direct interaction `[E] 点燃霜顶烽火台`** when within 4.5m of the ancient Frostspire Summit Beacon brazier (`(-64, -78)`), triggering `summitVictory: true`, clearing storms, and healing/warming player!
  - Ensure **NO instant `[E] 拾取溪石` target on frame 1 at spawn `(-14, 38)`** (increase spawn interaction grace to `elapsed >= 2.5s`!).
  - Provide clean `serializeSave()` / `applySave(data)` + `reset(...)` support for `localStorage` expedition saving!

### 3. `src/audio/AudioEngine.ts` — Fix Lightning Sync, Creek Audio, Discovery Chord & Summit Bell Echo
- **Sync Lightning Flash → Delayed Spatial Thunder**:
  - In `update(dt, state)` and add `notifyLightningFlash(dirX: number, dirZ: number, distance: number): void` so whenever `GameEngine` forwards a lightning flash from `SkyWeatherSystem`, thunder cracks from that EXACT sky azimuth after physical `distance / 340s` delay with alpine canyon echo!
- **Fix `playDiscoveryChord(pos?: Vec3)` & `playSummitBeaconChord()`**:
  - Ensure `playDiscoveryChord()` plays a warm, chiming alpine harmonic triad (no dead code!).
  - Upgrade `playSummitBeaconChord()` into a truly breathtaking **12-second Frostspire Summit Beacon symphony** — deep resonant alpine brass/bronze bell harmonics + soaring warm D-major acoustic harp/guitar swell + shimmering mountain canyon echo!
- **Fix Creek Audio**: Ensure `creekDistance` drives rich stereo rushing water even when walking alongside the middle of the mountain creek!

Verify zero TS errors in `src/physics/**`, `src/survival/**`, `src/audio/**` with `npx tsc --noEmit`, then post `[done] @指挥官`.
