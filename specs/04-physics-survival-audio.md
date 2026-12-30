# Spec: Physics, Survival Simulation & 3D Spatial Web Audio (`src/physics/**`, `src/survival/**`, `src/audio/**`)

Read `src/types/game.ts` and `ARCHITECTURE.md` first. You may import `ITerrainSystem` from `../world/TerrainSystem`. Do NOT edit files outside `src/physics/**`, `src/survival/**`, `src/audio/**`.

## Deliverables

### 1. `src/physics/PhysicsController.ts`
- Export `MovementInput` (`{ forward: number; right: number; jump: boolean; sprint: boolean; crouch: boolean }`) and `export class PhysicsController`.
- Properties/methods:
  - `state: PlayerTransform`
  - `arrows: Array<{ id: string; pos: Vec3; vel: Vec3; life: number; active: boolean }>`
  - `dynamicProps: Array<{ pos: Vec3; vel: Vec3; rotX: number; rotZ: number; kind: 'log' | 'branch' | 'stone'; scale: number; settled: boolean }>`
  - `init(terrain: ITerrainSystem, trees: TreeInstance[], structures: PlacedStructure[])`
  - `update(dt: number, input: MovementInput, vitals: SurvivalVitals, settings: GameSettings, photoActive: boolean): { landed: boolean; jumped: boolean; stepped: boolean; swimSplash: boolean }`
  - `shootArrow(from: Vec3, dir: Vec3, charge: number)`
  - `addDynamicBody(pos: Vec3, vel: Vec3, kind: 'log' | 'branch' | 'stone', scale?: number)`
  - `addTreeCollider(x: number, y: number, z: number, radius: number, height: number)`
  - `removeTreeCollider(x: number, z: number)`
  - `syncStructureColliders(structures: PlacedStructure[])`
  - `setSpawn(x: number, z: number, yaw: number)`
  - `updateLook(dx: number, dy: number, sensitivity: number)`
  - `applyCameraTo(camera: THREE.PerspectiveCamera, settings: GameSettings)`
- Biomechanical first-person controller: smooth acceleration/friction inertia, crouch/sprint/jump with authentic landing spring dip, wading drag & buoyant swimming/diving underwater in Mirrorwater Tarn, slope limiting (walks smoothly up Frostspire trail, slides off cliffs), circular colliders for standing trees/landmarks/shelters (passable through shelter front!), stride-tied camera bob, strafe lean, sprint FOV shift, subtle breathing micro-motion, arrow gravity ballistics, tumbling dynamic rigid-body logs/branches/stones on terrain!

### 2. `src/survival/catalog.ts` & `src/survival/SurvivalSystem.ts`
- `catalog.ts`: Export `ITEM_DEFINITIONS: Record<ItemId, ItemDefinition>` and `RECIPE_DEFINITIONS: RecipeDefinition[]` (Chinese names & descriptions for 石斧、燧石箭矢×4、松脂火把、水壶、营火、木棚庇护所、石垒路标、煮沸净水、烤兽肉、烤湖鱼、草药敷剂).
- `SurvivalSystem.ts`: Export `PlayerActionInput`, `ActionResult`, and `export class SurvivalSystem`:
  - `vitals`, `inventory`, `structures`, `landmarks`, `notifications`, `daysSurvived`, `craftedStructuresCount`, `lastActionPulse`, `rustCacheOpened`
  - `init(terrain: ITerrainSystem, landmarks: LandmarkInfo[])`
  - `update(dt, elapsed, atmo, player, input, trees, resources, wildlife, rustCachePos, lookDir): ActionResult[]`
  - `updateInteractionTarget(playerPos, lookDir, trees, resources, wildlife, rustCachePos, terrain): InteractionTarget | null`
  - `tryCraft(recipeId, playerPos, nearestFireDist, nearestFireLit)`
  - `canCraft(recipeId, nearestFireDist, nearestFireLit)`
  - `equipTool(slot)`, `consumeItem(itemId)`, `drinkFromWater()`, `stokeCampfire(id)`, `toggleCampfire(id)`
  - `placeActiveStructure(pos, rotY)`, `getStructurePreviewPos(playerPos, lookDir, terrain)`
  - `applyArrowHits(arrows, wildlife): ActionResult[]`
  - `notify(text, kind?, subtext?)`, `reset(terrain, landmarks)`
- Rich survival loop: realistic thermodynamics (altitude lapse, day/night, rain/wind chill, wetness, campfire radiant warmth, shelter wind-blocking & heat reflection, torch warmth), stamina, hunger, thirst, health regen when warm & fed, underwater breath-holding, tree chopping with axe (3 hits -> tree topples -> yields wood + sticks), foraging branches/stones/berries/mushrooms/herbs, drinking lake water, hunting deer, cooking & boiling water near lit campfire, placing campfire/shelter/cairn, discovering all 5 landmarks with story notifications, opening Surveyor Camp rust cache, and Frostspire Summit signal-fire milestone!

### 3. `src/audio/AudioEngine.ts`
- Export `export class AudioEngine implements IAudioEngine`.
- Procedural 3D HRTF spatial Web Audio engine with synthesized alpine valley ConvolverNode impulse response: dynamic wind canopy, spatial lake shore waves & mountain creek rush, true 3D HRTF spatial campfire crackle/rumble/pops for every lit campfire, rain/shelter acoustics, FM birdsong / crickets / distant owl / storm thunder, surface-aware footsteps (moss, pine twigs, gravel, rock, snow, wood, water splash), axe chop + timber creak + crash, bow twang + arrow thud, flint strike + fire ignite whoosh, underwater low-pass submersion filter, heavy breathing / shivering / heartbeat!

Verify zero TS errors in `src/physics/**`, `src/survival/**`, `src/audio/**` with `npx tsc --noEmit`, then post `[done]` to `@指挥官`.
