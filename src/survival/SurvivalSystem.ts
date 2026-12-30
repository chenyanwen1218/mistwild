import type {
  ActionSoundId,
  AtmosphereState,
  InteractionTarget,
  InventoryState,
  ItemDefinition,
  ItemId,
  LandmarkInfo,
  NotificationMessage,
  PlacedStructure,
  PlayerTransform,
  RecipeDefinition,
  RecipeId,
  ResourceNode,
  StructureType,
  SurvivalVitals,
  ToolSlot,
  TreeInstance,
  Vec3,
  WeatherType,
  WildlifeEntity,
} from '../types/game';
import { DEFAULT_LANDMARKS, WORLD_CONFIG } from '../types/game';
import type { ITerrainSystem } from '../world/TerrainSystem';
import {
  CLOTHING_BONUSES,
  CLOTHING_IDS,
  EXTENDED_ITEM_DEFINITIONS,
  EXTENDED_RECIPE_BY_ID,
  EXTENDED_RECIPE_DEFINITIONS,
  ITEM_DEFINITIONS,
  RECIPE_DEFINITIONS,
  type AnyItemId,
  type AnyRecipeId,
  type ClothingBonus,
  type ClothingItemId,
  type ExtendedItemDefinition,
  type ExtendedRecipeDefinition,
} from './catalog';

export interface PlayerActionInput {
  interactPressed?: boolean;
  primaryPressed?: boolean;
  primaryHeld?: boolean;
  bowDrawHeld?: boolean;
  bowRelease?: boolean;
  placePressed?: boolean;
  cancelPressed?: boolean;
  toggleFirePressed?: boolean;
  // Optional aliases
  interact?: boolean;
  primaryAction?: boolean;
  toggleFire?: boolean;
}

export interface RetrievableArrowLike {
  id: string;
  arrowId?: string;
  pos: Vec3;
  surface?: 'tree' | 'ground' | 'structure';
  retrieved?: boolean;
}

export interface ClothingState {
  deer_cloak: boolean;
  alpine_poncho: boolean;
  fur_wrap: boolean;
}

export interface ActionResult {
  type:
    | 'chop_tree'
    | 'fell_tree'
    | 'collect_resource'
    | 'drink_water'
    | 'refill_canteen'
    | 'open_rust_cache'
    | 'place_structure'
    | 'stoke_fire'
    | 'toggle_fire'
    | 'harvest_wildlife'
    | 'shoot_arrow'
    | 'hit_wildlife'
    | 'retrieve_arrow'
    | 'eat_item'
    | 'craft'
    | 'landmark_discovered'
    | 'summit_beacon_lit'
    | 'weather_front'
    | 'hurt';
  sound?: ActionSoundId;
  volume?: number;
  spatialSound?: ActionSoundId;
  fellPos?: Vec3;
  chopTreeId?: string;
  chopDir?: Vec3;
  collectResourceId?: string;
  harvestWildlifeId?: string;
  retrievedArrowId?: string;
  rustCacheOpened?: boolean;
  placedStructure?: PlacedStructure;
  discoveryPos?: Vec3;
  nextWeather?: WeatherType;
  weatherIntensity?: number;
  refillCanteen?: boolean;
  extinguished?: boolean;
  rainExtinguished?: boolean;
  summitVictory?: boolean;
  // General metadata
  position?: Vec3;
  direction?: Vec3;
  targetId?: string;
  itemId?: AnyItemId;
  charge?: number;
  damage?: number;
  text?: string;
  subtext?: string;
}

export interface CraftResult {
  success: boolean;
  structureToPlace?: StructureType;
  reason?: string;
  craftedClothing?: ClothingItemId;
  refilledCanteen?: boolean;
}

export interface StructurePreview {
  pos: Vec3;
  rotationY: number;
  valid: boolean;
}

export interface InstantTemperatureOptions {
  isSheltered?: boolean;
  isWet?: number;
  fireWarmthFactor?: number;
  torchLit?: boolean;
  clothing?: Partial<ClothingBonus>;
  swimming?: boolean;
  wading?: boolean;
  sprinting?: boolean;
}

export interface InstantTemperatureResult {
  ambientC: number;
  perceivedC: number;
}

interface PendingTimberDrop {
  treeId: string;
  x: number;
  y: number;
  z: number;
  species: TreeInstance['species'];
  timer: number;
  granted: boolean;
}

interface HeatSource {
  x: number;
  y: number;
  z: number;
  radius: number;
  output: number;
  isFire: boolean;
}

const COOKING_FIRE_RANGE = 5.4;
const CAMPFIRE_BASE_FUEL_SECONDS = 185; // ~3.1 min steady full burn
const ALTITUDE_LAPSE_C_PER_M = 0.08; // Realistic playable alpine lapse rate (0.36 -> 0.08 °C/m)
const SNOWLINE_START_Y = 16.0; // Alpine crest cooling above Frostspire snowline
const SNOWLINE_CHILL_PER_M = 0.35;
const MAX_CANTEEN_CHARGES = 3;

const SURVEYOR_CAMP_POS: Vec3 = { x: 34.0, y: 3.5, z: -38.0 };
const SURVEYOR_TARP_POS: Vec3 = { x: 34.3, y: 3.55, z: -39.4 };
const SURVEYOR_SHELTER_RADIUS = 3.6;

const INITIAL_SPAWN_Y = 6.5;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function treeSpeciesName(species: TreeInstance['species']): string {
  switch (species) {
    case 'spruce':
      return '高山云杉';
    case 'pine':
      return '欧洲赤松';
    case 'fir':
      return '冷杉';
    case 'snag':
      return '风化枯木';
  }
}

/**
 * Authoritative, deterministic alpine thermodynamics helper shared by Title Screen,
 * Field Map, and in-game SurvivalSystem so displayed temperatures are ALWAYS 100% consistent.
 *
 * Calibrated alpine benchmarks (valley floor y=0, spawn y=6.5, Frostspire Summit y=34):
 * - Morning 07:30 (clear, y=6.5): ~10.5°C
 * - Noon 13:00 (clear): ~19.2–19.5°C
 * - Golden Hour 17:18 (clear): ~15.5°C
 * - Dusk 18:42 (rain): ~6.3–6.5°C (strictly clamped >= 3.5°C for liquid rain!)
 * - Starry Night 21:48 (clear): ~6.0°C
 * - Frostspire Summit 16:48 (clear, y=34): ~7.5°C (never -17°C!)
 */
export function computeInstantTemperature(
  atmo: AtmosphereState,
  playerY: number,
  options?: InstantTemperatureOptions
): InstantTemperatureResult {
  const h = ((atmo.timeOfDay % 24) + 24) % 24;
  // Peak warmth at 14:30 (cos(0) = 1), coolest at 02:30 (cos(-π) = -1)
  const dayCycle = Math.cos(((h - 14.5) / 24) * Math.PI * 2);
  let ambientC = 13.5 + dayCycle * 6.2;

  // Gentle sunrise chill (05:00..09:30)
  if (h >= 5.0 && h < 9.5) {
    const morningWeight = Math.sin(((h - 5.0) / 4.5) * Math.PI);
    ambientC -= morningWeight * 0.85;
  }

  // Gentle late-afternoon solar-angle cooling (15:30..19:30)
  if (h >= 15.5 && h < 19.8) {
    const afternoonWeight = clamp((h - 15.5) / 3.4, 0, 1);
    ambientC -= afternoonWeight * 2.9;
  }

  // Radiative clear-sky night cooling (20:00..05:00)
  if (atmo.isNight || h >= 19.8 || h < 5.2) {
    const nightDepth = atmo.isNight ? 1.0 : 0.65;
    ambientC -= 5.25 * nightDepth;
    ambientC = clamp(ambientC, 3.2, 9.0);
  }

  // Altitude lapse rate (0.08 °C/m) + alpine snow-crest chill above y=16m
  const altY = Math.max(0, playerY - WORLD_CONFIG.LAKE_LEVEL);
  const safeY = Number.isFinite(playerY) ? playerY : INITIAL_SPAWN_Y;
  const snowlineDrop = Math.max(0, safeY - SNOWLINE_START_Y) * SNOWLINE_CHILL_PER_M;
  ambientC -= altY * ALTITUDE_LAPSE_C_PER_M + snowlineDrop;

  // Weather front ambient modulation
  const rain = clamp(atmo.rainIntensity || 0, 0, 1);
  const wInt = clamp(atmo.weatherIntensity ?? 0.4, 0, 1);
  if (atmo.weather === 'misty') {
    ambientC -= 1.55 * (0.4 + 0.6 * wInt);
  } else if (atmo.weather === 'overcast') {
    ambientC -= 2.1 * (0.4 + 0.6 * wInt);
  } else if (atmo.weather === 'rain') {
    ambientC -= 5.5 + 2.3 * rain;
    // Clamp liquid rain strictly >= 3.5°C so rain NEVER falls at sub-zero temperatures!
    ambientC = Math.max(3.5, ambientC);
  } else if (atmo.weather === 'storm') {
    ambientC -= 6.8 + 2.5 * rain;
    ambientC = Math.max(2.2, ambientC);
  } else if (atmo.weather === 'clear') {
    if (!atmo.isNight && h >= 9.0 && h <= 15.5) {
      ambientC += 0.35;
    }
  }

  // Compute perceived temperature including wind chill, wetness, shelter, fire, torch & clothing
  const sheltered = Boolean(options?.isSheltered);
  const wetness = clamp(options?.isWet ?? 0, 0, 1);
  const fireWarmth = clamp(options?.fireWarmthFactor ?? 0, 0, 1.4);
  const torchLit = Boolean(options?.torchLit);
  const swimming = Boolean(options?.swimming);
  const wading = Boolean(options?.wading);
  const sprinting = Boolean(options?.sprinting);
  const clothing = options?.clothing;

  let weatherDelta = 0;
  if (atmo.weather === 'misty') weatherDelta = -1.2 * (0.4 + 0.6 * wInt);
  else if (atmo.weather === 'overcast') weatherDelta = -1.5 * (0.4 + 0.6 * wInt);
  else if (atmo.weather === 'rain') weatherDelta = -1.4 - 1.4 * rain;
  else if (atmo.weather === 'storm') weatherDelta = -3.4 - 2.4 * rain - 1.4 * (atmo.windSpeed || 0);

  const windResist = clamp(clothing?.windResist ?? 0, 0, 0.8);
  const rainProt = clamp(clothing?.rainProtection ?? 0, 0, 0.85);
  const clothWarmth = clothing?.warmthRetentionC ?? 0;

  const rawWind = Math.max(0, atmo.windSpeed || 0);
  const effectiveWind =
    (sheltered ? rawWind * 0.22 : rawWind * (1 - clamp(fireWarmth * 0.8, 0, 0.8))) *
    (1 - windResist * 0.72);
  // High altitude ridge wind chill above Frostspire snowline (reduced by warm gear & shelter)
  const ridgeWindChill = !sheltered && safeY > 20 ? (safeY - 20) * 0.22 * (1 - windResist * 0.65) : 0;
  const windChill = effectiveWind * 3.4 + ridgeWindChill;
  const wetChill = wetness * 4.4 * (1 - clamp(fireWarmth * 0.72, 0, 0.72)) * (1 - rainProt * 0.75);
  const shelterInsulation = sheltered ? 4.8 : 0;
  const fireBonusC = fireWarmth * 25.0;
  const torchWarmthC = torchLit ? 6.8 : 0;
  const exertionHeatC = sprinting ? 2.1 : 0;
  const waterChillC = swimming ? -9.5 : wading ? -4.0 : 0;

  const perceivedC =
    ambientC +
    weatherDelta -
    windChill -
    wetChill +
    shelterInsulation +
    fireBonusC +
    torchWarmthC +
    clothWarmth +
    exertionHeatC +
    waterChillC;

  return {
    ambientC: Math.round(ambientC * 10) / 10,
    perceivedC: Math.round(perceivedC * 10) / 10,
  };
}

export class SurvivalSystem {
  public vitals: SurvivalVitals;
  public inventory: InventoryState;
  public structures: PlacedStructure[] = [];
  public landmarks: LandmarkInfo[] = [];
  public notifications: NotificationMessage[] = [];
  public daysSurvived = 1;
  public craftedStructuresCount = 0;
  public lastActionPulse: {
    type: 'chop' | 'gather' | 'craft' | 'hit' | 'shoot' | 'ignite' | 'eat';
    t: number;
  } | null = null;
  public rustCacheOpened = false;
  public summitBeaconLit = false;
  public nearestFireDistance = 999;
  public nearestFireLit = false;
  public torchLit = false;

  // Wave 1 survival upgrades: canteen charges, warm clothing, dynamic weather fronts
  public canteenCharges = 0;
  public readonly maxCanteenCharges = MAX_CANTEEN_CHARGES;
  public clothing: ClothingState = {
    deer_cloak: false,
    alpine_poncho: false,
    fur_wrap: false,
  };
  public dynamicWeatherEnabled = true;
  public weatherLocked = false;
  public currentFrontWeather: WeatherType = 'clear';
  public weatherFrontTimer = 105;
  public weatherFrontBlend = 0;
  public suggestedWeather: WeatherType | null = null;
  public retrievableArrowsProvider: (() => RetrievableArrowLike[]) | null = null;
  public onArrowRetrieveCallback: ((arrowId: string) => void) | null = null;

  public readonly recipes: RecipeDefinition[] = RECIPE_DEFINITIONS;
  public readonly extendedRecipes: ExtendedRecipeDefinition[] = EXTENDED_RECIPE_DEFINITIONS;
  public readonly itemDefs: Record<ItemId, ItemDefinition> = ITEM_DEFINITIONS;
  public readonly extendedItemDefs: Record<AnyItemId, ExtendedItemDefinition> = EXTENDED_ITEM_DEFINITIONS;

  private terrain: ITerrainSystem | null = null;
  private sourceLandmarks: LandmarkInfo[] | null = null;
  private notificationSeq = 1;
  private structureSeq = 1;
  private actionCooldown = 0;
  private arrowWarnCooldown = 0;
  private wetnessLevel = 0;
  private simTime = 0;
  private elapsedPlayTime = 0;
  private pendingTimberDrops: PendingTimberDrop[] = [];
  private pendingPlacementCosts: Partial<Record<AnyItemId, number>> | null = null;
  private lastActivePlacement: StructureType | null = null;
  private treeChopHits = new Map<string, number>();
  private fireStokeBoost = new Map<string, number>();
  private fireStormExposure = new Map<string, number>();
  private lastSummitPos: Vec3 = { x: -64, y: 34.0, z: -78 };
  private pendingSummitGlowPos: Vec3 | null = null;
  private spawnAnchor: Vec3 = { ...WORLD_CONFIG.SPAWN_POS, y: INITIAL_SPAWN_Y };
  private movedFromSpawn = false;
  private surveyorShelterNotifyCooldown = 0;
  private rawWaterChillCount = 0;
  private lastObservedWeather: WeatherType = 'clear';
  private lockedWeatherOverrideCooldown = 0;
  private frontTargetIntensity = 0.15;

  constructor() {
    const initialAtmo = this.createDefaultMorningAtmosphere();
    this.vitals = this.createInitialVitals(initialAtmo, INITIAL_SPAWN_Y);
    this.inventory = this.createInitialInventory();
    this.syncInventoryCanteenField();
    this.landmarks = DEFAULT_LANDMARKS.map((l) => ({
      ...l,
      position: { ...l.position },
    }));
  }

  public static computeInstantTemperature(
    atmo: AtmosphereState,
    playerY: number
  ): InstantTemperatureResult {
    return computeInstantTemperature(atmo, playerY);
  }

  public computeInstantTemperature(
    atmo: AtmosphereState,
    playerY: number
  ): InstantTemperatureResult {
    return computeInstantTemperature(atmo, playerY);
  }

  /**
   * CRITICAL LANDMARK SYNC FIX:
   * Keep the exact passed `landmarks` array & object references rather than cloning a detached copy,
   * so GameEngine's `this.landmarks` and `discoveredCount` are ALWAYS 100% live-synced (0/5..5/5)!
   */
  public init(terrain: ITerrainSystem, landmarks: LandmarkInfo[]): void {
    this.terrain = terrain;
    this.reset(terrain, landmarks);
  }

  public reset(terrain: ITerrainSystem, landmarks: LandmarkInfo[]): void {
    this.terrain = terrain;
    const initialAtmo = this.createDefaultMorningAtmosphere();
    this.vitals = this.createInitialVitals(initialAtmo, INITIAL_SPAWN_Y);
    this.inventory = this.createInitialInventory();
    this.canteenCharges = 0;
    this.clothing = {
      deer_cloak: false,
      alpine_poncho: false,
      fur_wrap: false,
    };
    this.syncInventoryCanteenField();

    this.structures = [];
    // Mutate and retain the exact passed landmark objects directly so GameEngine sees live discovery!
    if (Array.isArray(landmarks) && landmarks.length > 0) {
      this.sourceLandmarks = landmarks;
      for (const l of landmarks) {
        l.discovered = false;
      }
      this.landmarks = landmarks;
    } else {
      this.sourceLandmarks = null;
      this.landmarks = DEFAULT_LANDMARKS.map((l) => ({
        ...l,
        position: { ...l.position },
        discovered: false,
      }));
    }

    this.notifications = [];
    this.daysSurvived = 1;
    this.craftedStructuresCount = 0;
    this.lastActionPulse = null;
    this.rustCacheOpened = false;
    this.summitBeaconLit = false;
    this.nearestFireDistance = 999;
    this.nearestFireLit = false;
    this.torchLit = false;
    this.dynamicWeatherEnabled = true;
    this.weatherLocked = false;
    this.currentFrontWeather = 'clear';
    this.weatherFrontTimer = 105;
    this.weatherFrontBlend = 0;
    this.suggestedWeather = null;
    this.frontTargetIntensity = 0.15;
    this.lastObservedWeather = 'clear';
    this.lockedWeatherOverrideCooldown = 0;

    this.actionCooldown = 0;
    this.arrowWarnCooldown = 0;
    this.wetnessLevel = 0;
    this.simTime = 0;
    this.elapsedPlayTime = 0;
    this.pendingTimberDrops = [];
    this.pendingPlacementCosts = null;
    this.lastActivePlacement = null;
    this.treeChopHits.clear();
    this.fireStokeBoost.clear();
    this.fireStormExposure.clear();
    this.pendingSummitGlowPos = null;
    this.spawnAnchor = { ...WORLD_CONFIG.SPAWN_POS, y: INITIAL_SPAWN_Y };
    this.movedFromSpawn = false;
    this.surveyorShelterNotifyCooldown = 0;
    this.rawWaterChillCount = 0;

    const summit = this.landmarks.find((l) => l.id === 'frostspire_summit');
    if (summit) {
      this.lastSummitPos = { ...summit.position };
    }
  }

  public setWeatherLocked(locked: boolean): void {
    this.weatherLocked = locked;
    this.dynamicWeatherEnabled = !locked;
    if (!locked) {
      this.weatherFrontTimer = Math.max(45, this.weatherFrontTimer);
      this.lockedWeatherOverrideCooldown = 2.5;
      this.lastObservedWeather = this.currentFrontWeather;
    }
  }

  public setDynamicWeatherEnabled(enabled: boolean): void {
    this.dynamicWeatherEnabled = enabled;
    this.weatherLocked = !enabled;
    if (enabled) {
      this.lockedWeatherOverrideCooldown = 2.5;
      this.lastObservedWeather = this.currentFrontWeather;
    }
  }

  public getCanteenInfo(): {
    owned: boolean;
    charges: number;
    maxCharges: number;
    boiledWater: number;
  } {
    return {
      owned: this.getItemCount('canteen') > 0,
      charges: this.canteenCharges,
      maxCharges: this.maxCanteenCharges,
      boiledWater: this.getItemCount('boiled_water'),
    };
  }

  public getClothingBonuses(): ClothingBonus & { equippedNames: ClothingItemId[] } {
    let warmthRetentionC = 0;
    let rainProtection = 0;
    let windResist = 0;
    let chillResist = 0;
    const equippedNames: ClothingItemId[] = [];

    for (const id of CLOTHING_IDS) {
      if (this.clothing[id] || this.getItemCount(id) > 0) {
        this.clothing[id] = true;
        equippedNames.push(id);
        const b = CLOTHING_BONUSES[id];
        warmthRetentionC += b.warmthRetentionC;
        rainProtection += b.rainProtection;
        windResist += b.windResist;
        chillResist += b.chillResist;
      }
    }

    return {
      warmthRetentionC,
      rainProtection: clamp(rainProtection, 0, 0.85),
      windResist: clamp(windResist, 0, 0.8),
      chillResist: clamp(chillResist, 0, 0.55),
      equippedNames,
    };
  }

  public refillCanteen(source: 'lake' | 'creek' | 'campfire' = 'lake'): boolean {
    if (this.getItemCount('canteen') <= 0) {
      this.notify('尚未持有水壶', 'warning', '在制作界面 [Tab] 制作水壶即可储水');
      return false;
    }
    const prev = this.canteenCharges;
    this.canteenCharges = this.maxCanteenCharges;
    this.syncInventoryCanteenField();
    this.lastActionPulse = { type: 'eat', t: 1 };
    if (source === 'campfire') {
      this.notify('已灌满洁净温水', 'success', `水壶水量 ${this.canteenCharges}/${this.maxCanteenCharges} · 安全温润`);
    } else {
      const srcLabel = source === 'creek' ? '山溪清泉' : '镜水冰湖';
      this.notify(
        prev >= this.maxCanteenCharges ? `水壶已装满 ${srcLabel}` : `已用水壶盛满${srcLabel}`,
        'success',
        `水壶水量 ${this.canteenCharges}/${this.maxCanteenCharges} · 建议在营火旁煮沸饮用`
      );
    }
    return true;
  }

  public notify(
    text: string,
    kind: 'info' | 'success' | 'warning' | 'discovery' = 'info',
    subtext?: string
  ): void {
    const msg: NotificationMessage = {
      id: this.notificationSeq++,
      text,
      subtext,
      kind,
      timestamp: this.simTime,
    };
    this.notifications.push(msg);
    if (this.notifications.length > 5) {
      this.notifications.shift();
    }
  }

  public equipTool(slot: ToolSlot): boolean {
    if (slot !== 'hands') {
      const itemId = slot as ItemId;
      if (this.getItemCount(itemId) <= 0) {
        const def = EXTENDED_ITEM_DEFINITIONS[itemId];
        this.notify(`尚未持有${def ? def.name : '该工具'}`, 'warning', '打开制作界面 [Tab] 进行制作');
        return false;
      }
    }
    this.inventory.equippedTool = slot;
    this.torchLit = slot === 'torch' && this.getItemCount('torch') > 0;
    this.inventory.bowDrawAmount = 0;
    return true;
  }

  public canCraft(
    recipeId: RecipeId | AnyRecipeId,
    nearestFireDist: number,
    nearestFireLit: boolean
  ): boolean {
    return this.getCraftBlockReason(recipeId, nearestFireDist, nearestFireLit) === null;
  }

  public getCraftBlockReason(
    recipeId: RecipeId | AnyRecipeId,
    nearestFireDist: number,
    nearestFireLit: boolean
  ): string | null {
    const recipe = EXTENDED_RECIPE_BY_ID[recipeId as AnyRecipeId];
    if (!recipe) return '未知配方';

    if (recipe.isClothing && recipe.outputItem) {
      const clothId = recipe.outputItem as ClothingItemId;
      if (this.clothing[clothId] || this.getItemCount(clothId) > 0) {
        return '已穿戴此衣物';
      }
    }

    if (recipeId === 'boiled_water' && this.getItemCount('canteen') <= 0) {
      return '需要先制作水壶';
    }

    if (recipe.requiresNearbyFire) {
      const nearFire =
        nearestFireLit && nearestFireDist <= COOKING_FIRE_RANGE
          ? true
          : this.nearestFireLit && this.nearestFireDistance <= COOKING_FIRE_RANGE;
      if (!nearFire) {
        return '需在燃烧的营火附近';
      }
    }

    for (const [itemKey, needed] of Object.entries(recipe.costs) as Array<[AnyItemId, number]>) {
      if (this.getItemCount(itemKey) < needed) {
        const def = EXTENDED_ITEM_DEFINITIONS[itemKey];
        return `缺少${def ? def.name : itemKey} (${needed})`;
      }
    }

    return null;
  }

  public tryCraft(
    recipeId: RecipeId | AnyRecipeId,
    playerPos: Vec3,
    nearestFireDist: number,
    nearestFireLit: boolean
  ): CraftResult {
    const recipe = EXTENDED_RECIPE_BY_ID[recipeId as AnyRecipeId];
    if (!recipe) {
      return { success: false, reason: '未知配方' };
    }

    const blockReason = this.getCraftBlockReason(recipeId, nearestFireDist, nearestFireLit);
    if (blockReason) {
      this.notify(`无法制作「${recipe.name}」`, 'warning', blockReason);
      return { success: false, reason: blockReason };
    }

    // Deduct costs
    const paidCosts: Partial<Record<AnyItemId, number>> = {};
    for (const [itemKey, needed] of Object.entries(recipe.costs) as Array<[AnyItemId, number]>) {
      this.addItemCount(itemKey, -needed);
      paidCosts[itemKey] = needed;
    }

    this.lastActionPulse = { type: 'craft', t: 1 };

    if (recipe.createsStructure) {
      if (this.pendingPlacementCosts) {
        this.refundCosts(this.pendingPlacementCosts);
      }
      this.pendingPlacementCosts = paidCosts;
      this.inventory.activePlacement = recipe.createsStructure;
      this.lastActivePlacement = recipe.createsStructure;
      this.notify(
        `已备妥「${recipe.name}」`,
        'success',
        '返回世界后左键放置于平坦地面 · [Q] 取消并退还材料'
      );
      return { success: true, structureToPlace: recipe.createsStructure };
    }

    if (recipe.outputItem) {
      const qty = recipe.outputCount ?? 1;
      this.addItemCount(recipe.outputItem, qty);

      if (recipeId === 'axe' && this.inventory.equippedTool === 'hands') {
        this.inventory.equippedTool = 'axe';
      } else if (recipeId === 'bow' && this.inventory.equippedTool === 'hands') {
        this.inventory.equippedTool = 'bow';
      } else if (recipeId === 'canteen') {
        this.canteenCharges = this.maxCanteenCharges;
        this.syncInventoryCanteenField();
        this.notify('制作完成：水壶', 'success', `获得水壶×1 · 已装满洁净水 (${this.canteenCharges}/${this.maxCanteenCharges})`);
        return { success: true, refilledCanteen: true };
      } else if (recipeId === 'boiled_water') {
        // Boiling lake water at a lit campfire produces boiled_water AND refills safe water in the canteen!
        this.canteenCharges = this.maxCanteenCharges;
        this.syncInventoryCanteenField();
        this.vitals.warmth = clamp(this.vitals.warmth + 4, 0, this.vitals.maxWarmth);
        this.notify(
          '煮沸湖水并灌满水壶',
          'success',
          `获得煮沸净水×${qty} · 水壶已注满安全温水 (${this.canteenCharges}/${this.maxCanteenCharges})`
        );
        return { success: true, refilledCanteen: true };
      } else if (recipe.isClothing) {
        const clothId = recipe.outputItem as ClothingItemId;
        this.clothing[clothId] = true;
        this.vitals.warmth = clamp(this.vitals.warmth + 8, 0, this.vitals.maxWarmth);
        const bonuses = CLOTHING_BONUSES[clothId];
        const bonusText =
          bonuses.rainProtection >= 0.5
            ? `防雨 ${Math.round(bonuses.rainProtection * 100)}% · 保暖 +${bonuses.warmthRetentionC}°C`
            : `保暖 +${bonuses.warmthRetentionC}°C · 风寒减免 ${Math.round(bonuses.windResist * 100)}%`;
        this.notify(`已穿戴「${recipe.name}」`, 'success', bonusText);
        return { success: true, craftedClothing: clothId };
      } else if (recipeId === 'herb_poultice') {
        this.vitals.health = clamp(this.vitals.health + 30, 0, this.vitals.maxHealth);
        this.vitals.warmth = clamp(this.vitals.warmth + 14, 0, this.vitals.maxWarmth);
        this.vitals.stamina = clamp(this.vitals.stamina + 15, 0, this.vitals.maxStamina);
        this.wetnessLevel = Math.max(0, this.wetnessLevel - 0.25);
        this.vitals.isWet = this.wetnessLevel > 0.22;
        this.notify('已调制并敷用「草药敷剂」', 'success', '生命 +30 · 体温 +14 · 寒意渐退');
        return { success: true };
      } else {
        const outDef = EXTENDED_ITEM_DEFINITIONS[recipe.outputItem];
        const outName = outDef ? outDef.name : recipe.outputItem;
        void playerPos;
        this.notify(`制作完成：${recipe.name}`, 'success', `获得 ${outName} ×${qty}`);
      }
    }

    return { success: true };
  }

  public cancelPlacement(): void {
    if (this.pendingPlacementCosts) {
      this.refundCosts(this.pendingPlacementCosts);
      this.pendingPlacementCosts = null;
    }
    this.inventory.activePlacement = null;
    this.lastActivePlacement = null;
    this.notify('已取消建造', 'info', '材料已退回背包');
  }

  public getStructurePreviewPos(
    playerPos: Vec3,
    lookDir: Vec3,
    terrain: ITerrainSystem
  ): StructurePreview {
    const placing = this.inventory.activePlacement ?? 'campfire';
    const hLen = Math.hypot(lookDir.x, lookDir.z);
    const fx = hLen > 1e-4 ? lookDir.x / hLen : -Math.sin(0);
    const fz = hLen > 1e-4 ? lookDir.z / hLen : -Math.cos(0);
    const placeDist = placing === 'shelter' ? 3.4 : 2.6;

    let px = playerPos.x + fx * placeDist;
    let pz = playerPos.z + fz * placeDist;
    const groundY = terrain.getHeight(px, pz);
    px = clamp(px, -(WORLD_CONFIG.HALF_SIZE - 6), WORLD_CONFIG.HALF_SIZE - 6);
    pz = clamp(pz, -(WORLD_CONFIG.HALF_SIZE - 6), WORLD_CONFIG.HALF_SIZE - 6);
    const py = terrain.getHeight(px, pz);

    let rotationY: number;
    if (placing === 'shelter') {
      rotationY = Math.atan2(playerPos.x - px, playerPos.z - pz);
    } else {
      rotationY = Math.atan2(fx, fz);
    }

    const valid = this.isValidStructurePlacement(
      { x: px, y: Number.isFinite(py) ? py : groundY, z: pz },
      placing,
      playerPos,
      terrain
    );

    return {
      pos: { x: px, y: Number.isFinite(py) ? py : groundY, z: pz },
      rotationY,
      valid,
    };
  }

  public isValidStructurePlacement(
    pos: Vec3,
    type: StructureType,
    playerPos: Vec3,
    terrain: ITerrainSystem,
    trees?: TreeInstance[]
  ): boolean {
    if (!terrain.isInsideBounds(pos.x, pos.z)) return false;

    const groundY = terrain.getHeight(pos.x, pos.z);
    const waterLevel = terrain.getWaterLevelAt(pos.x, pos.z);
    const waterDepth = terrain.getWaterDepth(pos.x, pos.z);
    if (waterDepth > 0.14 || (Number.isFinite(waterLevel) && waterLevel > -50 && groundY < waterLevel + 0.12)) {
      return false;
    }

    const norm = terrain.getNormal(pos.x, pos.z);
    const slopeAngle = Math.acos(clamp(norm.y, -1, 1));
    if (slopeAngle > 0.56) {
      return false;
    }

    // Shelter four-corner slope check so A-frame never floats off a steep ledge
    if (type === 'shelter') {
      const h1 = terrain.getHeight(pos.x - 1.0, pos.z - 0.9);
      const h2 = terrain.getHeight(pos.x + 1.0, pos.z - 0.9);
      const h3 = terrain.getHeight(pos.x - 1.0, pos.z + 0.9);
      const h4 = terrain.getHeight(pos.x + 1.0, pos.z + 0.9);
      const maxDelta = Math.max(h1, h2, h3, h4, groundY) - Math.min(h1, h2, h3, h4, groundY);
      if (maxDelta > 0.88) {
        return false;
      }
    }

    // Keep safe distance from player
    const playerDist = Math.hypot(pos.x - playerPos.x, pos.z - playerPos.z);
    if (playerDist < 1.3) return false;

    // Avoid landmark monuments (cairn, Surveyor Camp tarp, Frostspire Beacon, Standing Stones center)
    if (Math.hypot(pos.x - SURVEYOR_TARP_POS.x, pos.z - SURVEYOR_TARP_POS.z) < 2.2) return false;
    if (Math.hypot(pos.x - this.lastSummitPos.x, pos.z - this.lastSummitPos.z) < 2.6) return false;
    if (Math.hypot(pos.x - (-18.5), pos.z - 35.5) < 1.6) return false;

    // Avoid clipping into standing trees if tree list supplied
    if (trees && trees.length > 0) {
      const clearR = type === 'shelter' ? 2.1 : 1.35;
      for (const t of trees) {
        if (t.state !== 'standing') continue;
        if (Math.hypot(pos.x - t.x, pos.z - t.z) < clearR + Math.min(0.5, t.radius)) {
          return false;
        }
      }
    }

    // Avoid overlapping existing structures
    const minSep = type === 'shelter' ? 2.8 : type === 'campfire' ? 1.8 : 1.5;
    for (const s of this.structures) {
      const d = Math.hypot(pos.x - s.x, pos.z - s.z);
      const req = s.type === 'shelter' || type === 'shelter' ? Math.max(minSep, 2.4) : minSep;
      if (d < req) return false;
    }

    return true;
  }

  public placeActiveStructure(pos: Vec3, rotY: number): PlacedStructure | null {
    const type = this.inventory.activePlacement;
    if (!type) return null;

    const snappedY = this.terrain ? this.terrain.getHeight(pos.x, pos.z) : pos.y;
    const id = `struct_${type}_${this.structureSeq++}`;

    let fuel = 0;
    let lit = false;
    let warmthRadius = 0;
    let heatOutput = 0;

    if (type === 'campfire') {
      fuel = 0.92;
      lit = true;
      warmthRadius = 7.4;
      heatOutput = 0.94;
      this.lastActionPulse = { type: 'ignite', t: 1 };
    } else if (type === 'shelter') {
      fuel = 0;
      lit = false;
      warmthRadius = 3.4;
      heatOutput = 0.4;
      this.lastActionPulse = { type: 'craft', t: 1 };
    } else if (type === 'cairn') {
      fuel = 0;
      lit = false;
      warmthRadius = 0;
      heatOutput = 0;
      this.lastActionPulse = { type: 'craft', t: 1 };
    }

    const structure: PlacedStructure = {
      id,
      type,
      x: pos.x,
      y: Number.isFinite(snappedY) ? snappedY : pos.y,
      z: pos.z,
      rotationY: rotY,
      fuel,
      lit,
      warmthRadius,
      heatOutput,
    };

    this.structures.push(structure);
    this.craftedStructuresCount += 1;
    this.inventory.activePlacement = null;
    this.lastActivePlacement = null;
    this.pendingPlacementCosts = null;

    if (type === 'campfire') {
      const sheltered = this.isPositionSheltered(structure);
      this.notify(
        sheltered ? '棚下营火已点燃' : '营火已点燃',
        'success',
        sheltered
          ? '庇护所遮挡风雨 · 火焰将稳定旺盛燃烧 · [E] 添柴 / [F] 熄灭'
          : '靠近可取暖烘干、烤肉与煮沸净水 · [E] 添柴 / [F] 熄灭'
      );
      this.checkSummitSignalFire(structure.x, structure.y, structure.z);
    } else if (type === 'shelter') {
      this.notify('木棚庇护所已建成', 'success', '步入棚内可挡风遮雨并反射营火热量');
    } else if (type === 'cairn') {
      this.notify('石垒路标已筑立', 'success', '雾岭山谷又多了一处归途印记');
    }

    return structure;
  }

  public stokeCampfire(id: string): boolean {
    const s = this.structures.find((st) => st.id === id && st.type === 'campfire');
    if (!s) return false;

    let addedFuel = 0;
    if (this.getItemCount('wood') >= 1) {
      this.addItemCount('wood', -1);
      addedFuel = 0.42;
    } else if (this.getItemCount('stick') >= 2) {
      this.addItemCount('stick', -2);
      addedFuel = 0.28;
    } else if (this.getItemCount('stick') >= 1) {
      this.addItemCount('stick', -1);
      addedFuel = 0.16;
    } else {
      this.notify('缺少燃料', 'warning', '砍伐树木获取原木，或拾取枯枝');
      return false;
    }

    s.fuel = clamp(s.fuel + addedFuel, 0, 1);
    s.lit = true;
    this.fireStokeBoost.set(s.id, 42); // 42s storm resilience when freshly stoked!
    this.fireStormExposure.set(s.id, 0);
    s.heatOutput = Math.min(1, s.fuel * 1.48);
    this.lastActionPulse = { type: 'ignite', t: 1 };
    this.notify('已为营火添柴', 'success', `燃料充足度 ${Math.round(s.fuel * 100)}%`);
    this.checkSummitSignalFire(s.x, s.y, s.z);
    return true;
  }

  public toggleCampfire(id: string): boolean {
    const s = this.structures.find((st) => st.id === id && st.type === 'campfire');
    if (!s) return false;

    if (s.lit) {
      s.lit = false;
      s.heatOutput = 0;
      this.fireStormExposure.set(s.id, 0);
      this.notify('已熄灭营火', 'info', '余温渐散 · 按 [F] 或 [E] 可击石复燃');
      return true;
    } else {
      if (s.fuel <= 0.04) {
        // Allow quick auto-feed of 1 stick if player is holding sticks
        if (this.getItemCount('stick') >= 1) {
          this.addItemCount('stick', -1);
          s.fuel = 0.22;
        } else if (this.getItemCount('wood') >= 1) {
          this.addItemCount('wood', -1);
          s.fuel = 0.45;
        } else {
          this.notify('营火已无余薪', 'warning', '添加原木或枯枝后方可重新点燃');
          return false;
        }
      }
      s.lit = true;
      this.fireStokeBoost.set(s.id, 24);
      s.heatOutput = Math.min(1, s.fuel * 1.45);
      this.lastActionPulse = { type: 'ignite', t: 1 };
      this.notify('燧石迸发火星 · 营火重新燃起', 'success', '温暖扑面而来');
      this.checkSummitSignalFire(s.x, s.y, s.z);
      return true;
    }
  }

  public consumeItem(itemId: ItemId | AnyItemId): boolean {
    const count = this.getItemCount(itemId);
    if (count <= 0) return false;

    const def = EXTENDED_ITEM_DEFINITIONS[itemId as AnyItemId];
    if (!def) return false;

    if (itemId === 'canteen') {
      // FIX infinite-drink exploit: drinking from canteen strictly consumes 1 charge (0..3)!
      if (this.canteenCharges <= 0) {
        this.notify(
          '水壶已空',
          'warning',
          '前往镜水冰湖或山溪按 [E] 装满湖水，或在营火旁煮沸净水'
        );
        return false;
      }
      this.canteenCharges = Math.max(0, this.canteenCharges - 1);
      this.syncInventoryCanteenField();
      const canteenThirst = def.edible?.thirst ?? 32;
      this.vitals.thirst = clamp(this.vitals.thirst + canteenThirst, 0, 100);
      this.vitals.health = clamp(this.vitals.health + (def.edible?.health ?? 1), 0, this.vitals.maxHealth);
      this.lastActionPulse = { type: 'eat', t: 1 };
      const hint =
        this.canteenCharges === 0
          ? '水壶已空 · 可在湖畔或山溪按 [E] 装满'
          : `水分 +${Math.round(canteenThirst)} · 剩余水量 ${this.canteenCharges}/${this.maxCanteenCharges}`;
      this.notify('用水壶饮水', this.canteenCharges === 0 ? 'info' : 'success', hint);
      return true;
    }

    if (def.wearable) {
      // Clicking wearable in backpack reminds player it is already worn
      this.notify(`已穿戴「${def.name}」`, 'info', def.description);
      return false;
    }

    if (!def.edible) return false;

    this.addItemCount(itemId, -1);
    const e = def.edible;
    if (e.hunger) this.vitals.hunger = clamp(this.vitals.hunger + e.hunger, 0, 100);
    if (e.thirst) this.vitals.thirst = clamp(this.vitals.thirst + e.thirst, 0, 100);
    if (e.health) this.vitals.health = clamp(this.vitals.health + e.health, 0, this.vitals.maxHealth);
    if (e.warmth) this.vitals.warmth = clamp(this.vitals.warmth + e.warmth, 0, this.vitals.maxWarmth);

    this.lastActionPulse = { type: 'eat', t: 1 };

    if (itemId === 'raw_meat' || itemId === 'raw_fish') {
      this.vitals.health = clamp(this.vitals.health - 2, 0, this.vitals.maxHealth);
      this.notify(`生食了${def.name}`, 'warning', '生冷未熟导致轻微不适 · 建议在营火旁烤制');
    } else if (itemId === 'boiled_water') {
      this.rawWaterChillCount = 0;
      this.notify('饮下煮沸净水', 'success', '水分 +48 · 生命 +6 · 体温 +6');
    } else if (itemId === 'cooked_meat' || itemId === 'cooked_fish') {
      this.notify(`享用了${def.name}`, 'success', `饱食 +${e.hunger} · 生命 +${e.health} · 体温 +${e.warmth}`);
    } else if (itemId === 'herb') {
      this.notify('敷用了雾岭草药', 'success', `生命 +${e.health} · 体温 +${e.warmth}`);
    } else {
      this.notify(`食用了${def.name}`, 'success', '饥渴与状态得到恢复');
    }
    return true;
  }

  public drinkFromWater(source: 'lake' | 'creek' = 'lake'): boolean {
    const ownsCanteen = this.getItemCount('canteen') > 0;
    const sourceName = source === 'creek' ? '山溪清泉' : '镜水冰湖';

    // Refill canteen if owned and not already full!
    let refilled = false;
    if (ownsCanteen && this.canteenCharges < this.maxCanteenCharges) {
      this.canteenCharges = this.maxCanteenCharges;
      this.syncInventoryCanteenField();
      refilled = true;
    }

    const thirstGain = source === 'creek' ? 30 : ownsCanteen ? 30 : 26;
    const warmthLoss = source === 'creek' ? 1.6 : ownsCanteen ? 1.8 : 2.6;

    this.vitals.thirst = clamp(this.vitals.thirst + thirstGain, 0, 100);
    this.vitals.warmth = clamp(this.vitals.warmth - warmthLoss, 0, 100);
    this.vitals.perceivedTempC -= 1.0;
    this.rawWaterChillCount += 1;

    // Repeatedly drinking raw unboiled lake water without resting induces mild chill/nausea
    if (!ownsCanteen && this.rawWaterChillCount >= 3) {
      this.vitals.health = clamp(this.vitals.health - 3, 0, this.vitals.maxHealth);
      this.vitals.warmth = clamp(this.vitals.warmth - 2.0, 0, 100);
    }

    this.lastActionPulse = { type: 'eat', t: 1 };

    if (refilled) {
      this.notify(
        `掬饮${sourceName}并装满水壶`,
        'success',
        `水分 +${thirstGain} · 水壶已灌满 (${this.canteenCharges}/${this.maxCanteenCharges})`
      );
    } else if (ownsCanteen) {
      this.notify(
        `掬饮${sourceName}`,
        'success',
        `水分 +${thirstGain} · 水壶已满 (${this.canteenCharges}/${this.maxCanteenCharges}) · 营火旁煮沸更暖`
      );
    } else {
      this.notify(
        `饮下冰冷${source === 'creek' ? '溪水' : '湖水'}`,
        'info',
        `水分 +${thirstGain} · 寒意微侵，制作水壶并在营火旁煮沸更温润安全`
      );
    }
    return true;
  }

  public openRustCache(rustCachePos: Vec3): boolean {
    if (this.rustCacheOpened) return false;
    this.rustCacheOpened = true;

    this.addItemCount('arrow', 6);
    this.addItemCount('flint', 3);
    this.addItemCount('boiled_water', 2);
    this.addItemCount('cooked_fish', 1);
    this.addItemCount('wood', 2);
    this.addItemCount('stick', 3);
    this.addItemCount('stone', 2);
    this.addItemCount('herb', 2);
    if (this.getItemCount('axe') === 0) {
      this.setItemCount('axe', 1);
    }
    if (this.getItemCount('canteen') === 0) {
      this.setItemCount('canteen', 1);
      this.canteenCharges = this.maxCanteenCharges;
      this.syncInventoryCanteenField();
    } else if (this.getItemCount('bow') === 0) {
      this.setItemCount('bow', 1);
    }

    this.lastActionPulse = { type: 'gather', t: 1 };
    this.notify(
      '已撬开测绘营地锈蚀补给箱',
      'discovery',
      '搜获：燧石×3 · 箭矢×6 · 煮沸净水×2 · 烤湖鱼×1 · 水壶/猎弓补给 · 原木×2'
    );
    void rustCachePos;
    return true;
  }

  public discoverLandmark(lmId: string): boolean {
    const lm = this.landmarks.find((l) => l.id === lmId);
    if (!lm || lm.discovered) return false;
    lm.discovered = true;
    this.vitals.stamina = clamp(this.vitals.stamina + 22, 0, this.vitals.maxStamina);
    this.vitals.warmth = clamp(this.vitals.warmth + 6, 0, this.vitals.maxWarmth);
    this.notify(`发现地标 · ${lm.name}`, 'discovery', lm.storyNote);
    return true;
  }

  public updateInteractionTarget(
    playerPos: Vec3,
    lookDir: Vec3,
    trees: TreeInstance[],
    resources: ResourceNode[],
    wildlife: WildlifeEntity[],
    rustCachePos: Vec3,
    terrain: ITerrainSystem,
    retrievableArrows?: RetrievableArrowLike[]
  ): InteractionTarget | null {
    const look = this.normalize(lookDir);
    let bestTarget: InteractionTarget | null = null;
    let bestScore = -Infinity;

    const consider = (target: InteractionTarget, coneDot: number, maxReach: number, priorityBonus: number) => {
      if (target.distance > maxReach) return;
      const minDot = target.distance < 1.45 ? 0.16 : 0.54;
      if (coneDot < minDot) return;
      const score = coneDot * 3.2 - target.distance * 0.42 + priorityBonus;
      if (score > bestScore) {
        bestScore = score;
        bestTarget = target;
      }
    };

    const arrowsList = retrievableArrows ?? this.retrievableArrowsProvider?.() ?? [];

    // 0. Retrievable stuck arrows embedded in trees or ground!
    for (const a of arrowsList) {
      if (a.retrieved) continue;
      const dx = a.pos.x - playerPos.x;
      const dy = a.pos.y - (playerPos.y + 1.15);
      const dz = a.pos.z - playerPos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist <= 2.85) {
        const dot = this.dotDir(dx, dy, dz, look);
        consider(
          {
            type: 'resource',
            id: `arrow_pickup_${a.id}`,
            label: '嵌入的燧石箭矢',
            sublabel: a.surface === 'tree' ? '钉入树干的箭矢 · 可拔回复用' : '插入地面的箭矢 · 可回收',
            actionHint: '[E] 拔回箭矢 (+1)',
            distance: dist,
          },
          dot,
          2.85,
          0.88
        );
      }
    }

    // 0b. Undiscovered Overlook Cairn [E] inspect near trailhead
    const cairnLm = this.landmarks.find((l) => l.id === 'overlook_cairn' && !l.discovered);
    if (cairnLm) {
      const cx = -18.5;
      const cz = 35.5;
      const dx = cx - playerPos.x;
      const dy = (playerPos.y + 1.0) - (playerPos.y + 1.45);
      const dz = cz - playerPos.z;
      const dist = Math.hypot(dx, dz);
      if (dist <= 3.4) {
        consider(
          {
            type: 'structure',
            id: 'landmark_overlook_cairn',
            label: cairnLm.name,
            sublabel: cairnLm.englishName,
            actionHint: '[E] 勘察望湖石垒',
            distance: Math.hypot(dx, dy, dz),
          },
          this.dotDir(dx, dy, dz, look),
          3.4,
          0.55
        );
      }
    }

    // 1. Surveyor Camp Rust Cache (high priority!)
    if (!this.rustCacheOpened) {
      const dx = rustCachePos.x - playerPos.x;
      const dy = rustCachePos.y + 0.45 - (playerPos.y + 1.45);
      const dz = rustCachePos.z - playerPos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist <= 3.6) {
        const dot = this.dotDir(dx, dy, dz, look);
        consider(
          {
            type: 'rust_cache',
            id: 'rust_cache',
            label: '测绘员锈蚀补给箱',
            sublabel: 'Abandoned Surveyor Supply Crate',
            actionHint: '[E] 撬开补给箱',
            distance: dist,
          },
          dot,
          3.6,
          0.9
        );
      }
    }

    // 2. Harvestable downed wildlife (deer & fallen birds!)
    for (const w of wildlife) {
      if (w.harvested || w.state !== 'dead') continue;
      if (w.species !== 'deer' && w.species !== 'bird') continue;
      const dx = w.x - playerPos.x;
      const dy = w.y + (w.species === 'deer' ? 0.6 : 0.25) - (playerPos.y + 1.45);
      const dz = w.z - playerPos.z;
      const dist = Math.hypot(dx, dy, dz);
      const maxR = w.species === 'deer' ? 3.4 : 2.8;
      if (dist <= maxR) {
        const dot = this.dotDir(dx, dy, dz, look);
        consider(
          {
            type: 'wildlife',
            id: w.id,
            label: w.species === 'deer' ? '林鹿猎物' : '山鸟猎物',
            sublabel: w.species === 'deer' ? '可剥取生肉×3 · 鹿皮×2 · 草药×1' : '可拾取山禽肉×2',
            actionHint: w.species === 'deer' ? '[E] 处理猎物' : '[E] 拾取山鸟',
            distance: dist,
          },
          dot,
          maxR,
          0.84
        );
      }
    }

    // 3. Placed structures (campfires, shelters, cairns)
    for (const s of this.structures) {
      const dx = s.x - playerPos.x;
      const dy = s.y + 0.5 - (playerPos.y + 1.45);
      const dz = s.z - playerPos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > 3.5) continue;
      const dot = this.dotDir(dx, dy, dz, look);

      if (s.type === 'campfire') {
        const fuelPct = Math.round(s.fuel * 100);
        const sheltered = this.isPositionSheltered(s);
        const label = s.lit ? (sheltered ? '棚下营火' : '燃烧的营火') : '熄灭的营火堆';
        const weakening = s.lit && !sheltered && this.currentFrontWeather === 'rain';
        const sublabel = s.lit
          ? weakening
            ? `雨中火势减弱 · 燃料 ${fuelPct}%`
            : `燃料 ${fuelPct}% · ${sheltered ? '避雨稳燃' : '温暖宜人'}`
          : `余薪 ${fuelPct}% · 未点燃`;
        const actionHint = s.lit ? '[E] 添柴 (+燃料)' : '[E] 击石点燃营火';
        const secondaryHint = s.lit ? '[F] 熄灭营火' : '[F] 快速点燃';
        consider(
          {
            type: 'structure',
            id: s.id,
            label,
            sublabel,
            actionHint,
            secondaryHint,
            progress: s.fuel,
            distance: dist,
          },
          dot,
          3.5,
          0.78
        );
      } else if (s.type === 'shelter') {
        const inside = this.isInsideShelterVolume(playerPos, s);
        consider(
          {
            type: 'structure',
            id: s.id,
            label: '木棚庇护所',
            sublabel: inside ? '正处庇护所内 · 已阻挡山风冷雨' : '步入棚内可避风遮雨与聚热',
            actionHint: inside ? '[E] 短暂歇息 (恢复体温)' : '从正面步入木棚避风',
            distance: dist,
          },
          dot,
          3.4,
          0.35
        );
      } else if (s.type === 'cairn') {
        consider(
          {
            type: 'structure',
            id: s.id,
            label: '石垒路标',
            sublabel: '你亲手垒砌的山径印记',
            actionHint: '[E] 铭记方位',
            distance: dist,
          },
          dot,
          3.2,
          0.3
        );
      }
    }

    // 4. Forageable wilderness resources
    for (const r of resources) {
      if (r.collected || r.kind === 'rust_cache') continue;
      const dx = r.x - playerPos.x;
      const dy = r.y + 0.32 - (playerPos.y + 1.45);
      const dz = r.z - playerPos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > 3.1) continue;
      const dot = this.dotDir(dx, dy, dz, look);
      const info = this.describeResourceNode(r);
      consider(
        {
          type: 'resource',
          id: r.id,
          label: info.label,
          sublabel: info.sublabel,
          actionHint: info.hint,
          distance: dist,
        },
        dot,
        3.1,
        0.55
      );
    }

    // 5. Choppable standing trees
    const hasAxe = this.inventory.equippedTool === 'axe' && this.getItemCount('axe') > 0;
    for (const t of trees) {
      if (t.state !== 'standing' || t.health <= 0.001 || !t.isChoppable) continue;
      const dx = t.x - playerPos.x;
      const dy = t.y + 1.35 - (playerPos.y + 1.45);
      const dz = t.z - playerPos.z;
      const dist = Math.hypot(dx, dz);
      if (dist > (hasAxe ? 3.5 : 2.4)) continue;
      const dot = this.dotDir(dx, dy, dz, look);
      const hitsDone = this.treeChopHits.get(t.id) || 0;
      const hitsLeft = Math.max(1, 3 - hitsDone);
      consider(
        {
          type: 'tree',
          id: t.id,
          label: treeSpeciesName(t.species),
          sublabel: hasAxe
            ? `坚韧树干 · 还需 ${hitsLeft} 斧放倒`
            : this.getItemCount('axe') > 0
              ? '可装备石斧砍伐'
              : '制作石斧后可砍伐取木',
          actionHint: hasAxe
            ? `[左键] 砍伐 (还需 ${hitsLeft}/3)`
            : this.getItemCount('axe') > 0
              ? '[按 2 装备石斧]'
              : '[Tab] 制作石斧',
          progress: clamp(t.health / Math.max(1, t.maxHealth), 0, 1),
          distance: dist,
        },
        dot,
        hasAxe ? 3.5 : 2.4,
        hasAxe ? 0.45 : 0.05
      );
    }

    const activeTerrain = terrain ?? this.terrain;
    if (!activeTerrain) return null;

    // 6. Drinking & Refilling water at Mirrorwater Tarn OR Mountain Creek!
    const waterHit = this.detectNearbyWaterSource(playerPos, look, activeTerrain);
    if (waterHit.nearWater) {
      const ownsCanteen = this.getItemCount('canteen') > 0;
      const needsRefill = ownsCanteen && this.canteenCharges < this.maxCanteenCharges;
      const distToSurface = Math.max(
        0.9,
        Math.hypot(
          waterHit.checkX - playerPos.x,
          Math.max(0, playerPos.y + 1.35 - waterHit.surfaceY),
          waterHit.checkZ - playerPos.z
        )
      );
      consider(
        {
          type: 'water',
          id: waterHit.source === 'creek' ? 'creek_water' : 'lake_water',
          label: waterHit.source === 'creek' ? '雾岭山溪' : '镜水冰湖',
          sublabel: ownsCanteen
            ? `冰川融水 · 水壶水量 ${this.canteenCharges}/${this.maxCanteenCharges}`
            : '冰川融水 · 清澈冰冷（建议制壶煮沸）',
          actionHint: needsRefill
            ? `[E] 装满水壶并饮水 (${this.canteenCharges}/${this.maxCanteenCharges})`
            : ownsCanteen
              ? `[E] 掬水饮用 (水壶 ${this.canteenCharges}/${this.maxCanteenCharges})`
              : '[E] 掬水饮用',
          secondaryHint: needsRefill ? '[F] 仅灌满水壶' : undefined,
          distance: distToSurface,
        },
        Math.max(0.75, look.y < 0 ? 0.92 : 0.78),
        3.8,
        0.18
      );
    }

    return bestTarget;
  }

  public update(
    dt: number,
    elapsed: number,
    atmo: AtmosphereState,
    player: PlayerTransform,
    input: PlayerActionInput,
    trees: TreeInstance[],
    resources: ResourceNode[],
    wildlife: WildlifeEntity[],
    rustCachePos: Vec3,
    lookDir: Vec3,
    retrievableArrows?: RetrievableArrowLike[]
  ): ActionResult[] {
    const clampedDt = clamp(dt, 0.001, 0.05);
    this.simTime += clampedDt;
    this.elapsedPlayTime += clampedDt;
    const results: ActionResult[] = [];
    this.suggestedWeather = null;

    if (this.actionCooldown > 0) this.actionCooldown = Math.max(0, this.actionCooldown - clampedDt);
    if (this.arrowWarnCooldown > 0) this.arrowWarnCooldown = Math.max(0, this.arrowWarnCooldown - clampedDt);
    if (this.surveyorShelterNotifyCooldown > 0) {
      this.surveyorShelterNotifyCooldown = Math.max(0, this.surveyorShelterNotifyCooldown - clampedDt);
    }
    if (this.lockedWeatherOverrideCooldown > 0) {
      this.lockedWeatherOverrideCooldown = Math.max(0, this.lockedWeatherOverrideCooldown - clampedDt);
    }

    if (this.lastActionPulse) {
      this.lastActionPulse.t = Math.max(0, this.lastActionPulse.t - clampedDt * 2.1);
      if (this.lastActionPulse.t <= 0.001) {
        this.lastActionPulse = null;
      }
    }

    while (this.notifications.length > 0 && this.simTime - this.notifications[0].timestamp > 8.0) {
      this.notifications.shift();
    }

    if (this.lastActivePlacement !== null && this.inventory.activePlacement === null) {
      if (this.pendingPlacementCosts) {
        this.refundCosts(this.pendingPlacementCosts);
        this.pendingPlacementCosts = null;
        this.notify('已取消建造，材料已退回背包', 'info');
      }
      this.lastActivePlacement = null;
    } else if (this.inventory.activePlacement !== this.lastActivePlacement) {
      this.lastActivePlacement = this.inventory.activePlacement;
    }

    // Track whether player actually moved >= 5m away from spawn
    if (!this.movedFromSpawn) {
      const moved = Math.hypot(
        player.position.x - this.spawnAnchor.x,
        player.position.z - this.spawnAnchor.z
      );
      if (moved >= 5.0) {
        this.movedFromSpawn = true;
      }
    }

    this.daysSurvived = Math.max(1, atmo.dayCount);

    this.torchLit = this.inventory.equippedTool === 'torch' && this.getItemCount('torch') > 0;

    // Update dynamic weather fronts smoothly unless locked by player
    this.updateDynamicWeatherFronts(clampedDt, atmo, results);

    // Update campfires (rain weakening / storm extinguishing / shelter protection!)
    this.updateCampfires(clampedDt, player.position, atmo);

    // Complete timber drops when felled trees settle or timer finishes
    this.updatePendingTimberDrops(clampedDt, trees, results);

    // Respawn gathered natural resources slowly
    for (const r of resources) {
      if (r.collected && r.kind !== 'rust_cache') {
        r.respawnTimer -= clampedDt;
        if (r.respawnTimer <= 0) {
          r.collected = false;
          r.respawnTimer = 0;
          r.amount = Math.max(1, r.amount);
        }
      }
    }

    // Emit pending Frostspire Summit beacon event
    if (this.pendingSummitGlowPos) {
      const glowPos = this.pendingSummitGlowPos;
      this.pendingSummitGlowPos = null;
      results.push({
        type: 'summit_beacon_lit',
        summitVictory: true,
        discoveryPos: { ...glowPos },
        sound: 'discovery',
        position: { ...glowPos },
        text: '霜顶烽火已点燃',
        subtext: '山谷守望者 · 群山皆见你的光芒',
      });
    }

    // Realistic alpine wilderness thermodynamics & survival vitals
    this.updateThermodynamicsAndVitals(clampedDt, elapsed, atmo, player, input);

    // Landmark discovery check (synced directly to shared landmarks array, no instant spawn popup!)
    this.checkLandmarkDiscoveries(elapsed, player.position, Boolean(input.interactPressed || input.interact), results);

    // Handle explicit player actions (toggleFire [F], interact [E], chop, forage, drink/refill, retrieve arrow, harvest)
    this.handlePlayerActions(
      input,
      player,
      lookDir,
      trees,
      resources,
      wildlife,
      rustCachePos,
      retrievableArrows,
      results
    );

    // If Frostspire Summit Beacon was just lit during a storm/rain, immediately calm the sky into a golden break!
    if (this.summitBeaconLit && (atmo.weather === 'rain' || atmo.weather === 'storm')) {
      this.applyWeatherToAtmosphere(atmo, 'clear', 0.14);
      this.lastObservedWeather = 'clear';
    }

    return results;
  }

  public applyArrowHits(
    arrows: Array<{ id: string; pos: Vec3; vel: Vec3; life: number; active: boolean; prevPos?: Vec3; stuck?: boolean }>,
    wildlife: WildlifeEntity[]
  ): ActionResult[] {
    const results: ActionResult[] = [];

    for (const arrow of arrows) {
      if (!arrow.active || arrow.stuck) continue;
      const speed = Math.hypot(arrow.vel.x, arrow.vel.y, arrow.vel.z);
      if (speed < 3.2) continue;

      const x1 = arrow.pos.x;
      const y1 = arrow.pos.y;
      const z1 = arrow.pos.z;
      const x0 = arrow.prevPos ? arrow.prevPos.x : x1 - arrow.vel.x * 0.03;
      const y0 = arrow.prevPos ? arrow.prevPos.y : y1 - arrow.vel.y * 0.03;
      const z0 = arrow.prevPos ? arrow.prevPos.z : z1 - arrow.vel.z * 0.03;

      for (const w of wildlife) {
        if (w.state === 'dead' || w.state === 'harvested' || w.harvested) continue;
        // Allow skilled archers to hunt soaring birds too! (removed `if (w.species === 'bird') continue;`)

        const targetY = w.species === 'deer' ? w.y + 1.05 : w.y;
        const hitRadius = w.species === 'deer' ? 1.02 : w.species === 'bird' ? 1.08 : 0.62;

        const distSq = this.segmentPointDistSq(x0, y0, z0, x1, y1, z1, w.x, targetY, w.z);
        if (distSq <= hitRadius * hitRadius) {
          const dmg = clamp(Math.round(speed * 2.2), 36, 98);
          w.health = Math.max(0, w.health - dmg);
          this.lastActionPulse = { type: 'hit', t: 1 };

          if (w.health <= 0) {
            w.state = 'dead';
            w.velocityX = 0;
            w.velocityZ = 0;
            if (w.species === 'fish') {
              w.harvested = true;
              w.state = 'harvested';
              this.addItemCount('raw_fish', 1);
              this.notify('猎获冰湖游鱼', 'success', '获得鲜湖鱼×1 · 可在营火旁烤制烤湖鱼');
              results.push({
                type: 'harvest_wildlife',
                sound: 'splash',
                harvestWildlifeId: w.id,
                position: { x: w.x, y: w.y, z: w.z },
                damage: dmg,
              });
            } else if (w.species === 'bird') {
              this.notify('一箭射落山鸟！', 'success', '待其坠落地面后靠近按 [E] 可拾取山禽肉');
              results.push({
                type: 'hit_wildlife',
                sound: 'arrow_hit',
                harvestWildlifeId: w.id,
                targetId: w.id,
                position: { x: w.x, y: targetY, z: w.z },
                damage: dmg,
              });
            } else {
              this.notify('成功猎获林鹿！', 'success', '靠近猎物按 [E] 可剥取生肉与鹿皮');
              results.push({
                type: 'hit_wildlife',
                sound: 'arrow_hit',
                harvestWildlifeId: w.id,
                targetId: w.id,
                position: { x: w.x, y: targetY, z: w.z },
                damage: dmg,
              });
            }
          } else {
            w.state = 'fleeing';
            results.push({
              type: 'hit_wildlife',
              sound: 'arrow_hit',
              targetId: w.id,
              position: { x: w.x, y: targetY, z: w.z },
              damage: dmg,
            });
          }

          arrow.vel.x = 0;
          arrow.vel.y = 0;
          arrow.vel.z = 0;
          arrow.life = Math.min(arrow.life, 0.1);
          break;
        }
      }
    }

    return results;
  }

  // ============================================================================
  // Internal Helpers & Simulation Subsystems
  // ============================================================================

  private createDefaultMorningAtmosphere(): AtmosphereState {
    const h = 7.45;
    return {
      timeOfDay: h,
      dayCount: 1,
      weather: 'clear',
      weatherIntensity: 0.12,
      wetness: 0.05,
      windSpeed: 0.24,
      windDirX: 0.82,
      windDirZ: 0.57,
      sunElevation: 0.26,
      sunAzimuth: 0.4,
      sunDirection: { x: 0.4, y: 0.3, z: -0.8 },
      sunColor: [1.0, 0.88, 0.72],
      sunIntensity: 2.4,
      ambientColor: [0.32, 0.42, 0.54],
      fogColor: [0.56, 0.67, 0.78],
      fogDensity: 0.005,
      rainIntensity: 0,
      cloudCover: 0.22,
      isNight: false,
      isUnderwater: false,
    };
  }

  private createInitialVitals(atmo: AtmosphereState, playerY: number): SurvivalVitals {
    const initTemp = computeInstantTemperature(atmo, playerY);
    return {
      health: 100,
      maxHealth: 100,
      stamina: 100,
      maxStamina: 100,
      warmth: 82,
      maxWarmth: 100,
      ambientTempC: initTemp.ambientC,
      perceivedTempC: initTemp.perceivedC,
      isWarmingByFire: false,
      isSheltered: false,
      isWet: false,
      isUnderwater: false,
      breath: 100,
      hunger: 82,
      thirst: 84,
      heartRate: 66,
      exhausted: false,
      freezing: false,
    };
  }

  /**
   * Lean wilderness expedition start: no free bow, arrows, axe, torch, or canteen!
   * Player crafts their own stone axe, torch, bow, canteen, and alpine clothing to earn survival mastery.
   */
  private createInitialInventory(): InventoryState {
    const items = {} as Record<AnyItemId, number>;
    for (const id of Object.keys(EXTENDED_ITEM_DEFINITIONS) as AnyItemId[]) {
      items[id] = 0;
    }
    // Lean wilderness starter pack
    items.stick = 2;
    items.stone = 1;
    items.flint = 1;
    items.berry = 2;
    items.boiled_water = 1;

    return {
      items: items as unknown as Record<ItemId, number>,
      equippedTool: 'hands',
      bowDrawAmount: 0,
      activePlacement: null,
    };
  }

  private getItemCount(id: AnyItemId): number {
    return (this.inventory.items as unknown as Record<string, number>)[id] || 0;
  }

  private setItemCount(id: AnyItemId, qty: number): void {
    (this.inventory.items as unknown as Record<string, number>)[id] = Math.max(0, qty);
  }

  private addItemCount(id: AnyItemId, delta: number): void {
    const cur = this.getItemCount(id);
    this.setItemCount(id, Math.max(0, cur + delta));
  }

  private syncInventoryCanteenField(): void {
    (this.inventory as InventoryState & { canteenCharges?: number }).canteenCharges =
      this.canteenCharges;
  }

  private refundCosts(costs: Partial<Record<AnyItemId, number>>): void {
    for (const [key, qty] of Object.entries(costs) as Array<[AnyItemId, number]>) {
      this.addItemCount(key, qty);
    }
  }

  /**
   * Dynamic alpine weather front evolution:
   * Smoothly transitions Clear → Misty Dawn → Overcast Breeze → Rain Shower → Storm → Clearing
   * unless player manually selected/locked weather in settings.
   */
  private updateDynamicWeatherFronts(
    dt: number,
    atmo: AtmosphereState,
    results: ActionResult[]
  ): void {
    // Detect external manual weather switch (e.g. player clicked a preset in Pause Menu or debug API)
    if (this.lockedWeatherOverrideCooldown <= 0 && atmo.weather !== this.lastObservedWeather) {
      if (atmo.weather !== this.currentFrontWeather) {
        this.weatherLocked = true;
        this.lockedWeatherOverrideCooldown = 2.0;
      }
    }
    this.lastObservedWeather = atmo.weather;

    if (!this.dynamicWeatherEnabled || this.weatherLocked) {
      this.currentFrontWeather = atmo.weather;
      return;
    }

    // First 12s of fresh run: start gently in the current weather so opening vista stays clean
    if (this.elapsedPlayTime < 12) {
      this.currentFrontWeather = atmo.weather;
      this.lastObservedWeather = atmo.weather;
      return;
    }

    this.weatherFrontTimer -= dt;
    if (this.weatherFrontTimer <= 0) {
      const nextWeather = this.chooseNextWeatherFront(atmo);
      this.currentFrontWeather = nextWeather;
      this.suggestedWeather = nextWeather;
      this.weatherFrontBlend = 0;
      this.frontTargetIntensity = this.intensityForWeather(nextWeather);

      // Schedule next front shift (90..190 seconds of real play)
      const h = atmo.timeOfDay;
      const isMorningMistWindow = h >= 5.5 && h <= 9.0;
      this.weatherFrontTimer = isMorningMistWindow
        ? 85 + Math.random() * 65
        : 105 + Math.random() * 95;

      const desc = this.describeWeatherFrontChange(nextWeather);
      this.notify(desc.title, desc.kind, desc.subtext);

      // Apply immediately onto atmosphere object so VFX/Audio/UI respond seamlessly
      this.applyWeatherToAtmosphere(atmo, nextWeather, Math.max(0.25, this.frontTargetIntensity * 0.35));
      this.lastObservedWeather = nextWeather;

      results.push({
        type: 'weather_front',
        nextWeather,
        weatherIntensity: this.frontTargetIntensity,
        text: desc.title,
        subtext: desc.subtext,
      });
    } else if (this.weatherFrontBlend < 1) {
      // Smoothly ramp intensity/clouds/rain/fog/wind toward the active front
      this.weatherFrontBlend = clamp(this.weatherFrontBlend + dt * 0.12, 0, 1);
      const smoothT = this.weatherFrontBlend * this.weatherFrontBlend * (3 - 2 * this.weatherFrontBlend);
      const targetInt = lerp(0.22, this.frontTargetIntensity, smoothT);
      this.applyWeatherToAtmosphere(atmo, this.currentFrontWeather, targetInt);
      this.lastObservedWeather = this.currentFrontWeather;
    }
  }

  private chooseNextWeatherFront(atmo: AtmosphereState): WeatherType {
    // Frostspire Summit Beacon calms storms into clear golden sky break!
    if (this.summitBeaconLit && (this.currentFrontWeather === 'rain' || this.currentFrontWeather === 'storm')) {
      return 'clear';
    }

    const h = ((atmo.timeOfDay % 24) + 24) % 24;
    const r = Math.random();

    if (h >= 5.4 && h < 8.8) {
      // Dawn / Morning: Clear <-> Misty Dawn <-> Breeze Clouds
      if (this.currentFrontWeather === 'clear') return r < 0.52 ? 'misty' : r < 0.85 ? 'overcast' : 'clear';
      if (this.currentFrontWeather === 'misty') return r < 0.72 ? 'clear' : 'overcast';
      return r < 0.65 ? 'clear' : 'misty';
    }

    if (h >= 8.8 && h < 15.5) {
      // Crisp alpine day: Clear <-> Overcast Breeze -> occasional afternoon shower
      if (this.currentFrontWeather === 'clear') return r < 0.55 ? 'overcast' : r < 0.72 ? 'misty' : 'clear';
      if (this.currentFrontWeather === 'misty') return r < 0.8 ? 'clear' : 'overcast';
      if (this.currentFrontWeather === 'overcast') return r < 0.5 ? 'clear' : r < 0.85 ? 'rain' : 'overcast';
      return r < 0.75 ? 'clear' : 'overcast';
    }

    if (h >= 15.5 && h < 20.0) {
      // Afternoon / Dusk: Clear -> Breeze Clouds -> Mountain Rain / Thunderstorm -> Clearing!
      if (this.currentFrontWeather === 'clear') return r < 0.58 ? 'overcast' : r < 0.78 ? 'misty' : 'clear';
      if (this.currentFrontWeather === 'misty') return r < 0.65 ? 'overcast' : 'clear';
      if (this.currentFrontWeather === 'overcast') return r < 0.52 ? 'rain' : r < 0.82 ? 'clear' : 'storm';
      if (this.currentFrontWeather === 'rain') return r < 0.45 ? 'clear' : r < 0.78 ? 'overcast' : 'storm';
      // Storm clears into rain or clear sky!
      return r < 0.6 ? 'rain' : 'clear';
    }

    // Starry Night: Clear <-> Lake Mist <-> Night Rain
    if (this.currentFrontWeather === 'clear') return r < 0.62 ? 'misty' : r < 0.84 ? 'rain' : 'clear';
    if (this.currentFrontWeather === 'misty') return r < 0.72 ? 'clear' : 'overcast';
    if (this.currentFrontWeather === 'rain') return r < 0.7 ? 'clear' : 'misty';
    return 'clear';
  }

  private intensityForWeather(w: WeatherType): number {
    switch (w) {
      case 'clear':
        return 0.14;
      case 'misty':
        return 0.52;
      case 'overcast':
        return 0.55;
      case 'rain':
        return 0.76;
      case 'storm':
        return 0.96;
    }
  }

  private applyWeatherToAtmosphere(atmo: AtmosphereState, w: WeatherType, intensity: number): void {
    atmo.weather = w;
    atmo.weatherIntensity = clamp(intensity, 0.05, 1);
    if (w === 'clear') {
      atmo.rainIntensity = Math.max(0, atmo.rainIntensity * 0.85);
      atmo.cloudCover = Math.min(atmo.cloudCover, 0.3);
      atmo.fogDensity = atmo.isNight ? 0.0045 : atmo.timeOfDay < 7.8 ? 0.0075 : 0.0038;
      atmo.windSpeed = clamp(atmo.windSpeed * 0.9, 0.16, 0.34);
    } else if (w === 'misty') {
      atmo.rainIntensity = 0;
      atmo.cloudCover = Math.max(atmo.cloudCover, 0.54);
      atmo.fogDensity = atmo.isNight ? 0.0135 : 0.0165;
      atmo.windSpeed = 0.18;
    } else if (w === 'overcast') {
      atmo.rainIntensity = 0;
      atmo.cloudCover = Math.max(atmo.cloudCover, 0.76);
      atmo.fogDensity = 0.009;
      atmo.windSpeed = 0.44;
    } else if (w === 'rain') {
      atmo.rainIntensity = clamp(intensity * 0.92, 0.35, 0.84);
      atmo.cloudCover = 0.88;
      atmo.fogDensity = 0.012;
      atmo.windSpeed = 0.62;
    } else if (w === 'storm') {
      atmo.rainIntensity = 1.0;
      atmo.cloudCover = 1.0;
      atmo.fogDensity = 0.015;
      atmo.windSpeed = 0.92;
    }
  }

  private describeWeatherFrontChange(w: WeatherType): {
    title: string;
    subtext: string;
    kind: 'info' | 'success' | 'warning';
  } {
    switch (w) {
      case 'clear':
        return {
          title: this.summitBeaconLit ? '云隙洒下金色天光' : '山雨初霁 · 天空放晴',
          subtext: '云层渐散，暖阳重新照亮镜水冰湖与雪峰',
          kind: 'success',
        };
      case 'misty':
        return {
          title: '晨雾漫过镜水湖',
          subtext: '湿冷水雾在谷底萦绕，气温微凉',
          kind: 'info',
        };
      case 'overcast':
        return {
          title: '山风渐起 · 云层聚拢',
          subtext: '来自北岭的微风拂过松林，注意防风保暖',
          kind: 'info',
        };
      case 'rain':
        return {
          title: '雾岭山雨淅沥落下',
          subtext: '露天营火会被雨势削弱，请避入木棚或测绘营地',
          kind: 'warning',
        };
      case 'storm':
        return {
          title: '高山雷暴压境！',
          subtext: '狂风骤雨侵袭山谷，尽快寻找庇护所并护好火种',
          kind: 'warning',
        };
    }
  }

  private updateCampfires(dt: number, playerPos: Vec3, atmo: AtmosphereState): void {
    let bestDist = 999;
    let bestLit = false;
    const rain = atmo.rainIntensity || 0;

    for (const s of this.structures) {
      if (s.type !== 'campfire') continue;
      const stokedBoost = Math.max(0, (this.fireStokeBoost.get(s.id) || 0) - dt);
      if (stokedBoost > 0) this.fireStokeBoost.set(s.id, stokedBoost);

      const firePos: Vec3 = { x: s.x, y: s.y, z: s.z };
      const sheltered = this.isPositionSheltered(firePos);

      if (s.lit) {
        let burnMultiplier = 1.0;
        let rainWeakFactor = 1.0;

        // Rain & storm physics: sheltered fires burn unimpeded; unsheltered fires weaken & can be doused in storm!
        if (!sheltered && rain > 0.12) {
          const stokeShield = stokedBoost > 0 ? 0.45 : 1.0;
          if (rain > 0.82) {
            // Heavy thunderstorm threatens open-air campfires!
            burnMultiplier = 2.6 * stokeShield;
            rainWeakFactor = stokedBoost > 0 ? 0.76 : 0.48;
            const exposure = (this.fireStormExposure.get(s.id) || 0) + dt * stokeShield;
            this.fireStormExposure.set(s.id, exposure);
            if (exposure > 20) {
              s.lit = false;
              s.heatOutput = 0;
              this.fireStormExposure.set(s.id, 0);
              this.notify(
                '狂风暴雨浇灭了露天营火！',
                'warning',
                '可在木棚或测绘营地防雨布下生火，或在雨中及时按 [E] 添柴护火'
              );
              continue;
            }
          } else {
            // Moderate rain gently weakens open fire unless stoked
            burnMultiplier = 1.55 * stokeShield;
            rainWeakFactor = stokedBoost > 0 ? 0.92 : 0.74;
            const prevExp = this.fireStormExposure.get(s.id) || 0;
            this.fireStormExposure.set(s.id, Math.max(0, prevExp - dt * 0.5));
          }
        } else {
          this.fireStormExposure.set(s.id, 0);
        }

        s.fuel = Math.max(0, s.fuel - (dt * burnMultiplier) / CAMPFIRE_BASE_FUEL_SECONDS);
        if (s.fuel <= 0) {
          s.lit = false;
          s.heatOutput = 0;
          this.notify('一处营火已燃尽化为灰烬', 'warning', '靠近后按 [E] 添加原木或枯枝重燃');
        } else {
          const flicker = 0.9 + 0.1 * Math.sin(this.simTime * 12.3 + s.x * 0.7);
          s.heatOutput = clamp(s.fuel * 1.45 * rainWeakFactor, 0, 1) * flicker;
        }
      } else {
        s.heatOutput = 0;
      }

      const d = Math.hypot(s.x - playerPos.x, s.y - playerPos.y, s.z - playerPos.z);
      if (d < bestDist) {
        bestDist = d;
        bestLit = s.lit;
      }
    }

    if (this.summitBeaconLit) {
      const sp = this.lastSummitPos;
      const d = Math.hypot(sp.x - playerPos.x, sp.y - playerPos.y, sp.z - playerPos.z);
      if (d < bestDist) {
        bestDist = d;
        bestLit = true;
      }
    }

    this.nearestFireDistance = bestDist;
    this.nearestFireLit = bestLit;
  }

  private updatePendingTimberDrops(
    dt: number,
    trees: TreeInstance[],
    results: ActionResult[]
  ): void {
    for (let i = this.pendingTimberDrops.length - 1; i >= 0; i--) {
      const drop = this.pendingTimberDrops[i];
      if (drop.granted) {
        this.pendingTimberDrops.splice(i, 1);
        continue;
      }
      drop.timer -= dt;
      const tree = trees.find((t) => t.id === drop.treeId);
      if (tree && tree.state === 'standing' && tree.health <= 0.001) {
        tree.state = 'falling';
        tree.fallProgress = 0;
      }
      const finishedFalling = !tree || tree.state === 'felled';
      if (drop.timer <= 0 || finishedFalling) {
        drop.granted = true;
        const woodYield = drop.species === 'snag' ? 2 : 3;
        const stickYield = drop.species === 'snag' ? 3 : 2;
        this.addItemCount('wood', woodYield);
        this.addItemCount('stick', stickYield);
        this.notify(
          '伐木收获',
          'success',
          `获得原木×${woodYield} · 枯枝×${stickYield}`
        );
        results.push({
          type: 'fell_tree',
          targetId: drop.treeId,
          position: { x: drop.x, y: drop.y, z: drop.z },
          itemId: 'wood',
          text: `原木×${woodYield} 枯枝×${stickYield}`,
        });
        this.pendingTimberDrops.splice(i, 1);
      }
    }
  }

  private isUnderSurveyorCampShelter(pos: Vec3): boolean {
    if (Math.abs(pos.y - SURVEYOR_CAMP_POS.y) > 2.6) return false;
    const dCamp = Math.hypot(pos.x - SURVEYOR_CAMP_POS.x, pos.z - SURVEYOR_CAMP_POS.z);
    const dTarp = Math.hypot(pos.x - SURVEYOR_TARP_POS.x, pos.z - SURVEYOR_TARP_POS.z);
    return dCamp <= SURVEYOR_SHELTER_RADIUS || dTarp <= SURVEYOR_SHELTER_RADIUS + 0.4;
  }

  private isPositionSheltered(pos: Vec3): boolean {
    if (this.isUnderSurveyorCampShelter(pos)) return true;
    for (const s of this.structures) {
      if (s.type === 'shelter' && this.isInsideShelterVolume(pos, s)) {
        return true;
      }
    }
    return false;
  }

  private updateThermodynamicsAndVitals(
    dt: number,
    elapsed: number,
    atmo: AtmosphereState,
    player: PlayerTransform,
    input: PlayerActionInput
  ): void {
    const v = this.vitals;
    const pos = player.position;

    // 1. Shelter detection (built shelters + Abandoned Surveyor Camp canvas tarp ruin at (34, 3.5, -38)!)
    const underSurveyorCamp = this.isUnderSurveyorCampShelter(pos);
    const insideBuiltShelter =
      player.inShelter ||
      this.structures.some((s) => s.type === 'shelter' && this.isInsideShelterVolume(pos, s));
    const isSheltered = insideBuiltShelter || underSurveyorCamp;
    v.isSheltered = isSheltered;

    if (underSurveyorCamp && !insideBuiltShelter && this.surveyorShelterNotifyCooldown <= 0) {
      this.surveyorShelterNotifyCooldown = 28.0;
      this.notify('步入测绘营地帆布棚', 'info', '已遮挡山风与山雨 · 火塘旁可安稳生火');
    }

    // 2. Campfire radiant warmth & shelter heat reflection
    const heatSources = this.collectHeatSources();
    let fireWarmthFactor = 0;
    for (const hs of heatSources) {
      const d = Math.hypot(pos.x - hs.x, pos.y - hs.y, pos.z - hs.z);
      if (d < hs.radius) {
        const falloff = Math.pow(1 - d / hs.radius, 1.25) * hs.output;
        const bonus = isSheltered ? 1.4 : 1.0;
        if (falloff * bonus > fireWarmthFactor) {
          fireWarmthFactor = falloff * bonus;
        }
      }
    }
    v.isWarmingByFire = fireWarmthFactor > 0.14;

    // 3. Warm clothing bonuses
    const clothingBonus = this.getClothingBonuses();

    // 4. Wetness accumulation & drying (blunted by shelter & alpine poncho!)
    const rain = atmo.rainIntensity || 0;
    if (player.swimming || atmo.isUnderwater) {
      this.wetnessLevel = clamp(this.wetnessLevel + dt * 0.24, 0, 1);
    } else if (rain > 0.08) {
      const rainShelterFactor = isSheltered ? 0.015 : 0.105 * rain * (1 - clothingBonus.rainProtection);
      this.wetnessLevel = clamp(this.wetnessLevel + dt * rainShelterFactor, 0, 1);
    } else {
      const sunDry = !atmo.isNight ? 0.024 + Math.max(0, atmo.sunElevation) * 0.02 : 0.007;
      const windDry = !isSheltered ? atmo.windSpeed * 0.01 : 0;
      this.wetnessLevel = clamp(this.wetnessLevel - dt * (sunDry + windDry), 0, 1);
    }
    if (fireWarmthFactor > 0.1) {
      this.wetnessLevel = clamp(this.wetnessLevel - dt * 0.22 * fireWarmthFactor, 0, 1);
    }
    v.isWet = this.wetnessLevel > 0.22;

    // 5. Unified authoritative alpine temperature computation (matches Title Screen & Field Map 100%!)
    const temp = computeInstantTemperature(atmo, pos.y, {
      isSheltered,
      isWet: this.wetnessLevel,
      fireWarmthFactor,
      torchLit: this.torchLit,
      clothing: clothingBonus,
      swimming: player.swimming,
      wading: player.wading,
      sprinting: player.sprinting,
    });
    const ambientC = temp.ambientC;
    const perceivedC = temp.perceivedC;

    v.ambientTempC = ambientC;
    v.perceivedTempC = perceivedC;

    // 6. Core warmth (0..100) change (enhanced by clothing warmthRetentionC & chillResist!)
    const chillResist = clothingBonus.chillResist;
    if (perceivedC >= 12) {
      const warmRate = v.isWarmingByFire
        ? 7.2 + fireWarmthFactor * 8.8
        : this.torchLit
          ? 2.8
          : isSheltered
            ? 2.1
            : 1.65;
      v.warmth = clamp(v.warmth + dt * warmRate, 0, v.maxWarmth);
    } else if (perceivedC >= 6) {
      const drift = v.isWarmingByFire
        ? 3.8
        : this.torchLit
          ? 0.8
          : isSheltered
            ? 0.6
            : -0.24 * ((12 - perceivedC) / 6) * (1 - chillResist);
      v.warmth = clamp(v.warmth + dt * drift, 0, v.maxWarmth);
    } else {
      // Cold exposure: without warm clothing, rain/night/summit chill the player meaningfully;
      // with deer_cloak + alpine_poncho + fur_wrap, players can brave harsh alpine conditions!
      const coldSeverity = Math.min(2.9, (6 - perceivedC) / 9.5);
      let coolRate = (0.48 + coldSeverity * 1.18) * (1 - chillResist);
      if (atmo.isUnderwater) coolRate += 2.6 * (1 - chillResist * 0.4);
      if (v.isWet) coolRate += 0.72 * this.wetnessLevel * (1 - clothingBonus.rainProtection);
      if (isSheltered) coolRate *= 0.36;
      if (this.torchLit) coolRate *= 0.48;
      if (v.isWarmingByFire) {
        v.warmth = clamp(v.warmth + dt * (4.4 + fireWarmthFactor * 7.8), 0, v.maxWarmth);
      } else {
        v.warmth = clamp(v.warmth - dt * coolRate, 0, v.maxWarmth);
      }
    }

    const wasFreezing = v.freezing;
    v.freezing = v.warmth < 22;
    if (!wasFreezing && v.freezing) {
      this.notify('体温过低 · 正在失温！', 'warning', '尽快点燃营火、制作御寒衣物或进入庇护所取暖');
    }

    // 7. Stamina, Hunger & Thirst
    const sprinting =
      player.sprinting ||
      Boolean(input.primaryHeld && this.inventory.equippedTool === 'bow' && this.inventory.bowDrawAmount > 0.75);
    if (sprinting) {
      const drainMod = (v.freezing ? 1.32 : 1) * (v.hunger < 20 ? 1.25 : 1);
      v.stamina = clamp(v.stamina - dt * 14.5 * drainMod, 0, v.maxStamina);
    } else if (player.swimming) {
      const swimDrain = input.bowDrawHeld ? 2.5 : 3.2;
      v.stamina = clamp(v.stamina - dt * swimDrain, 0, v.maxStamina);
    } else {
      let regen = 17.5;
      if (v.freezing) regen *= 0.45;
      if (v.hunger < 18 || v.thirst < 18) regen *= 0.52;
      if (v.isWarmingByFire) regen *= 1.35;
      if (atmo.isUnderwater) regen = 0;
      v.stamina = clamp(v.stamina + dt * regen, 0, v.maxStamina);
    }

    if (input.bowRelease) {
      v.stamina = clamp(v.stamina - 4.5, 0, v.maxStamina);
    }

    if (!v.exhausted && v.stamina <= 3.5) {
      v.exhausted = true;
    } else if (v.exhausted && v.stamina >= 26) {
      v.exhausted = false;
    }

    let hungerRate = 0.085;
    let thirstRate = 0.115;
    if (sprinting) {
      hungerRate += 0.14;
      thirstRate += 0.21;
    }
    if (v.freezing) {
      hungerRate += 0.09;
    }
    if (v.isWarmingByFire) {
      thirstRate += 0.04;
    }
    v.hunger = clamp(v.hunger - dt * hungerRate, 0, 100);
    v.thirst = clamp(v.thirst - dt * thirstRate, 0, 100);

    // 8. Underwater breath-holding
    v.isUnderwater = atmo.isUnderwater;
    if (v.isUnderwater) {
      v.breath = clamp(v.breath - dt * 3.85, 0, 100);
      if (v.breath <= 0) {
        v.health = clamp(v.health - dt * 10.5, 0, v.maxHealth);
        this.lastActionPulse = { type: 'hit', t: 0.8 };
      }
    } else {
      v.breath = clamp(v.breath + dt * 28.0, 0, 100);
    }

    // 9. Health regeneration & starvation/hypothermia/dehydration damage
    if (v.warmth <= 4) {
      v.health = clamp(v.health - dt * 2.6, 0, v.maxHealth);
    }
    if (v.hunger <= 0) {
      v.health = clamp(v.health - dt * 1.5, 0, v.maxHealth);
    }
    if (v.thirst <= 0) {
      v.health = clamp(v.health - dt * 2.1, 0, v.maxHealth);
    }

    const wellNourished = v.hunger > 42 && v.thirst > 38;
    const warmEnough = v.warmth > 35 || v.isWarmingByFire;
    if (wellNourished && warmEnough && !v.freezing && !v.isUnderwater && v.health < v.maxHealth) {
      const regenRate = v.isWarmingByFire && v.hunger > 65 ? 2.4 : 1.25;
      v.health = clamp(v.health + dt * regenRate, 0, v.maxHealth);
    }

    // 10. Dynamic heart rate (bpm)
    let targetBpm = 64;
    if (v.isWarmingByFire && !v.isUnderwater && !v.freezing) targetBpm -= 5;
    if (sprinting) targetBpm += 44;
    if (v.freezing) targetBpm += 26;
    if (v.health < 40) targetBpm += (40 - v.health) * 0.75;
    if (v.isUnderwater) targetBpm += 28 + Math.max(0, 30 - v.breath) * 1.1;
    v.heartRate = lerp(v.heartRate, clamp(targetBpm, 52, 168), clamp(dt * 2.5, 0, 1));

    void elapsed;
  }

  private checkLandmarkDiscoveries(
    elapsed: number,
    playerPos: Vec3,
    interactPressed: boolean,
    results: ActionResult[]
  ): void {
    if (elapsed < 2.2) return; // Clean opening vista grace

    for (const lm of this.landmarks) {
      if (lm.discovered) continue;

      // Overlook Cairn sits right at spawn (-14, 38) — require moving >= 5m OR pressing [E] near cairn
      // so there is NEVER a face-blocking instant discovery popup on frame 1!
      if (lm.id === 'overlook_cairn') {
        const distToCairn = Math.hypot(playerPos.x - (-18.5), playerPos.z - 35.5);
        const pressedInspect = interactPressed && distToCairn <= 4.2;
        const walkedOutAndExplored =
          this.movedFromSpawn &&
          Math.hypot(playerPos.x - lm.position.x, playerPos.z - lm.position.z) <= lm.radius;
        if (!pressedInspect && !walkedOutAndExplored) {
          continue;
        }
        this.discoverLandmark(lm.id);
        results.push({
          type: 'landmark_discovered',
          targetId: lm.id,
          discoveryPos: { x: -18.5, y: lm.position.y, z: 35.5 },
          position: { x: -18.5, y: lm.position.y, z: 35.5 },
          sound: 'discovery',
          text: lm.name,
          subtext: lm.storyNote,
        });
        continue;
      }

      const dist = Math.hypot(
        playerPos.x - lm.position.x,
        (playerPos.y - lm.position.y) * 0.6,
        playerPos.z - lm.position.z
      );
      if (dist <= lm.radius || (interactPressed && dist <= lm.radius + 3.0)) {
        this.discoverLandmark(lm.id);
        results.push({
          type: 'landmark_discovered',
          targetId: lm.id,
          discoveryPos: { ...lm.position },
          position: { ...lm.position },
          sound: 'discovery',
          text: lm.name,
          subtext: lm.storyNote,
        });
      }
    }
  }

  private handlePlayerActions(
    input: PlayerActionInput,
    player: PlayerTransform,
    lookDir: Vec3,
    trees: TreeInstance[],
    resources: ResourceNode[],
    wildlife: WildlifeEntity[],
    rustCachePos: Vec3,
    retrievableArrows: RetrievableArrowLike[] | undefined,
    results: ActionResult[]
  ): void {
    const cancel = Boolean(input.cancelPressed);
    const place = Boolean(input.placePressed);
    const interact = Boolean(input.interactPressed || input.interact);
    const toggleFire = Boolean(input.toggleFirePressed || input.toggleFire);
    const primary = Boolean(input.primaryPressed || input.primaryAction);

    // 1. Cancel active build placement
    if (cancel && this.inventory.activePlacement) {
      this.cancelPlacement();
      return;
    }

    // 2. Place active structure
    if (this.inventory.activePlacement && place) {
      const terrain = this.terrain;
      if (!terrain) return;
      const preview = this.getStructurePreviewPos(player.position, lookDir, terrain);
      if (!preview.valid) {
        this.notify('此处无法建造', 'warning', '请寻找平坦干燥的空地，避开湖水、陡坡与树木');
        return;
      }
      const placed = this.placeActiveStructure(preview.pos, preview.rotationY);
      if (placed) {
        const sound: ActionSoundId = placed.type === 'campfire' ? 'fire_ignite' : 'build_place';
        results.push({
          type: 'place_structure',
          placedStructure: placed,
          sound,
          position: { x: placed.x, y: placed.y, z: placed.z },
        });
      }
      return;
    }

    if (this.inventory.activePlacement) return;

    // 3. Dedicated [F] Toggle Campfire ignite/extinguish (separate from [E] interact/stoke!)
    // Also supports [F] quick-refill canteen when standing beside Mirrorwater Tarn / mountain creek!
    if (toggleFire) {
      const activeTerrain = this.terrain;
      const target = activeTerrain
        ? this.updateInteractionTarget(
            player.position,
            lookDir,
            trees,
            resources,
            wildlife,
            rustCachePos,
            activeTerrain,
            retrievableArrows
          )
        : null;

      if (target && target.type === 'structure' && target.id !== 'landmark_overlook_cairn') {
        const st = this.structures.find((s) => s.id === target.id);
        if (st && st.type === 'campfire') {
          const wasLit = st.lit;
          if (this.toggleCampfire(st.id)) {
            results.push({
              type: 'toggle_fire',
              targetId: st.id,
              extinguished: wasLit,
              sound: wasLit ? 'fire_stoke' : 'flint_strike',
              spatialSound: wasLit ? undefined : 'fire_ignite',
              fellPos: { x: st.x, y: st.y + 0.3, z: st.z },
              position: { x: st.x, y: st.y, z: st.z },
            });
          }
          return;
        }
      }

      // Fallback nearest campfire within 3.4m
      const nearFire = this.findNearestCampfire(player.position, 3.4);
      if (nearFire) {
        const wasLit = nearFire.lit;
        if (this.toggleCampfire(nearFire.id)) {
          results.push({
            type: 'toggle_fire',
            targetId: nearFire.id,
            extinguished: wasLit,
            sound: wasLit ? 'fire_stoke' : 'flint_strike',
            spatialSound: wasLit ? undefined : 'fire_ignite',
            fellPos: { x: nearFire.x, y: nearFire.y + 0.3, z: nearFire.z },
            position: { x: nearFire.x, y: nearFire.y, z: nearFire.z },
          });
        }
        return;
      }

      // If looking at water & owning canteen, [F] refills canteen cleanly
      if (target && target.type === 'water') {
        const src: 'creek' | 'lake' = target.id === 'creek_water' ? 'creek' : 'lake';
        if (this.refillCanteen(src)) {
          results.push({
            type: 'refill_canteen',
            refillCanteen: true,
            sound: 'drink',
            position: { ...player.position },
          });
        }
        return;
      }
    }

    // 4. Bow release arrow ammo consumption
    if (input.bowRelease && this.inventory.equippedTool === 'bow') {
      if (this.getItemCount('arrow') > 0) {
        this.addItemCount('arrow', -1);
        this.lastActionPulse = { type: 'shoot', t: 1 };
      } else if (this.arrowWarnCooldown <= 0) {
        this.arrowWarnCooldown = 4.0;
        this.notify('箭矢已耗尽', 'warning', '按 [Tab] 制作燧石箭矢×4，或从树干/地面拔回射出的箭');
      }
      return;
    }

    // 5. Interact key [E] (forage, harvest, retrieve arrow, drink/refill, stoke campfire, open crate, inspect cairn)
    if (interact) {
      const activeTerrain = this.terrain;
      const target = activeTerrain
        ? this.updateInteractionTarget(
            player.position,
            lookDir,
            trees,
            resources,
            wildlife,
            rustCachePos,
            activeTerrain,
            retrievableArrows
          )
        : null;

      if (target) {
        // 5a. Retrieve stuck arrow from tree or ground
        if (target.id.startsWith('arrow_pickup_')) {
          const arrowId = target.id.slice('arrow_pickup_'.length);
          const list = retrievableArrows ?? this.retrievableArrowsProvider?.() ?? [];
          const found = list.find((a) => a.id === arrowId && !a.retrieved);
          if (found) {
            found.retrieved = true;
            this.onArrowRetrieveCallback?.(found.arrowId ?? found.id);
            this.addItemCount('arrow', 1);
            this.lastActionPulse = { type: 'gather', t: 1 };
            this.notify('已拔回燧石箭矢', 'success', '箭矢状态良好，已放回箭袋 (+1)');
            results.push({
              type: 'retrieve_arrow',
              retrievedArrowId: arrowId,
              sound: 'wood_snap',
              position: { ...found.pos },
            });
          }
          return;
        }

        // 5b. Inspect Overlook Cairn landmark
        if (target.id === 'landmark_overlook_cairn') {
          const cairn = this.landmarks.find((l) => l.id === 'overlook_cairn');
          if (cairn && this.discoverLandmark('overlook_cairn')) {
            results.push({
              type: 'landmark_discovered',
              targetId: 'overlook_cairn',
              discoveryPos: { x: -18.5, y: cairn.position.y, z: 35.5 },
              position: { x: -18.5, y: cairn.position.y, z: 35.5 },
              sound: 'discovery',
              text: cairn.name,
              subtext: cairn.storyNote,
            });
          }
          return;
        }

        if (target.type === 'rust_cache') {
          if (this.openRustCache(rustCachePos)) {
            results.push({
              type: 'open_rust_cache',
              rustCacheOpened: true,
              discoveryPos: { ...rustCachePos },
              sound: 'ui_open',
              position: { ...rustCachePos },
            });
          }
          return;
        }

        if (target.type === 'wildlife') {
          const w = wildlife.find((e) => e.id === target.id);
          if (w && !w.harvested && w.state === 'dead') {
            w.harvested = true;
            w.state = 'harvested';
            if (w.species === 'bird') {
              this.addItemCount('raw_meat', 2);
              this.lastActionPulse = { type: 'gather', t: 1 };
              this.notify('已拾取山鸟猎物', 'success', '获得生兽肉×2 · 可在营火旁烤制');
            } else {
              // Deer drops raw_meat ×3 + deer_hide ×2 (for warm alpine clothing!) + herb ×1
              this.addItemCount('raw_meat', 3);
              this.addItemCount('deer_hide', 2);
              this.addItemCount('herb', 1);
              this.lastActionPulse = { type: 'gather', t: 1 };
              this.notify('已剥取林鹿猎物', 'success', '获得生兽肉×3 · 鹿皮×2 · 雾岭草药×1（可缝制御寒衣物）');
            }
            results.push({
              type: 'harvest_wildlife',
              harvestWildlifeId: w.id,
              sound: 'forage',
              position: { x: w.x, y: w.y, z: w.z },
            });
          }
          return;
        }

        if (target.type === 'structure') {
          const st = this.structures.find((s) => s.id === target.id);
          if (st) {
            if (st.type === 'campfire') {
              // [E] ALWAYS stokes/adds fuel when lit, or lights if unlit with fuel (never accidentally extinguishes!)
              const wasLit = st.lit;
              const hadFuel = st.fuel > 0.04;
              if (!wasLit && hadFuel) {
                if (this.toggleCampfire(st.id)) {
                  results.push({
                    type: 'toggle_fire',
                    targetId: st.id,
                    extinguished: false,
                    sound: 'flint_strike',
                    spatialSound: 'fire_ignite',
                    fellPos: { x: st.x, y: st.y + 0.3, z: st.z },
                    position: { x: st.x, y: st.y, z: st.z },
                  });
                }
              } else {
                if (this.stokeCampfire(st.id)) {
                  results.push({
                    type: 'stoke_fire',
                    targetId: st.id,
                    sound: 'fire_stoke',
                    position: { x: st.x, y: st.y, z: st.z },
                  });
                }
              }
            } else if (st.type === 'shelter') {
              this.vitals.warmth = clamp(this.vitals.warmth + 5, 0, this.vitals.maxWarmth);
              this.vitals.stamina = clamp(this.vitals.stamina + 14, 0, this.vitals.maxStamina);
              this.notify('在木棚下稍作休整', 'info', '体温 +5 · 体力 +14');
            } else if (st.type === 'cairn') {
              this.notify('石垒路标 · 雾岭印记', 'info', '循山径望远方雪峰，你已记下此处方位');
            }
          }
          return;
        }

        if (target.type === 'resource') {
          const node = resources.find((r) => r.id === target.id);
          if (node && !node.collected) {
            this.collectResourceNode(node, player.position, results);
          }
          return;
        }

        if (target.type === 'water') {
          const src: 'creek' | 'lake' = target.id === 'creek_water' ? 'creek' : 'lake';
          if (this.drinkFromWater(src)) {
            results.push({
              type: 'drink_water',
              refillCanteen: this.getItemCount('canteen') > 0,
              sound: 'drink',
              position: { ...player.position },
            });
          }
          return;
        }

        if (target.type === 'tree') {
          if (this.getItemCount('axe') > 0 && this.inventory.equippedTool !== 'axe') {
            this.equipTool('axe');
          }
          return;
        }
      }

      // Fallback: stoke nearest campfire if very close
      const closeFire = this.findNearestCampfire(player.position, 2.8);
      if (closeFire) {
        if (this.stokeCampfire(closeFire.id)) {
          results.push({
            type: 'stoke_fire',
            targetId: closeFire.id,
            sound: 'fire_stoke',
            position: { x: closeFire.x, y: closeFire.y, z: closeFire.z },
          });
        }
      }
      return;
    }

    // 6. Primary click action (axe chopping / canteen drink & refill / torch ignite nearby campfire)
    if (primary && this.actionCooldown <= 0) {
      if (this.inventory.equippedTool === 'axe' && this.getItemCount('axe') > 0) {
        const look = this.normalize(lookDir);
        const hitDir = this.normalize({ x: look.x, y: 0, z: look.z });
        const targetTree = this.findChoppableTree(player.position, hitDir, trees);
        if (targetTree) {
          this.actionCooldown = 0.44;
          this.vitals.stamina = clamp(this.vitals.stamina - 9.5, 0, this.vitals.maxStamina);
          this.lastActionPulse = { type: 'chop', t: 1 };

          const prevHits = this.treeChopHits.get(targetTree.id) || 0;
          const nextHits = prevHits + 1;
          this.treeChopHits.set(targetTree.id, nextHits);

          const hitDmg = targetTree.maxHealth / 3;
          targetTree.health = Math.max(0, targetTree.health - hitDmg);
          const hitPos: Vec3 = { x: targetTree.x, y: targetTree.y + 1.15, z: targetTree.z };

          if (nextHits >= 3 || targetTree.health <= 0.001) {
            targetTree.health = 0;
            targetTree.fallDirX = hitDir.x;
            targetTree.fallDirZ = hitDir.z;
            this.treeChopHits.delete(targetTree.id);
            this.pendingTimberDrops.push({
              treeId: targetTree.id,
              x: targetTree.x,
              y: targetTree.y,
              z: targetTree.z,
              species: targetTree.species,
              timer: 2.35,
              granted: false,
            });
            this.notify(`${treeSpeciesName(targetTree.species)}正在倾倒！`, 'info', '即将收获原木与枯枝');
          } else if (nextHits === 2) {
            this.notify('树干发出断裂呻吟！', 'info', '再补一斧即可放倒冷杉');
          }

          results.push({
            type: 'chop_tree',
            chopTreeId: targetTree.id,
            chopDir: hitDir,
            sound: 'chop_wood',
            volume: nextHits >= 2 ? 0.85 : 0.7,
            position: hitPos,
            direction: hitDir,
          });
        }
      } else if (this.inventory.equippedTool === 'canteen') {
        if (this.canteenCharges > 0) {
          this.actionCooldown = 0.6;
          if (this.consumeItem('canteen')) {
            results.push({
              type: 'drink_water',
              sound: 'drink',
              position: { ...player.position },
            });
          }
        } else if (this.terrain) {
          const waterHit = this.detectNearbyWaterSource(player.position, this.normalize(lookDir), this.terrain);
          if (waterHit.nearWater) {
            this.actionCooldown = 0.6;
            this.refillCanteen(waterHit.source);
            results.push({
              type: 'refill_canteen',
              refillCanteen: true,
              sound: 'drink',
              position: { ...player.position },
            });
          } else {
            this.actionCooldown = 1.0;
            this.notify('水壶已空', 'warning', '前往镜水冰湖或山溪按 [E] 装满水壶');
          }
        }
      } else if (this.inventory.equippedTool === 'torch' && this.torchLit) {
        const nearbyUnlitFire = this.structures.find(
          (s) =>
            s.type === 'campfire' &&
            !s.lit &&
            s.fuel > 0.04 &&
            Math.hypot(s.x - player.position.x, s.z - player.position.z) < 3.0
        );
        if (nearbyUnlitFire) {
          this.actionCooldown = 0.5;
          this.toggleCampfire(nearbyUnlitFire.id);
          results.push({
            type: 'toggle_fire',
            targetId: nearbyUnlitFire.id,
            extinguished: false,
            sound: 'fire_ignite',
            position: { x: nearbyUnlitFire.x, y: nearbyUnlitFire.y, z: nearbyUnlitFire.z },
          });
        }
      }
    }
  }

  private detectNearbyWaterSource(
    playerPos: Vec3,
    look: Vec3,
    terrain: ITerrainSystem
  ): { nearWater: boolean; source: 'lake' | 'creek'; checkX: number; checkZ: number; surfaceY: number } {
    const checkX = playerPos.x + look.x * 1.8;
    const checkZ = playerPos.z + look.z * 1.8;
    const groundY = terrain.getHeight(playerPos.x, playerPos.z);
    const waterLevel = terrain.getWaterLevelAt(playerPos.x, playerPos.z);
    const waterDepth = terrain.getWaterDepth(playerPos.x, playerPos.z);
    const lakeDist = terrain.getLakeDistance(playerPos.x, playerPos.z);

    const lakeNear =
      waterDepth > 0.05 ||
      (Number.isFinite(waterLevel) && waterLevel > -50 && playerPos.y - waterLevel < 1.9) ||
      lakeDist < 3.4;

    // Also detect the winding mountain creek!
    const terrainExt = terrain as ITerrainSystem & {
      getCreekDistance?: (x: number, z: number) => number;
      getCreekWaterHeight?: (t: number) => number;
    };
    const creekDist =
      typeof terrainExt.getCreekDistance === 'function'
        ? Math.min(
            terrainExt.getCreekDistance(playerPos.x, playerPos.z),
            terrainExt.getCreekDistance(checkX, checkZ)
          )
        : 999;
    const creekNear =
      creekDist < 3.0 &&
      (waterDepth > 0.03 ||
        (Number.isFinite(waterLevel) && waterLevel > -50 && playerPos.y - waterLevel < 2.1));

    const aheadDepth = terrain.getWaterDepth(checkX, checkZ);
    const aheadLvl = terrain.getWaterLevelAt(checkX, checkZ);
    const aheadGround = terrain.getHeight(checkX, checkZ);
    const facingWater =
      aheadDepth > 0.04 ||
      (Number.isFinite(aheadLvl) && aheadLvl > -50 && aheadGround < aheadLvl + 0.3) ||
      waterDepth > 0.1 ||
      look.y < -0.12;

    if (creekNear && (!lakeNear || creekDist < lakeDist)) {
      return {
        nearWater: facingWater || waterDepth > 0.08,
        source: 'creek',
        checkX,
        checkZ,
        surfaceY: Number.isFinite(waterLevel) && waterLevel > -50 ? waterLevel : groundY + 0.2,
      };
    }

    if (lakeNear && facingWater) {
      return {
        nearWater: true,
        source: 'lake',
        checkX,
        checkZ,
        surfaceY: Number.isFinite(aheadLvl) && aheadLvl > -50 ? aheadLvl : WORLD_CONFIG.LAKE_LEVEL,
      };
    }

    return {
      nearWater: false,
      source: 'lake',
      checkX,
      checkZ,
      surfaceY: WORLD_CONFIG.LAKE_LEVEL,
    };
  }

  private findNearestCampfire(pos: Vec3, maxDist: number): PlacedStructure | null {
    let best: PlacedStructure | null = null;
    let bestD = maxDist;
    for (const s of this.structures) {
      if (s.type !== 'campfire') continue;
      const d = Math.hypot(s.x - pos.x, s.y - pos.y, s.z - pos.z);
      if (d <= bestD) {
        bestD = d;
        best = s;
      }
    }
    return best;
  }

  private collectResourceNode(node: ResourceNode, playerPos: Vec3, results: ActionResult[]): void {
    node.collected = true;
    node.respawnTimer = 170 + Math.random() * 80;
    this.lastActionPulse = { type: 'gather', t: 1 };

    // Slightly more generous early gathering near the trailhead!
    const nearTrailhead = Math.hypot(node.x - playerPos.x, node.z - playerPos.z) < 45;

    let sound: ActionSoundId = 'forage';
    let subtext = '';

    switch (node.kind) {
      case 'branch': {
        const qty = nearTrailhead ? 3 : 2;
        this.addItemCount('stick', qty);
        sound = 'wood_snap';
        subtext = `获得枯枝×${qty}`;
        break;
      }
      case 'driftwood': {
        const woodQty = 2;
        const stickQty = 1;
        this.addItemCount('wood', woodQty);
        this.addItemCount('stick', stickQty);
        sound = 'wood_snap';
        subtext = `获得原木×${woodQty} · 枯枝×${stickQty}`;
        break;
      }
      case 'stone': {
        const stoneQty = nearTrailhead ? 2 : 2;
        this.addItemCount('stone', stoneQty);
        const flintChance = nearTrailhead ? 0.42 : 0.28;
        const gotFlint = Math.random() < flintChance;
        if (gotFlint) {
          this.addItemCount('flint', 1);
        }
        sound = 'stone_pickup';
        subtext = gotFlint ? `获得溪石×${stoneQty} · 燧石×1` : `获得溪石×${stoneQty}`;
        break;
      }
      case 'berry_bush': {
        const qty = Math.max(3, Math.min(4, node.amount || 3));
        this.addItemCount('berry', qty);
        sound = 'forage';
        subtext = `获得高山越橘×${qty}`;
        break;
      }
      case 'mushroom': {
        const qty = Math.max(2, Math.min(3, node.amount || 2));
        this.addItemCount('mushroom', qty);
        sound = 'forage';
        subtext = `获得松茸菌菇×${qty}`;
        break;
      }
      case 'herb': {
        const qty = Math.max(2, Math.min(3, node.amount || 2));
        this.addItemCount('herb', qty);
        sound = 'forage';
        subtext = `获得雾岭草药×${qty}`;
        break;
      }
      case 'rust_cache':
        break;
    }

    const desc = this.describeResourceNode(node);
    this.notify(`采集了${desc.label}`, 'success', subtext);
    results.push({
      type: 'collect_resource',
      collectResourceId: node.id,
      sound,
      position: { x: node.x, y: node.y + 0.25, z: node.z },
    });
  }

  private findChoppableTree(
    playerPos: Vec3,
    hitDir: Vec3,
    trees: TreeInstance[]
  ): TreeInstance | null {
    let best: TreeInstance | null = null;
    let bestScore = -Infinity;
    const maxReach = 3.65;

    for (const t of trees) {
      if (t.state !== 'standing' || t.health <= 0.001 || !t.isChoppable) continue;
      const dx = t.x - playerPos.x;
      const dz = t.z - playerPos.z;
      const dist = Math.hypot(dx, dz);
      if (dist > maxReach) continue;
      const nx = dist > 1e-4 ? dx / dist : hitDir.x;
      const nz = dist > 1e-4 ? dz / dist : hitDir.z;
      const dot = nx * hitDir.x + nz * hitDir.z;
      if (dist > 1.35 && dot < 0.45) continue;
      const score = dot * 2.0 - dist * 0.5;
      if (score > bestScore) {
        bestScore = score;
        best = t;
      }
    }
    return best;
  }

  private describeResourceNode(node: ResourceNode): {
    label: string;
    sublabel: string;
    hint: string;
  } {
    switch (node.kind) {
      case 'branch':
        return { label: '林间枯枝', sublabel: '干燥引火与制作材料', hint: '[E] 拾取枯枝' };
      case 'driftwood':
        return { label: '湖滨浮木', sublabel: '水流冲刷的干燥木材', hint: '[E] 收集浮木 (原木×2+枯枝)' };
      case 'stone':
        return { label: '山径溪石', sublabel: '坚硬石块，近山径常见燧石', hint: '[E] 拾取溪石' };
      case 'berry_bush':
        return { label: '高山越橘丛', sublabel: '可充饥解渴的野生浆果', hint: '[E] 采摘越橘' };
      case 'mushroom':
        return { label: '野生菌菇', sublabel: '林下鲜嫩菌菇', hint: '[E] 采集菌菇' };
      case 'herb':
        return { label: '雾岭草药', sublabel: '疗愈伤痛、鞣皮与制防雨斗篷良药', hint: '[E] 采挖草药' };
      case 'rust_cache':
        return { label: '锈蚀测绘箱', sublabel: '荒野遗留物资', hint: '[E] 撬开补给箱' };
    }
  }

  private collectHeatSources(): HeatSource[] {
    const sources: HeatSource[] = [];
    for (const s of this.structures) {
      if (s.type === 'campfire' && s.lit && s.fuel > 0) {
        sources.push({
          x: s.x,
          y: s.y,
          z: s.z,
          radius: s.warmthRadius,
          output: s.heatOutput,
          isFire: true,
        });
      } else if (s.type === 'shelter') {
        sources.push({
          x: s.x,
          y: s.y,
          z: s.z,
          radius: s.warmthRadius,
          output: s.heatOutput,
          isFire: false,
        });
      }
    }
    if (this.summitBeaconLit) {
      sources.push({
        x: this.lastSummitPos.x,
        y: this.lastSummitPos.y,
        z: this.lastSummitPos.z,
        radius: 12.0,
        output: 1.15,
        isFire: true,
      });
    }
    return sources;
  }

  private isInsideShelterVolume(pos: Vec3, shelter: PlacedStructure): boolean {
    if (Math.abs(pos.y - shelter.y) > 2.5) return false;
    const dx = pos.x - shelter.x;
    const dz = pos.z - shelter.z;
    const cosR = Math.cos(shelter.rotationY);
    const sinR = Math.sin(shelter.rotationY);
    const lx = dx * cosR - dz * sinR;
    const lz = dx * sinR + dz * cosR;
    return Math.abs(lx) <= 1.32 && Math.abs(lz) <= 1.45;
  }

  private checkSummitSignalFire(x: number, y: number, z: number): void {
    if (this.summitBeaconLit) return;
    const summit = this.landmarks.find((l) => l.id === 'frostspire_summit');
    const sp = summit ? summit.position : this.lastSummitPos;
    const dist = Math.hypot(x - sp.x, z - sp.z);
    if (dist < 13.5 && y > 21) {
      this.summitBeaconLit = true;
      this.discoverLandmark('frostspire_summit');
      this.vitals.warmth = this.vitals.maxWarmth;
      this.vitals.health = clamp(this.vitals.health + 40, 0, this.vitals.maxHealth);
      this.vitals.stamina = this.vitals.maxStamina;

      // Epic celebration: calms storms & opens golden sky break!
      this.currentFrontWeather = 'clear';
      this.suggestedWeather = 'clear';
      this.weatherFrontBlend = 0;
      this.frontTargetIntensity = 0.12;
      this.weatherFrontTimer = 210;

      this.notify(
        '霜顶烽火已点燃 · 山谷守望者',
        'discovery',
        '冲天烈焰刺破群山，雷暴平息、金色天光倾泻而下，整座雾岭山谷都将看见你的光芒！'
      );
      this.pendingSummitGlowPos = { x: sp.x, y: sp.y + 1.0, z: sp.z };
      void z;
    }
  }

  private normalize(v: Vec3): Vec3 {
    const len = Math.hypot(v.x, v.y, v.z) || 1;
    return { x: v.x / len, y: v.y / len, z: v.z / len };
  }

  private dotDir(dx: number, dy: number, dz: number, look: Vec3): number {
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-5) return 1;
    return (dx * look.x + dy * look.y + dz * look.z) / len;
  }

  private segmentPointDistSq(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    px: number,
    py: number,
    pz: number
  ): number {
    const vx = x1 - x0;
    const vy = y1 - y0;
    const vz = z1 - z0;
    const lenSq = vx * vx + vy * vy + vz * vz;
    let t = 0;
    if (lenSq > 1e-6) {
      t = clamp(((px - x0) * vx + (py - y0) * vy + (pz - z0) * vz) / lenSq, 0, 1);
    }
    const dx = x0 + vx * t - px;
    const dy = y0 + vy * t - py;
    const dz = z0 + vz * t - pz;
    return dx * dx + dy * dy + dz * dz;
  }
}
