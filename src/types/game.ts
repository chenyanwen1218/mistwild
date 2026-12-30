export type WeatherType = 'clear' | 'misty' | 'overcast' | 'rain' | 'storm' | 'snow';
export type TimeOfDayPreset = 'dawn' | 'morning' | 'noon' | 'golden_hour' | 'dusk' | 'night';
export type QualityPreset = 'ultra' | 'high' | 'balanced';
export type SurfaceType = 'grass' | 'forest' | 'gravel' | 'rock' | 'snow' | 'water' | 'wood';
export type ToolSlot = 'hands' | 'axe' | 'bow' | 'torch' | 'canteen';
export type StructureType = 'campfire' | 'shelter' | 'cairn';

export type ItemId =
  | 'wood'
  | 'stick'
  | 'stone'
  | 'flint'
  | 'berry'
  | 'mushroom'
  | 'herb'
  | 'raw_meat'
  | 'cooked_meat'
  | 'raw_fish'
  | 'cooked_fish'
  | 'axe'
  | 'bow'
  | 'arrow'
  | 'torch'
  | 'canteen'
  | 'boiled_water'
  | 'deer_hide'
  | 'deer_cloak'
  | 'alpine_poncho'
  | 'fur_wrap';

export type RecipeId =
  | 'axe'
  | 'arrows'
  | 'torch'
  | 'canteen'
  | 'campfire'
  | 'shelter'
  | 'cairn'
  | 'boiled_water'
  | 'cook_meat'
  | 'cook_fish'
  | 'herb_poultice'
  | 'deer_cloak'
  | 'alpine_poncho'
  | 'fur_wrap';

export type ActionSoundId =
  | 'chop_wood'
  | 'tree_fall'
  | 'wood_snap'
  | 'stone_pickup'
  | 'forage'
  | 'drink'
  | 'eat'
  | 'bow_draw'
  | 'bow_shoot'
  | 'arrow_hit'
  | 'flint_strike'
  | 'fire_ignite'
  | 'fire_stoke'
  | 'craft'
  | 'build_place'
  | 'splash'
  | 'jump_land'
  | 'hurt'
  | 'bird_startle'
  | 'deer_step'
  | 'discovery'
  | 'ui_click'
  | 'ui_open'
  | 'ui_close';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface BiomeWeights {
  forest: number;
  grass: number;
  rock: number;
  gravel: number;
  snow: number;
}

export interface AtmosphereState {
  timeOfDay: number; // 0..24
  dayCount: number;
  weather: WeatherType;
  weatherIntensity: number; // 0..1
  wetness: number; // 0..1 ground/surface wetness
  windSpeed: number; // 0..1
  windDirX: number;
  windDirZ: number;
  sunElevation: number; // radians above horizon
  sunAzimuth: number;
  sunDirection: Vec3;
  sunColor: [number, number, number];
  sunIntensity: number;
  ambientColor: [number, number, number];
  fogColor: [number, number, number];
  fogDensity: number;
  rainIntensity: number; // 0..1
  cloudCover: number; // 0..1
  isNight: boolean;
  isUnderwater: boolean;
}

export interface GameSettings {
  quality: QualityPreset;
  fov: number;
  mouseSensitivity: number;
  masterVolume: number;
  ambientVolume: number;
  sfxVolume: number;
  shadowsEnabled: boolean;
  godRaysEnabled: boolean;
  ssaoEnabled: boolean;
  waterReflections: boolean;
  cameraBob: boolean;
  timeSpeed: number; // multiplier, 1 = ~15 min full day
  showFps: boolean;
  dynamicWeather: boolean;
}

export interface LandmarkInfo {
  id: string;
  name: string;
  englishName: string;
  description: string;
  storyNote: string;
  position: Vec3;
  radius: number;
  discovered: boolean;
}

export interface TreeInstance {
  id: string;
  x: number;
  y: number;
  z: number;
  scale: number;
  rotationY: number;
  species: 'spruce' | 'pine' | 'fir' | 'snag';
  radius: number;
  height: number;
  health: number;
  maxHealth: number;
  isChoppable: boolean;
  state: 'standing' | 'falling' | 'felled';
  fallAngle: number;
  fallDirX: number;
  fallDirZ: number;
  fallProgress: number;
}

export type ResourceKind =
  | 'branch'
  | 'stone'
  | 'berry_bush'
  | 'mushroom'
  | 'herb'
  | 'driftwood'
  | 'rust_cache';

export interface ResourceNode {
  id: string;
  kind: ResourceKind;
  x: number;
  y: number;
  z: number;
  amount: number;
  collected: boolean;
  respawnTimer: number;
}

export interface PlacedStructure {
  id: string;
  type: StructureType;
  x: number;
  y: number;
  z: number;
  rotationY: number;
  fuel: number; // 0..1 for campfire
  lit: boolean;
  warmthRadius: number;
  heatOutput: number; // 0..1
}

export interface WildlifeEntity {
  id: string;
  species: 'deer' | 'bird' | 'fish';
  x: number;
  y: number;
  z: number;
  rotationY: number;
  state: 'grazing' | 'alert' | 'fleeing' | 'wandering' | 'soaring' | 'dead' | 'harvested';
  health: number;
  maxHealth: number;
  velocityX: number;
  velocityZ: number;
  animPhase: number;
  harvested: boolean;
}

export interface SurvivalVitals {
  health: number;
  maxHealth: number;
  stamina: number;
  maxStamina: number;
  warmth: number; // 0..100
  maxWarmth: number;
  ambientTempC: number;
  perceivedTempC: number;
  isWarmingByFire: boolean;
  isSheltered: boolean;
  isWet: boolean;
  isUnderwater: boolean;
  breath: number; // 0..100
  hunger: number; // 0..100 (100 = full)
  thirst: number; // 0..100 (100 = hydrated)
  heartRate: number;
  exhausted: boolean;
  freezing: boolean;
}

export interface InventoryState {
  items: Record<ItemId, number>;
  equippedTool: ToolSlot;
  bowDrawAmount: number; // 0..1
  activePlacement: StructureType | null;
}

export interface InteractionTarget {
  type: 'resource' | 'tree' | 'structure' | 'wildlife' | 'water' | 'rust_cache';
  id: string;
  label: string;
  sublabel?: string;
  actionHint: string;
  secondaryHint?: string;
  progress?: number;
  distance: number;
}

export interface NotificationMessage {
  id: number;
  text: string;
  subtext?: string;
  kind: 'info' | 'success' | 'warning' | 'discovery';
  timestamp: number;
}

export interface RecipeDefinition {
  id: RecipeId;
  name: string;
  description: string;
  category: 'tool' | 'build' | 'survival' | 'cooking';
  costs: Partial<Record<ItemId, number>>;
  outputItem?: ItemId;
  outputCount?: number;
  requiresNearbyFire?: boolean;
  createsStructure?: StructureType;
}

export interface ItemDefinition {
  id: ItemId;
  name: string;
  description: string;
  category: 'resource' | 'food' | 'tool' | 'material';
  edible?: { hunger: number; thirst?: number; health?: number; warmth?: number };
  equippable?: ToolSlot;
}

export interface PhotoModeState {
  active: boolean;
  fov: number;
  timeOverride: number | null;
  letterbox: boolean;
  hideHud: boolean;
  exposureBias: number;
}

export interface PerformanceMetrics {
  fps: number;
  frameTimeMs: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  pixelRatio: number;
  quality: QualityPreset;
}

export interface PlayerTransform {
  position: Vec3;
  velocity: Vec3;
  yaw: number;
  pitch: number;
  speed: number;
  grounded: boolean;
  crouching: boolean;
  sprinting: boolean;
  swimming: boolean;
  wading: boolean;
  bobPhase: number;
  landingImpact: number;
  lean: number;
  inShelter: boolean;
}

export interface GameSnapshot {
  screen: 'loading' | 'title' | 'playing' | 'paused' | 'crafting' | 'map' | 'dead';
  loadingProgress: number; // 0..1
  loadingStatus: string;
  pointerLocked: boolean;
  hasInteracted?: boolean;
  hudHidden?: boolean;
  damageFlash?: number;
  canteenCharges?: number;
  canteenRawCharges?: number;
  warmthGear?: string[];
  clothing?: Record<string, boolean>;
  colorGrade?: number;
  hasSaveData?: boolean;
  saveSummary?: string;
  summitBeaconLit?: boolean;
  vitals: SurvivalVitals;
  inventory: InventoryState;
  player: PlayerTransform;
  atmosphere: AtmosphereState;
  interaction: InteractionTarget | null;
  landmarks: LandmarkInfo[];
  notifications: NotificationMessage[];
  discoveredCount: number;
  craftedStructuresCount: number;
  daysSurvived: number;
  recipes: RecipeDefinition[];
  itemDefs: Record<ItemId, ItemDefinition>;
  settings: GameSettings;
  photoMode: PhotoModeState;
  metrics: PerformanceMetrics;
  shelterPreviewValid: boolean;
  nearestFireDistance: number;
  nearestFireLit: boolean;
  lastActionPulse: { type: 'chop' | 'gather' | 'craft' | 'hit' | 'shoot' | 'ignite' | 'eat'; t: number } | null;
}

export interface AudioFrameState {
  playerPos: Vec3;
  forward: Vec3;
  atmosphere: AtmosphereState;
  isMoving: boolean;
  isSprinting: boolean;
  isSwimming: boolean;
  isSheltered: boolean;
  lakeDistance: number;
  creekDistance: number;
  campfires: Array<{ x: number; y: number; z: number; lit: boolean; fuel: number }>;
  warmth: number;
  stamina: number;
  health: number;
  underwater: boolean;
}

export const WORLD_CONFIG = {
  SIZE: 440,
  HALF_SIZE: 220,
  LAKE_CENTER: { x: 26, z: -18 },
  LAKE_RADIUS_X: 44,
  LAKE_RADIUS_Z: 34,
  LAKE_LEVEL: 0.0,
  CREEK_START: { x: -28, z: -118 },
  CREEK_END: { x: 2, z: -38 },
  SPAWN_POS: { x: -14, z: 38 },
  SPAWN_YAW: -0.35,
} as const;

export const DEFAULT_LANDMARKS: LandmarkInfo[] = [
  {
    id: 'overlook_cairn',
    name: '望湖石垒',
    englishName: 'Trailhead Overlook Cairn',
    description: '南坡林缘的一座古老石垒，静望整片冰蚀湖与北侧雪峰。',
    storyNote: '石缝中塞着一块风化的桦木牌：“听松风辨方向，循溪水可求生。”',
    position: { x: -14, y: 6.5, z: 36 },
    radius: 14,
    discovered: false,
  },
  {
    id: 'mirrorwater_tarn',
    name: '镜水冰湖',
    englishName: 'Mirrorwater Tarn',
    description: '冰川融水汇聚而成的高山湖泊，清澈见底，冷冽刺骨却蕴藏生机。',
    storyNote: '湖底横卧着数根数百年前倾倒的古松，游鱼在清澈的折射光斑间穿梭。',
    position: { x: 4.5, y: 1.4, z: 16.5 },
    radius: 18,
    discovered: false,
  },
  {
    id: 'surveyor_ruin',
    name: '荒废测绘营地',
    englishName: 'Abandoned Surveyor Camp',
    description: '一处被松针与苔藓吞噬的旧测绘营地，半塌的木架上仍挂着生锈的铁壶。',
    storyNote: '营地日志残页：“十月十七，雾锁山谷，猎鹿群常于清晨至东岸饮水。若你迷路，生火能带来温度与方向。”',
    position: { x: 34, y: 3.5, z: -38 },
    radius: 15,
    discovered: false,
  },
  {
    id: 'standing_stones',
    name: '苔痕石环',
    englishName: 'Ancient Standing Stones',
    description: '西谷冷杉深处矗立的环形巨石，风声穿过石隙时发出低沉的共鸣。',
    storyNote: '石环腹地常年生长着罕见的药用草药与肥美菌菇，空气中弥漫着湿润的松香。',
    position: { x: -58, y: 9.5, z: -20 },
    radius: 15,
    discovered: false,
  },
  {
    id: 'frostspire_summit',
    name: '霜顶主峰',
    englishName: 'Frostspire Summit',
    description: '山谷西北侧的花岗岩雪脊，登顶可俯瞰整片雾岭荒野的晨昏变幻。',
    storyNote: '峰顶残存的烽火石台，曾是最古老的归途路标。在此点燃烽火，整座山谷都将看见你的光芒。',
    position: { x: -64, y: 34.0, z: -78 },
    radius: 18,
    discovered: false,
  },
];

export const DEFAULT_SETTINGS: GameSettings = {
  quality: 'high',
  fov: 68,
  mouseSensitivity: 1.0,
  masterVolume: 0.85,
  ambientVolume: 0.78,
  sfxVolume: 0.88,
  shadowsEnabled: true,
  godRaysEnabled: true,
  ssaoEnabled: true,
  waterReflections: true,
  cameraBob: true,
  timeSpeed: 1.0,
  showFps: false,
  dynamicWeather: true,
};

export const TIME_PRESET_HOURS: Record<TimeOfDayPreset, number> = {
  dawn: 6.1,
  morning: 8.8,
  noon: 12.5,
  golden_hour: 17.4,
  dusk: 19.1,
  night: 22.6,
};

export interface MovementInput {
  forward: number;
  right: number;
  jump: boolean;
  sprint: boolean;
  crouch: boolean;
}

export interface PlayerActionInput {
  interactPressed: boolean;
  toggleFirePressed?: boolean;
  primaryPressed: boolean;
  primaryHeld: boolean;
  bowDrawHeld: boolean;
  bowRelease: boolean;
  placePressed: boolean;
  rotatePressed?: boolean;
  cancelPressed: boolean;
}

export interface IUICallbacks {
  onStartGame: () => void;
  onContinueSave?: () => void;
  onResumeGame: () => void;
  onPauseGame?: () => void;
  onReturnToTitle?: () => void;
  onOpenCrafting: () => void;
  onCloseCrafting: () => void;
  onToggleMap: () => void;
  onCraftRecipe: (recipeId: RecipeId) => void;
  onEquipTool: (slot: ToolSlot) => void;
  onConsumeItem: (itemId: ItemId) => void;
  onCancelPlacement: () => void;
  onSetWeather: (weather: WeatherType) => void;
  onSetTimeOfDay: (hours: number) => void;
  onApplySettings: (settings: Partial<GameSettings>) => void;
  onUpdatePhotoMode: (patch: Partial<PhotoModeState>) => void;
  onSetColorGrade?: (grade: number) => void;
  onCapturePhoto: () => void;
  onClosePhotoMode: () => void;
  onResetGame: () => void;
}
