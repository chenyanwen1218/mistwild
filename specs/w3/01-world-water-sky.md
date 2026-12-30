# Wave 3 (v4) Surgical Polish Spec: 10/10 Scenarios Locked 60 FPS, Kill Summit Origami Rocks & Venetian Moon Stripes, Fix Underwater & Shoreline (`src/world/**`)

Read `reviews/v3_review_A.md`, `reviews/v3_review_B.md`, and `reviews/v3_review_C.md` first. Exclusive ownership: `src/world/**`. Do NOT edit other files.

## Surgical Fixes Required (Every Single One Verified in R3 Reviews A, B & C!)

### 1. LOCK 60 FPS ACROSS 10/10 SCENARIOS (`WaterSystem.ts`, `LandmarkProps.ts`, `terrainShader.ts`, `SkyWeatherSystem.ts`)
- **Stagger Water Refraction & Reflection (`WaterSystem.ts:505, 529`)**:
  - Currently BOTH refraction and reflection trigger on `this.frameCounter % 3 === 0`, causing a lockstep 950K-tri / 338-DC spike every 3rd frame (causing `nightWithCampfireLake 53 FPS` & `lakeShoreGoldenHour 60 FPS` tight margin)!
  - Fix: Stagger them on separate frames — **planar reflection on `this.frameCounter % 4 === 0`**, **refraction on `this.frameCounter % 4 === 2`**! Smooths frame time by >2ms immediately!
- **Landmark Distance LOD (`LandmarkProps.ts`)**:
  - Currently all 5 landmarks (70 DC / 149K tris) render even when 120m away as 2px dots!
  - In `LandmarkProps.update(dt, elapsed, atmo, playerPos?)`, apply clean distance visibility gating on each of the 5 landmark child groups (`Landmark_SurveyorCamp`: 60m, `Landmark_StandingStones`: 60m, `Landmark_FrostspireSummit`: 70m, `Landmark_MirrorwaterShore`: 95m) — instantly saves **~45 DC & ~70K tris** per frame!
- **Optimize `terrainShader.ts` Fragment ALU**:
  - Replace redundant multi-octave procedural FBM evaluations in the fragment shader with 1 fast lookup of `assets.detailNoise` + lean 2-tap detail sampling (cuts 26 taps / 45 noise calls down to ~14 taps / 8 noise calls) — unlocks **60 FPS on `frostspireSummitDay` and `axeChoppingTree`**!
- **Tighter Crisp Shadows (`SkyWeatherSystem.ts:989`)**:
  - Use `1024×1024` PCFSoftShadowMap tightly fitted around player (`±34m`) with crisp `normalBias = 0.018` — saves GPU bandwidth while keeping sharp grounded tree & rock shadows!
  - **Fix Morning Sun Direction (`01`/`02`)**: At `06:45–07:45`, position the sun in the **East-Northeast (`+0.88X, +0.36Y, -0.22Z`)** so warm golden side-frontal cross-light illuminates the jagged Dolomite peaks, sunlit meadow, and grazing deer with crisp grounded shadows (NEVER shining from behind camera or nuclear whiteout!).
  - **Fix Night Moon Position (`08_night_campfire_lake.jpg`)**: Raise the visible cratered gibbous moon slightly higher into the sky (`moonDir ≈ normalize(+0.24, 0.36, -0.90)`) so the full glowing silver moon sits cleanly **ABOVE the top compass HUD bar** right over the snowy Matterhorn gap!
  - **Fix Summer Rain Frost (`04_campfire_rain_dusk.jpg`)**: In `terrainShader.ts` / `LandmarkProps.ts`, ensure low-elevation summer rain (`y < 14m && ambientTempC > 3.5°C`) NEVER paints white frost onto trees or shoreline rocks!

### 2. KILL ALL 4 VISUAL GLITCHES CAUGHT IN R3 SCREENSHOTS
- **KILL `07_frostspire_summit.jpg` & `12_summit_beacon_night.jpg` Low-Poly Black/White Origami Rocks + Fix Summit Beacon Framing (`LandmarkProps.ts:1285-1503`)**:
  - **CRITICAL VISUAL FIX**: Delete those ugly razor-sharp black/white `DodecahedronGeometry(radius, 1)` crags on Frostspire Summit (`lines 1469-1503`)! Replace them with smooth, organically shaded photoscanned `rock_moss` GLTF boulders & gentle warm mid-gray granite outcrops (ZERO pure black triangles, ZERO pure white paper wedges!).
  - **CRITICAL COMPOSITION FIX (`07_frostspire_summit.jpg`)**: Move the ancient stone Frostspire Summit Beacon brazier & fluttering red-gold banner to **`(-63.2, -76.8)` / `(-62.8, -76.5)`** (or angle cleanly on the left-foreground lip of the summit plateau!) so when looking Southeast `129°` across Mirrorwater Tarn from `(-62, -74)`, the **ancient stone beacon cairn & fluttering banner sit proudly in the lower-left foreground** framing the unobstructed valley & distant Dolomite peaks!
- **KILL `08_night_campfire_lake.jpg` Venetian-Blind Moon Stripes (`WaterSystem.ts:1496, 1527`)**:
  - Replace regular `sin(z * 16.0)` parallel horizontal stripes on the lunar reflection lane with organic, multi-frequency noise-broken liquid silver moonlight glints (like real wind-rippled alpine moonbeams!).
- **KILL Far-Shore White Foam Strip (`WaterSystem.ts:1545`) & Shallow Ring Caustics (`03_lake_shore.jpg`)**:
  - Remove the bright speckled white noise foam band along the far lake bank (`line 1545`) — keep shoreline clean, natural wet dark stone & subtle transparent meniscus!
  - Soften underwater caustics from above so `03_lake_shore.jpg` has ZERO yellow ring patterns on the lakebed!
  - Allow subtle sky-reflection Fresnel shimmer on Mirrorwater Tarn even when viewed from `y = 22..34m` (Frostspire Summit `07_frostspire_summit.jpg`) so the lake below reflects golden alpine sky & peaks instead of flat teal plastic!
- **KILL `11_underwater_drowned_pines.jpg` Polka-Dot Ceiling Blanket (`WaterSystem.ts:1389-1419`)**:
  - **CRITICAL VISUAL FIX**: Delete the harsh bright speckled `tirPattern` white dots across the underwater ceiling! Replace with crystal-clear, serene turquoise-emerald **Snell's Window** looking up at shimmering sunlit alpine ripples + soft caustic light rays!

Verify zero TS errors in `src/world/**` with `npx tsc --noEmit`, then post `[done] @指挥官`.
