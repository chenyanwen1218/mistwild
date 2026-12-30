# Wave 2 (v3) Spec: Slender Photorealistic Conifers, 3D Snow Pillows, Lush Meadow Carpet & Frustum-Culled Grass (`src/rendering/ForestSystem.ts`, `forestShaders.ts`, `VegetationSystem.ts`, `vegetationShaders.ts`, `src/assets/**`)

Read `reviews/v2_review_A.md`, `reviews/v2_review_B.md`, and `reviews/v2_review_C.md` first. Exclusive ownership: `src/rendering/ForestSystem.ts`, `src/rendering/forestShaders.ts`, `src/rendering/VegetationSystem.ts`, `src/rendering/vegetationShaders.ts`, `src/assets/**`. Do NOT edit other files.

## Surgical Fixes Required (Every Line Verified by 3 Independent R2 Reviewers)

### 1. `src/rendering/ForestSystem.ts` & `src/rendering/forestShaders.ts` — KILL "12m Banana-Leaf Trees", 3D Snow Pillows, Summit Clearing & Zero-GC
- **KILL 12m "Banana-Leaf / Origami-Fan" Conifers (`ForestSystem.ts:1266, 1590`)**:
  - **CRITICAL FIX**: In `ForestSystem.ts:1590`, `crownScale = t.height * 1.04` made 15m tall trees have absurd **10–12m wide banana-leaf canopies**!
  - Fix alpine conifer proportions to real slender Swiss Alps spruce / fir / Scots pine silhouettes:
    * Spruce / Mountain Fir: `crownScale = t.height * 0.34..0.40` (a 14m spruce is ~4.8–5.4m wide at its lower skirt, tapering gracefully to a slender spire!).
    * Scots Pine: slender tall bare lower trunk + sculptural irregular upper crown (`crownScale = t.height * 0.36..0.44`).
  - Shrink individual needle sprig card width by 2.8×, multiply fine feathery drooping needle fronds with irregular airy silhouettes (so sky filters through delicate evergreen tips, NOT giant flat green triangles!), and cut foliage triangle overdraw by ~45%!
- **KILL Bright Lime-Green & White-Paper Overexposure (`forestShaders.ts:502`)**:
  - Remove fluorescent lime SSS `vec3(0.96, 1.16, 0.56)`! Calibrate authentic deep **Alpine Spruce Forest Green** (deep dark pine shadow interior `[0.07, 0.14, 0.07]` → rich natural alpine evergreen `[0.18, 0.31, 0.15]` → warm muted olive-gold sunlit needle tips `[0.30, 0.42, 0.19]`). Strengthen canopy interior baked AO so every bough has rich 3D depth!
  - Add subtle **Fresnel Moonlit Rim** at night (`uNightFactor > 0.3`) so night pines in `08_night_campfire_lake.jpg` show subtle silver-blue moonlit edges instead of dead black paper cutouts!
- **UPGRADE 3D Snow-Laden Conifers (`07_frostspire_summit.jpg`)**:
  - Make snow on upper branches look like **thick, organic, fluffy alpine snow pillows** with cool ice-blue undersides and crisp fine crystalline snow normal texture — NEVER sprayed white paint on sharp flat green triangles!
- **LIBERATE FROSTSPIRE SUMMIT PANORAMA (`ForestSystem.ts:504-516, 572`)**:
  - **CRITICAL FIX for `07_frostspire_summit.jpg`**: Remove ALL scenic trees within **30 meters** of Frostspire Summit `(-64, -78)` AND clear a wide **East-Southeast panoramic sightline cone** (from `(-64, -78)` toward Mirrorwater Tarn `(26, -18)`!), AND cap high-altitude forest `allowHigh` strictly to `y <= 22.5m` (so NO tree can ever stand taller than the summit camera lens or block the valley view!). Also frame the Title Screen vista (`01_title.jpg`) cleanly without giant leaves encroaching from the right!
- **PERFORMANCE & ZERO-GC (`ForestSystem.ts:2046-2116`)**:
  - Pre-allocate `_dummy`, `_shudderSet`, `_mat4` once on the class — ZERO `new Object3D()`, `new Set()`, `new Matrix4()` per frame!
  - Disable `castShadow = false` on outer-rim & distant trees beyond 55m, and tune `foliageMesh` alpha overdraw cleanly!

### 2. `src/rendering/VegetationSystem.ts` & `src/rendering/vegetationShaders.ts` — KILL "Mint-Felt Sticker Grass", Ugly Flat-Triangle Herbs, Bald Shoreline & Waste Triangles
- **KILL "Mint-Clay Meadow with Sparse Sticker Tufts" (`01_title.jpg`, `02_gameplay_spawn.jpg`)**:
  - Deepen & diversify grass blade palette in `vegetationShaders.ts`: remove pale mint tint (`alpineEmerald`), shift toward rich, natural, earthy **Alpine Meadow Olive-Forest Green** (`[0.16, 0.27, 0.11]` → `[0.27, 0.39, 0.15]` → sunlit dry golden-straw tips `[0.42, 0.44, 0.22]`) with dark soil-blended roots so every tuft melts seamlessly into the meadow!
  - Increase close-range meadow grass density in the hero 14m radius with **multi-height, multi-angle fine curved blades** (0.16m–0.38m) so foreground coverage is lush & seamless (NO bare green clay gaps!) while keeping total triangle budget lean!
- **KILL "Flat Bright-Green Triangle Herb" & Spiky Plastic Berry Bush (`VegetationSystem.ts:1397-1553`)**:
  - Replace the ugly flat 4-vertex bright-green diamond herb (`lines 1539-1553`) with a graceful, multi-stemmed botanical **Alpine Sage / Wild Yarrow** using crisp serrated veined leaf alpha-cutout clusters!
  - Soften berry bush silhouette with delicate organic feathery alpine blueberry sprigs and tiny matte dark-crimson/indigo berries (no sharp spiky sphere!).
  - Upgrade lakeshore reeds/cattails into lush, gently curved multi-blade clusters with natural dark wet roots, golden-green stalks, and soft brown velvety cattail heads!
- **KILL "Smooth Beige Dam Shoreline" around Mirrorwater Tarn (`03_lake_shore.jpg`)**:
  - Relax shoreline grass cutoff from `y < 0.14 || waterDepth > 0.015` → allow lush shoreline sedge grass, lakeside reeds, and wet marsh tufts right down to `y >= 0.02` along irregular shoreline clusters so the far bank of Mirrorwater Tarn looks wild, verdant, and organic!
- **Clear Reeds Directly Inside Lit Campfires (`04_campfire_rain_dusk.jpg`)**:
  - Accept optional `activeFires?: Vec3[]` in `VegetationSystem.update(dt, elapsed, atmo, playerPos, activeFires?)` — fade/hide any cattail/reed or grass blade instances within `2.3m` of an active campfire so reeds NEVER poke through roaring flames!
- **Hide Initial Spawn Pickup Right Under Crosshair (`02_gameplay_spawn.jpg`)**:
  - Move the initial guaranteed `stone` / `branch` pickup away from directly in front of the spawn crosshair (`(-14, 38)`) by `4.5m` to the side so the opening spawn frame has NO jarring `[E] 拾取溪石` card right on frame 1!
- **PERFORMANCE SURGERY (Cut 100K+ waste triangles & boost FPS!)**:
  - **CRITICAL FIX**: Set `im.count = pool.usedSlots` on EVERY `InstancedMesh` resource pool (eliminates **21,140 zero-scaled degenerate triangles**!).
  - Reduce `fern` instance count slightly (`34 → 18` placed thoughtfully in hero forest shade, cutting ~40K tris!), disable `castShadow` on ground herbs/ferns/reeds, and split player-centered grass (`1,600` high-craft tufts instead of 2,800 unculled `DoubleSide` tufts!) into 4 frustum-cullable quadrants around the camera so behind-camera grass is NEVER drawn!

Verify zero TS errors in your owned files with `npx tsc --noEmit`, then post `[done] @指挥官`.
