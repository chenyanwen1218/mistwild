import type {
  ItemDefinition,
  ItemId,
  RecipeDefinition,
  RecipeId,
  StructureType,
  ToolSlot,
} from '../types/game';

export type ClothingItemId = 'deer_cloak' | 'alpine_poncho' | 'fur_wrap';
export type ExtraItemId = 'deer_hide' | ClothingItemId;
export type CoreItemId = Exclude<ItemId, ExtraItemId>;
export type ExtraRecipeId = ClothingItemId | 'bow';
export type AnyItemId = ItemId | ExtraItemId;
export type AnyRecipeId = RecipeId | ExtraRecipeId;

export interface ClothingBonus {
  /** Effective ambient warmth retention in °C added to perceived comfort */
  warmthRetentionC: number;
  /** Rain wetness reduction factor (0..0.85) */
  rainProtection: number;
  /** Wind chill reduction factor (0..0.8) */
  windResist: number;
  /** Passive cold-drain reduction factor (0..0.55) */
  chillResist: number;
}

export interface ExtendedItemDefinition {
  id: AnyItemId;
  name: string;
  description: string;
  category: 'resource' | 'food' | 'tool' | 'material' | 'clothing';
  edible?: { hunger: number; thirst?: number; health?: number; warmth?: number };
  equippable?: ToolSlot;
  wearable?: boolean;
  clothing?: ClothingBonus;
}

export interface ExtendedRecipeDefinition {
  id: AnyRecipeId;
  name: string;
  description: string;
  category: 'tool' | 'build' | 'survival' | 'cooking';
  costs: Partial<Record<AnyItemId, number>>;
  outputItem?: AnyItemId;
  outputCount?: number;
  requiresNearbyFire?: boolean;
  createsStructure?: StructureType;
  isClothing?: boolean;
}

export const CLOTHING_IDS: readonly ClothingItemId[] = ['deer_cloak', 'alpine_poncho', 'fur_wrap'] as const;

export const CLOTHING_BONUSES: Record<ClothingItemId, ClothingBonus> = {
  deer_cloak: {
    warmthRetentionC: 4.8,
    rainProtection: 0.25,
    windResist: 0.42,
    chillResist: 0.24,
  },
  alpine_poncho: {
    warmthRetentionC: 2.2,
    rainProtection: 0.68,
    windResist: 0.35,
    chillResist: 0.22,
  },
  fur_wrap: {
    warmthRetentionC: 3.0,
    rainProtection: 0.15,
    windResist: 0.32,
    chillResist: 0.28,
  },
};

/**
 * Canonical, truthful display metadata for warm alpine clothing so UI & notifications NEVER exaggerate bonuses!
 */
export const CLOTHING_DISPLAY_META: Record<
  ClothingItemId,
  {
    name: string;
    shortName: string;
    warmthC: number;
    rainPct: number;
    windPct: number;
    bonusSummary: string;
  }
> = {
  deer_cloak: {
    name: '鹿皮披肩',
    shortName: '鹿皮披肩',
    warmthC: 4.8,
    rainPct: 25,
    windPct: 42,
    bonusSummary: '+4.8°C 保暖 · 42% 防风抗寒',
  },
  alpine_poncho: {
    name: '防雨斗篷',
    shortName: '防雨斗篷',
    warmthC: 2.2,
    rainPct: 68,
    windPct: 35,
    bonusSummary: '68% 防雨隔湿 · +2.2°C 保暖',
  },
  fur_wrap: {
    name: '皮草护腕',
    shortName: '皮草护腕',
    warmthC: 3.0,
    rainPct: 15,
    windPct: 32,
    bonusSummary: '+3.0°C 保暖 · 32% 抗风寒',
  },
};

export const CORE_ITEM_DEFINITIONS: Record<CoreItemId, ExtendedItemDefinition> = {
  wood: {
    id: 'wood',
    name: '原木',
    description: '斧劈冷杉与松木所得的坚实原木，可用于营火燃烧、弯制猎弓或搭建木棚庇护所。',
    category: 'resource',
  },
  stick: {
    id: 'stick',
    name: '枯枝',
    description: '林间拾取的干燥硬木枝条，可引火添柴、削制箭杆与石斧握柄。',
    category: 'resource',
  },
  stone: {
    id: 'stone',
    name: '溪石',
    description: '冰川湖岸与山径拾取的坚硬石块，适合打磨刃口、围筑火塘与堆砌路标。',
    category: 'resource',
  },
  flint: {
    id: 'flint',
    name: '燧石',
    description: '断口锋利如刃的黑灰燧石，既是最可靠的击石火种，亦可制为锋利箭镞。',
    category: 'resource',
  },
  berry: {
    id: 'berry',
    name: '高山越橘',
    description: '长在西谷林缘灌木丛中的酸甜野果，可直接食用以缓解饥渴。',
    category: 'food',
    edible: { hunger: 13, thirst: 6, health: 2, warmth: 1 },
  },
  mushroom: {
    id: 'mushroom',
    name: '松茸菌菇',
    description: '冷杉腐木与潮湿石环下生长的肥厚菌菇，生食略带土腥但能果腹。',
    category: 'food',
    edible: { hunger: 15, health: 2, warmth: 2 },
  },
  herb: {
    id: 'herb',
    name: '雾岭草药',
    description: '湿润山谷与苔痕石环腹地生长的药用草本，捣制为敷剂可迅速愈伤驱寒，亦可用于鞣皮与防雨涂层。',
    category: 'food',
    edible: { hunger: 2, health: 14, warmth: 4 },
  },
  raw_meat: {
    id: 'raw_meat',
    name: '生兽肉',
    description: '狩猎所得的鲜嫩生肉，直接生食易致不适，须在燃烧的营火旁烤熟。',
    category: 'food',
    edible: { hunger: 13, health: -4, warmth: 0 },
  },
  cooked_meat: {
    id: 'cooked_meat',
    name: '烤兽肉',
    description: '营火慢炙至外焦里嫩的山野烤肉，香气浓郁，能大幅补充饱食、体温与体力。',
    category: 'food',
    edible: { hunger: 44, health: 16, warmth: 14 },
  },
  raw_fish: {
    id: 'raw_fish',
    name: '鲜湖鱼',
    description: '镜水冰湖清澈浅滩中的高山游鱼，须在营火旁炙烤后食用。',
    category: 'food',
    edible: { hunger: 12, health: -3, warmth: 0 },
  },
  cooked_fish: {
    id: 'cooked_fish',
    name: '烤湖鱼',
    description: '篝火炙烤得皮脆肉嫩的冰湖鲜鱼，温润鲜美，是山林行旅的上等补给。',
    category: 'food',
    edible: { hunger: 36, health: 14, warmth: 11 },
  },
  axe: {
    id: 'axe',
    name: '石斧',
    description: '以坚韧硬木为柄、打磨燧石为刃绑缚而成的荒野手斧，三斧即可伐倒冷杉获取原木。',
    category: 'tool',
    equippable: 'axe',
  },
  bow: {
    id: 'bow',
    name: '猎弓',
    description: '弹性山木弯制的反曲猎弓，蓄力拉满可精准狩猎鹿群、飞鸟或浅滩游鱼。',
    category: 'tool',
    equippable: 'bow',
  },
  arrow: {
    id: 'arrow',
    name: '燧石箭矢',
    description: '笔直硬木箭杆配锋利燧石箭镞，搭弓引射可猎取荒野生灵，射入树木或泥土后可靠近按 [E] 拔回。',
    category: 'material',
  },
  torch: {
    id: 'torch',
    name: '松脂火把',
    description: '裹满干燥松脂的林间火把，握于手中可照亮幽暗夜色并散发宝贵暖意。',
    category: 'tool',
    equippable: 'torch',
  },
  canteen: {
    id: 'canteen',
    name: '水壶',
    description: '以木炭与石具修整的皮质水壶，可储水 3 份；镜水冰湖所装为生湖水，直接饮用易受寒生病，须在营火旁煮沸净化。',
    category: 'tool',
    equippable: 'canteen',
    edible: { hunger: 0, thirst: 24, health: -6, warmth: -6 },
  },
  boiled_water: {
    id: 'boiled_water',
    name: '煮沸净水',
    description: '在营火上彻底煮沸放温的洁净饮水，提供 +48 水分、+6 生命与 +6 体温。',
    category: 'food',
    edible: { hunger: 0, thirst: 48, health: 6, warmth: 6 },
  },
};

export const EXTRA_ITEM_DEFINITIONS: Record<ExtraItemId, ExtendedItemDefinition> = {
  deer_hide: {
    id: 'deer_hide',
    name: '鹿皮',
    description: '猎获林鹿剥取的厚实毛皮，质地坚韧保暖，可鞣制缝成抵御高山寒风与冷雨的保暖衣物。',
    category: 'material',
  },
  deer_cloak: {
    id: 'deer_cloak',
    name: '鹿皮披肩',
    description: '鞣制林鹿毛皮缝成的厚实披肩，直接提供 +4.8°C 保暖留存并削减 42% 高山寒风侵袭。',
    category: 'clothing',
    wearable: true,
    clothing: CLOTHING_BONUSES.deer_cloak,
  },
  alpine_poncho: {
    id: 'alpine_poncho',
    name: '防雨斗篷',
    description: '经松脂与雾岭草药浸制的防水斗篷，阻挡 68% 山雨浸湿并提供 +2.2°C 保暖留存，雨中行旅的可靠护甲。',
    category: 'clothing',
    wearable: true,
    clothing: CLOTHING_BONUSES.alpine_poncho,
  },
  fur_wrap: {
    id: 'fur_wrap',
    name: '皮草护腕',
    description: '柔软鹿皮与草药里衬缝制的护腕颈围，提供 +3.0°C 额外保温并削减 32% 峰顶雪脊刺骨风寒。',
    category: 'clothing',
    wearable: true,
    clothing: CLOTHING_BONUSES.fur_wrap,
  },
};

export const EXTENDED_ITEM_DEFINITIONS: Record<AnyItemId, ExtendedItemDefinition> = {
  ...CORE_ITEM_DEFINITIONS,
  ...EXTRA_ITEM_DEFINITIONS,
};

/**
 * Backwards-compatible ItemDefinition map that includes both core ItemIds and Wave 1 extra items
 * (deer_hide, deer_cloak, alpine_poncho, fur_wrap) at runtime while staying assignable to Record<ItemId, ItemDefinition>.
 */
export const ITEM_DEFINITIONS: Record<ItemId, ItemDefinition> =
  EXTENDED_ITEM_DEFINITIONS as unknown as Record<ItemId, ItemDefinition>;

export const ITEM_ORDER: ItemId[] = [
  'axe',
  'bow',
  'arrow',
  'torch',
  'canteen',
  'boiled_water',
  'cooked_meat',
  'cooked_fish',
  'raw_meat',
  'raw_fish',
  'berry',
  'mushroom',
  'herb',
  'wood',
  'stick',
  'stone',
  'flint',
];

export const ALL_ITEM_ORDER: AnyItemId[] = [
  'axe',
  'bow',
  'arrow',
  'torch',
  'canteen',
  'boiled_water',
  'deer_cloak',
  'alpine_poncho',
  'fur_wrap',
  'cooked_meat',
  'cooked_fish',
  'raw_meat',
  'raw_fish',
  'berry',
  'mushroom',
  'herb',
  'wood',
  'stick',
  'stone',
  'flint',
  'deer_hide',
];

export const EXTENDED_RECIPE_DEFINITIONS: ExtendedRecipeDefinition[] = [
  {
    id: 'axe',
    name: '石斧',
    description: '以硬木柄与锋利溪石刃绑扎而成的伐木工具。装备后对树木连续挥砍三次即可放倒冷杉。',
    category: 'tool',
    costs: { stick: 2, stone: 2 },
    outputItem: 'axe',
    outputCount: 1,
  },
  {
    id: 'bow',
    name: '反曲猎弓',
    description: '以坚韧山木与枯枝弯弦制成的猎弓，配合燧石箭矢可狩猎林鹿、飞鸟与浅滩游鱼。',
    category: 'tool',
    costs: { stick: 3, wood: 1 },
    outputItem: 'bow',
    outputCount: 1,
  },
  {
    id: 'arrows',
    name: '燧石箭矢×4',
    description: '削直木杆并镶嵌尖锐燧石箭镞，一次制成四支，射中树干或地面后可走近拔回。',
    category: 'tool',
    costs: { stick: 2, flint: 1 },
    outputItem: 'arrow',
    outputCount: 4,
  },
  {
    id: 'torch',
    name: '松脂火把',
    description: '缠绕松脂与干枝的便携火把，夜行寒雨时不仅能照亮前路，更能驱散失温寒意。',
    category: 'tool',
    costs: { stick: 2, wood: 1 },
    outputItem: 'torch',
    outputCount: 1,
  },
  {
    id: 'canteen',
    name: '水壶',
    description: '以溪石与木具修整的储水皮壶，可盛装 3 份饮水；空壶后可在镜水冰湖与山溪装满并在营火煮沸。',
    category: 'tool',
    costs: { stone: 2, wood: 1 },
    outputItem: 'canteen',
    outputCount: 1,
  },
  {
    id: 'campfire',
    name: '营火',
    description: '以溪石围砌的荒野火塘。按 [F] 点燃或熄灭，雨中置于木棚或测绘营地布下可稳定燃烧。',
    category: 'build',
    costs: { wood: 2, stone: 3, stick: 2 },
    createsStructure: 'campfire',
  },
  {
    id: 'shelter',
    name: '木棚庇护所',
    description: '以原木与松枝搭成的稳固避风木棚。步入棚内可阻挡山风与冷雨，并汇聚附近营火的热量。',
    category: 'build',
    costs: { wood: 5, stick: 3, stone: 2 },
    createsStructure: 'shelter',
  },
  {
    id: 'cairn',
    name: '石垒路标',
    description: '手工垒起的山径石标，立于高处或岔口，可作为你在雾岭山谷中的归途印记。',
    category: 'build',
    costs: { stone: 4, stick: 1 },
    createsStructure: 'cairn',
  },
  {
    id: 'alpine_poncho',
    name: '防雨斗篷',
    description: '以松脂与雾岭草药浸制的厚实防雨斗篷，阻挡 68% 山雨浸湿并提供 +2.2°C 保暖，雨中求生必备。',
    category: 'survival',
    costs: { stick: 3, wood: 1, herb: 2 },
    outputItem: 'alpine_poncho',
    outputCount: 1,
    isClothing: true,
  },
  {
    id: 'deer_cloak',
    name: '鹿皮披肩',
    description: '以鞣制林鹿毛皮缝制的保暖披肩，立即提升 +4.8°C 体温留存与 42% 防风抗寒能力。',
    category: 'survival',
    costs: { deer_hide: 2, stick: 2, herb: 1 },
    outputItem: 'deer_cloak',
    outputCount: 1,
    isClothing: true,
  },
  {
    id: 'fur_wrap',
    name: '皮草护腕',
    description: '鹿皮与草药衬里缝制的护腕颈围，增加 +3.0°C 保暖并削减 32% 霜顶雪脊风寒失温。',
    category: 'survival',
    costs: { deer_hide: 1, stick: 1, herb: 1 },
    outputItem: 'fur_wrap',
    outputCount: 1,
    isClothing: true,
  },
  {
    id: 'boiled_water',
    name: '煮沸净水',
    description: '需持有水壶并在燃烧的营火旁，消耗1根枯枝将生湖水彻底煮沸，净化水壶 (3/3 洁净温水) 并获得煮沸净水×1。',
    category: 'cooking',
    costs: { stick: 1 },
    outputItem: 'boiled_water',
    outputCount: 1,
    requiresNearbyFire: true,
  },
  {
    id: 'cook_meat',
    name: '烤兽肉',
    description: '需在燃烧的营火旁，将新鲜生肉慢火炙烤至焦香熟透，大幅恢复饱食与体温。',
    category: 'cooking',
    costs: { raw_meat: 1 },
    outputItem: 'cooked_meat',
    outputCount: 1,
    requiresNearbyFire: true,
  },
  {
    id: 'cook_fish',
    name: '烤湖鱼',
    description: '需在燃烧的营火旁，将冰湖鲜鱼架火炙烤，成为温暖滋补的高山佳肴。',
    category: 'cooking',
    costs: { raw_fish: 1 },
    outputItem: 'cooked_fish',
    outputCount: 1,
    requiresNearbyFire: true,
  },
  {
    id: 'herb_poultice',
    name: '草药敷剂',
    description: '将两株雾岭草药捣碎调制为温热草药敷剂，制作完成时立即大幅恢复生命与体温。',
    category: 'survival',
    costs: { herb: 2 },
    outputItem: 'herb',
    outputCount: 1,
  },
];

/**
 * Backwards-compatible RecipeDefinition array that includes core + Wave 1 warm clothing recipes at runtime
 * while staying assignable to RecipeDefinition[] in GameSnapshot.
 */
export const RECIPE_DEFINITIONS: RecipeDefinition[] =
  EXTENDED_RECIPE_DEFINITIONS as unknown as RecipeDefinition[];

export const RECIPE_BY_ID: Record<RecipeId, RecipeDefinition> = EXTENDED_RECIPE_DEFINITIONS.reduce(
  (acc, recipe) => {
    (acc as unknown as Record<string, RecipeDefinition>)[recipe.id] = recipe as unknown as RecipeDefinition;
    return acc;
  },
  {} as Record<RecipeId, RecipeDefinition>
);

export const EXTENDED_RECIPE_BY_ID: Record<AnyRecipeId, ExtendedRecipeDefinition> =
  EXTENDED_RECIPE_DEFINITIONS.reduce(
    (acc, recipe) => {
      acc[recipe.id] = recipe;
      return acc;
    },
    {
      axe: undefined as unknown as ExtendedRecipeDefinition,
      bow: undefined as unknown as ExtendedRecipeDefinition,
      arrows: undefined as unknown as ExtendedRecipeDefinition,
      torch: undefined as unknown as ExtendedRecipeDefinition,
      canteen: undefined as unknown as ExtendedRecipeDefinition,
      campfire: undefined as unknown as ExtendedRecipeDefinition,
      shelter: undefined as unknown as ExtendedRecipeDefinition,
      cairn: undefined as unknown as ExtendedRecipeDefinition,
      boiled_water: undefined as unknown as ExtendedRecipeDefinition,
      cook_meat: undefined as unknown as ExtendedRecipeDefinition,
      cook_fish: undefined as unknown as ExtendedRecipeDefinition,
      herb_poultice: undefined as unknown as ExtendedRecipeDefinition,
      deer_cloak: undefined as unknown as ExtendedRecipeDefinition,
      alpine_poncho: undefined as unknown as ExtendedRecipeDefinition,
      fur_wrap: undefined as unknown as ExtendedRecipeDefinition,
    } as Record<AnyRecipeId, ExtendedRecipeDefinition>
  );
