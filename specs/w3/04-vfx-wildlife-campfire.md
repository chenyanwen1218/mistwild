# Wave 3 (v4) Surgical Polish Spec: Kill Rain Hula-Hoops, Thick Steam Pillars, Overexposed Summit Wall & Fix Hunting Corpse Persistence (`src/vfx/**`)

Read `reviews/v3_review_A.md`, `reviews/v3_review_B.md`, and `reviews/v3_review_C.md` first. Exclusive ownership: `src/vfx/**`. Do NOT edit other files.

## Surgical Fixes Required

### 1. KILL `04_campfire_rain_dusk.jpg` Floating White Hula-Hoops & Thick Marshmallow Steam Pillars (`weatherParticles.ts`, `campfireVfx.ts`)
- **DELETE White Ground Rain Rings (`weatherParticles.ts:352-411, 1232`)**:
  - **CRITICAL VISUAL FIX flagged by ALL 3 R3 reviewers!** Those 2 giant bright white `RingGeometry(0.66, 0.96)` circles floating on the dark wet ground beside the campfire in `04_campfire_rain_dusk.jpg` look like glowing white hula hoops!
  - Completely disable/remove ground-level white raindrop rings on land (`04_campfire_rain_dusk.jpg` & `08_night_campfire_lake.jpg`), OR render rain ripples ONLY as ultra-subtle dark-refracted micro-ripples (`radius < 0.22`, alpha < 0.14, no bright white ring border!) strictly on the lake surface!
- **Refine Campfire Smoke & Rain-Hiss Steam (`campfireVfx.ts:1199-1259`)**:
  - **CRITICAL VISUAL FIX**: In `04_campfire_rain_dusk.jpg`, two thick, opaque vertical white steam pillars rise straight out of the center of the fire blocking the crosshair!
  - Make campfire smoke and rain-hiss steam **delicate, wispy, translucent (max opacity 0.22–0.32), warmly amber-lit at the flame base and softly drifting sideways with the wind** so the roaring blackbody campfire & misty lake behind it remain crystal clear!
- **Refine Frostspire Summit Beacon Flame & Glow (`campfireVfx.ts:885-973, 1264, 1377`)**:
  - **CRITICAL VISUAL FIX (`12_summit_beacon_night.jpg`)**: Reduce Summit Beacon `PointLight` intensity from `105.0` → **`38.0`** and tone down `SummitBeaconAura` opacity from opaque white haze → warm translucent amber-gold glow so the roaring 5m alpine flame tongues, swirling golden embers, and fluttering red-and-gold banner look vivid and dramatic instead of washing the left side of the screen to flat white!

### 2. FIX Hunting Corpse Persistence & Wildlife Colliders (`VfxAndWildlifeSystem.ts`, `wildlifeModels.ts`)
- **CRITICAL GAMEPLAY BUG FIX caught by R3 Reviewer B**:
  - When a deer or bird is shot and killed (`health <= 0`), DO NOT immediately set `harvested = true` or hide its model (`root.visible = false`)!
  - Instead: set `state = 'dead', harvested = false`, play a clean grounded collapse/rest pose on the grass (for deer: gentle lowered side-rest pose; for birds: settle on grass!), and **KEEP THE CORPSE VISIBLY PRESENT** on the ground until the player walks up and calls `harvestWildlife(id)` (which sets `harvested = true` and hides it, OR removes floating dead fish from lake)! Add optional corpse despawn timer (120s) if unharvested.
- **Fix `harvestWildlife(id)` vs `killWildlife(id)` distinction**: Keep `harvestWildlife(id)` hiding the corpse when player loots it, and add `killWildlife(id)` / update arrow-hit handling so killed deer/birds stay visibly on the ground (`state = 'dead'`) waiting for `[E]` harvest!
- **Add Wildlife Ground Contact Shadow & Subtle Underwater Fish Visibility (`11_underwater_drowned_pines.jpg`)**:
  - Add subtle soft radial contact shadow disc beneath each deer (anchored to terrain height) so deer in `02_gameplay_spawn.jpg` & `10_bow_drawn_hunt.jpg` look firmly planted on the grass!
  - Enhance underwater trout visibility slightly so darting alpine trout are genuinely visible in `11_underwater_drowned_pines.jpg`!
  - Export `getWildlifeColliders()` (active deer positions & radii) so `PhysicsController.setWildlifeColliders()` prevents players from walking through deer!

Verify zero TS errors in `src/vfx/**` with `npx tsc --noEmit`, then post `[done] @指挥官`.
