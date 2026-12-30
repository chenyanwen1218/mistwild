import type {
  AtmosphereState,
  GameSnapshot,
  ItemDefinition,
  ItemId,
  QualityPreset,
  RecipeDefinition,
  SurvivalVitals,
  TimeOfDayPreset,
  ToolSlot,
  WeatherType,
} from '../types/game';

export const WEATHER_LABELS: Record<WeatherType, string> = {
  clear: '晴朗',
  misty: '晨雾',
  overcast: '阴云',
  rain: '山雨',
  storm: '雷暴',
};

export const WEATHER_EN: Record<WeatherType, string> = {
  clear: 'CLEAR',
  misty: 'MIST',
  overcast: 'OVERCAST',
  rain: 'RAIN',
  storm: 'STORM',
};

export const QUALITY_LABELS: Record<QualityPreset, { zh: string; en: string }> = {
  balanced: { zh: '均衡', en: 'BALANCED' },
  high: { zh: '高清', en: 'HIGH' },
  ultra: { zh: '极致', en: 'ULTRA' },
};

export const TIME_PRESET_LABELS: Record<TimeOfDayPreset, string> = {
  dawn: '黎明',
  morning: '清晨',
  noon: '正午',
  golden_hour: '金昏',
  dusk: '黄昏',
  night: '星夜',
};

export const TOOL_LABELS: Record<ToolSlot, { name: string; key: string; item?: ItemId }> = {
  hands: { name: '徒手', key: '1' },
  axe: { name: '石斧', key: '2', item: 'axe' },
  bow: { name: '猎弓', key: '3', item: 'bow' },
  torch: { name: '火把', key: '4', item: 'torch' },
  canteen: { name: '水壶', key: '5', item: 'canteen' },
};

export const RECIPE_CATEGORY_LABELS: Record<
  RecipeDefinition['category'],
  { zh: string; en: string }
> = {
  tool: { zh: '工具', en: 'TOOLS' },
  build: { zh: '建造', en: 'STRUCTURES' },
  survival: { zh: '生存', en: 'SURVIVAL' },
  cooking: { zh: '烹饪', en: 'COOKING' },
};

export const EXTRA_ITEM_NAMES: Record<string, string> = {
  wood: '云杉木材',
  stick: '干燥枯枝',
  stone: '河滩砾石',
  flint: '黑燧石',
  berry: '高山越橘',
  mushroom: '松茸菌菇',
  herb: '雾岭草药',
  raw_meat: '生鹿肉',
  cooked_meat: '炙烤兽肉',
  raw_fish: '鲜湖鱼',
  cooked_fish: '炙烤湖鱼',
  axe: '石斧',
  bow: '反曲猎弓',
  arrow: '燧石箭矢',
  torch: '松脂火把',
  canteen: '旅行水壶',
  boiled_water: '煮沸净水',
  deer_hide: '柔韧鹿皮',
  deer_cloak: '鹿皮披肩',
  alpine_poncho: '防雨斗篷',
  fur_wrap: '皮草护腕',
  warm_cloak: '保暖斗篷',
  wool_cloak: '羊毛斗篷',
  rain_poncho: '油布雨披',
};

export const CLOTHING_ITEM_META: Record<
  string,
  { name: string; short: string; warmthBonus: number; rainProof?: boolean }
> = {
  deer_cloak: { name: '鹿皮披肩', short: '鹿皮披肩', warmthBonus: 14, rainProof: false },
  warm_cloak: { name: '保暖斗篷', short: '保暖斗篷', warmthBonus: 14, rainProof: false },
  wool_cloak: { name: '羊毛斗篷', short: '羊毛斗篷', warmthBonus: 12, rainProof: false },
  alpine_poncho: { name: '防雨斗篷', short: '防雨斗篷', warmthBonus: 8, rainProof: true },
  rain_poncho: { name: '油布雨披', short: '油布雨披', warmthBonus: 6, rainProof: true },
  fur_wrap: { name: '皮草护腕', short: '皮草护腕', warmthBonus: 7, rainProof: false },
};

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function formatTimeOfDay(hours: number): string {
  const wrapped = ((hours % 24) + 24) % 24;
  const totalMinutes = Math.floor(wrapped * 60) % (24 * 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatDay(dayCount: number): string {
  return `第${Math.max(1, Math.floor(dayCount))}天`;
}

export function formatTemperature(tempC: number): string {
  const rounded = Math.round(tempC);
  return `${rounded}°C`;
}

export function formatWeatherTimePoetry(atmo: AtmosphereState): string {
  if (atmo.weather === 'storm') return '雷暴交加';
  if (atmo.weather === 'rain') return atmo.isNight ? '雨夜篝火' : '山雨淅沥';
  if (atmo.weather === 'misty') return atmo.isNight ? '夜雾弥漫' : '清晨薄雾';
  if (atmo.weather === 'overcast') return '阴云低垂';
  const h = atmo.timeOfDay;
  if (h >= 4.8 && h < 7.8) return '破晓微光';
  if (h >= 7.8 && h < 11.2) return '晴朗清晨';
  if (h >= 11.2 && h < 15.8) return '晴朗正午';
  if (h >= 15.8 && h < 18.6) return '金色黄昏';
  if (h >= 18.6 && h < 20.0) return '暮色四合';
  return '静谧星夜';
}

export interface CompassInfo {
  bearing: number; // 0..359
  degreesLabel: string;
  cardinalZh: string;
  cardinalEn: string;
}

const CARDINAL_8: Array<{ min: number; max: number; zh: string; en: string }> = [
  { min: 337.5, max: 22.5, zh: '北', en: 'N' },
  { min: 22.5, max: 67.5, zh: '东北', en: 'NE' },
  { min: 67.5, max: 112.5, zh: '东', en: 'E' },
  { min: 112.5, max: 157.5, zh: '东南', en: 'SE' },
  { min: 157.5, max: 202.5, zh: '南', en: 'S' },
  { min: 202.5, max: 247.5, zh: '西南', en: 'SW' },
  { min: 247.5, max: 292.5, zh: '西', en: 'W' },
  { min: 292.5, max: 337.5, zh: '西北', en: 'NW' },
];

export function yawToBearingDegrees(yaw: number): number {
  return (((-yaw * 180) / Math.PI) % 360 + 360) % 360;
}

export function bearingToCardinal(deg: number): { zh: string; en: string } {
  const norm = ((deg % 360) + 360) % 360;
  for (const c of CARDINAL_8) {
    if (c.min > c.max) {
      if (norm >= c.min || norm < c.max) return { zh: c.zh, en: c.en };
    } else if (norm >= c.min && norm < c.max) {
      return { zh: c.zh, en: c.en };
    }
  }
  return { zh: '北', en: 'N' };
}

export function formatCompassBearing(yaw: number): CompassInfo {
  const bearing = yawToBearingDegrees(yaw);
  const rounded = Math.round(bearing) % 360;
  const card = bearingToCardinal(bearing);
  return {
    bearing,
    degreesLabel: `${String(rounded).padStart(3, '0')}°`,
    cardinalZh: card.zh,
    cardinalEn: card.en,
  };
}

export function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters > 900) return '—';
  if (meters < 10) return `${meters.toFixed(1)}m`;
  return `${Math.round(meters)}m`;
}

export interface CanteenReadout {
  owned: boolean;
  charges: number | null;
  maxCharges: number;
  boiledCount: number;
  label: string;
  shortLabel: string;
  isEmpty: boolean;
}

export function extractCanteenReadout(snapshot: GameSnapshot): CanteenReadout {
  const inv = snapshot.inventory as GameSnapshot['inventory'] & {
    canteenCharges?: number;
    maxCanteenCharges?: number;
  };
  const snapExt = snapshot as GameSnapshot & {
    canteenCharges?: number;
    maxCanteenCharges?: number;
  };
  const vitalsExt = snapshot.vitals as SurvivalVitals & {
    canteenCharges?: number;
    maxCanteenCharges?: number;
  };

  const owned = (inv?.items?.canteen || 0) > 0;
  const boiledCount = inv?.items?.boiled_water || 0;
  const rawCharges =
    typeof snapExt.canteenCharges === 'number'
      ? snapExt.canteenCharges
      : typeof inv?.canteenCharges === 'number'
      ? inv.canteenCharges
      : typeof vitalsExt?.canteenCharges === 'number'
      ? vitalsExt.canteenCharges
      : null;
  const maxCharges = Math.max(
    1,
    Math.round(snapExt.maxCanteenCharges ?? inv?.maxCanteenCharges ?? vitalsExt?.maxCanteenCharges ?? 3)
  );

  const charges = owned && rawCharges !== null ? clamp(Math.round(rawCharges), 0, maxCharges) : null;

  if (!owned) {
    return {
      owned: false,
      charges: null,
      maxCharges,
      boiledCount,
      label: boiledCount > 0 ? `未制水壶 · 净水×${boiledCount}` : '未制作水壶',
      shortLabel: boiledCount > 0 ? `净水×${boiledCount}` : '未制作',
      isEmpty: boiledCount === 0,
    };
  }

  if (charges !== null) {
    const isEmpty = charges <= 0 && boiledCount <= 0;
    const shortLabel =
      boiledCount > 0 ? `水量 ${charges}/${maxCharges} · 净水×${boiledCount}` : `水量 ${charges}/${maxCharges}`;
    return {
      owned: true,
      charges,
      maxCharges,
      boiledCount,
      label:
        charges > 0
          ? boiledCount > 0
            ? `水量 ${charges}/${maxCharges} · 净水×${boiledCount}`
            : `储水 ${charges}/${maxCharges} 份`
          : boiledCount > 0
          ? `壶已空 · 净水×${boiledCount}`
          : '水壶已空 · 需至湖畔装水',
      shortLabel,
      isEmpty: charges <= 0,
    };
  }

  return {
    owned: true,
    charges: null,
    maxCharges,
    boiledCount,
    label: boiledCount > 0 ? `水壶就绪 · 净水×${boiledCount}` : '水壶就绪 · 可湖畔饮水',
    shortLabel: boiledCount > 0 ? `净水×${boiledCount}` : '已备水',
    isEmpty: false,
  };
}

export interface WarmthGearBadge {
  id: string;
  name: string;
  warmthBonus: number;
  rainProof: boolean;
}

export interface ClothingReadout {
  items: WarmthGearBadge[];
  totalWarmthBonus: number;
  rainProtection: boolean;
  summaryText: string;
}

export function isClothingItem(id: string, def?: ItemDefinition): boolean {
  if (CLOTHING_ITEM_META[id]) return true;
  const equipVal = def ? (def as { equippable?: string }).equippable : undefined;
  if (equipVal === 'clothing') return true;
  if (id.includes('cloak') || id.includes('poncho') || id.includes('wrap') || id.includes('coat')) {
    return true;
  }
  return false;
}

export function extractClothingReadout(snapshot: GameSnapshot): ClothingReadout {
  const snapExt = snapshot as GameSnapshot & {
    clothing?: string[] | Record<string, boolean> | { cloak?: boolean; poncho?: boolean; gloves?: boolean; warmthBonus?: number; rainProtection?: boolean };
    equippedClothing?: string[] | Record<string, boolean>;
    warmthGear?: string[];
    clothingWarmthBonus?: number;
    rainProtection?: boolean;
  };
  const vitalsExt = snapshot.vitals as SurvivalVitals & {
    clothingWarmthBonus?: number;
    warmthBonus?: number;
    rainProtection?: boolean;
    equippedClothing?: string[];
  };

  const ownedIds = new Set<string>();

  // 1. Inspect inventory items for crafted/owned warmth gear
  const itemsMap = snapshot.inventory?.items as Record<string, number> | undefined;
  if (itemsMap) {
    for (const [id, count] of Object.entries(itemsMap)) {
      if (count > 0 && (CLOTHING_ITEM_META[id] || isClothingItem(id))) {
        ownedIds.add(id);
      }
    }
  }

  // 2. Inspect explicit snapshot clothing arrays / maps if supplied by SurvivalSystem
  const collectList = (src: unknown) => {
    if (!src) return;
    if (Array.isArray(src)) {
      for (const item of src) {
        if (typeof item === 'string' && item) ownedIds.add(item);
      }
    } else if (typeof src === 'object') {
      for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
        if (v === true) ownedIds.add(k);
      }
    }
  };
  collectList(snapExt.clothing);
  collectList(snapExt.equippedClothing);
  collectList(snapExt.warmthGear);
  collectList(vitalsExt.equippedClothing);

  const badges: WarmthGearBadge[] = [];
  let totalWarmthBonus = 0;
  let rainProtection = Boolean(snapExt.rainProtection || vitalsExt.rainProtection);

  for (const id of ownedIds) {
    const meta = CLOTHING_ITEM_META[id];
    const def = snapshot.itemDefs?.[id as ItemId];
    const name = meta?.name || def?.name || EXTRA_ITEM_NAMES[id] || id;
    const warmthBonus = meta?.warmthBonus ?? (id.includes('cloak') ? 14 : id.includes('poncho') ? 8 : 6);
    const isRain = Boolean(meta?.rainProof || id.includes('poncho'));
    if (isRain) rainProtection = true;
    totalWarmthBonus += warmthBonus;
    badges.push({ id, name, warmthBonus, rainProof: isRain });
  }

  const explicitBonus = snapExt.clothingWarmthBonus ?? vitalsExt.clothingWarmthBonus ?? vitalsExt.warmthBonus;
  if (typeof explicitBonus === 'number' && explicitBonus > totalWarmthBonus) {
    totalWarmthBonus = Math.round(explicitBonus);
  }

  if (typeof snapExt.clothing === 'object' && snapExt.clothing && !Array.isArray(snapExt.clothing)) {
    const cObj = snapExt.clothing as { warmthBonus?: number; rainProtection?: boolean };
    if (typeof cObj.warmthBonus === 'number' && cObj.warmthBonus > totalWarmthBonus) {
      totalWarmthBonus = Math.round(cObj.warmthBonus);
    }
    if (cObj.rainProtection) rainProtection = true;
  }

  const summaryText =
    badges.length > 0
      ? badges.map((b) => b.name).join(' · ')
      : '单层秋装 · 可缝制御寒衣物';

  return {
    items: badges,
    totalWarmthBonus,
    rainProtection,
    summaryText,
  };
}

export interface StatusChip {
  id: string;
  label: string;
  tone: 'warm' | 'frost' | 'warn' | 'info';
}

export function getVitalStatusChips(
  vitals: SurvivalVitals,
  extra?: {
    clothing?: ClothingReadout;
    canteen?: CanteenReadout;
  }
): StatusChip[] {
  const chips: StatusChip[] = [];
  if (vitals.isUnderwater) {
    chips.push({ id: 'underwater', label: '水下屏息', tone: 'frost' });
  }
  if (vitals.isWarmingByFire) {
    chips.push({ id: 'fire', label: vitals.isWet ? '篝火烘干回暖' : '篝火取暖', tone: 'warm' });
  }
  if (vitals.isSheltered) {
    chips.push({ id: 'shelter', label: '避风庇护', tone: 'warm' });
  }
  if (vitals.freezing || vitals.warmth < 22) {
    chips.push({ id: 'freeze', label: '失温危险', tone: 'frost' });
  }
  if (vitals.isWet) {
    const rainProof = Boolean(extra?.clothing?.rainProtection);
    chips.push({
      id: 'wet',
      label: rainProof ? '雨披隔湿' : '衣物潮湿',
      tone: rainProof ? 'info' : 'frost',
    });
  }
  if (vitals.exhausted) {
    chips.push({ id: 'exhausted', label: '体力透支', tone: 'warn' });
  }
  if (extra?.canteen?.owned && extra.canteen.charges !== null) {
    if (extra.canteen.charges <= 0 && extra.canteen.boiledCount <= 0) {
      chips.push({ id: 'canteen_empty', label: '水壶空 · 湖畔补水', tone: 'warn' });
    } else {
      chips.push({
        id: 'canteen_water',
        label: `水量 ${extra.canteen.charges}/${extra.canteen.maxCharges}`,
        tone: 'info',
      });
    }
  }
  if (extra?.clothing && extra.clothing.items.length > 0) {
    for (const gear of extra.clothing.items) {
      chips.push({
        id: `gear_${gear.id}`,
        label: gear.name,
        tone: gear.rainProof ? 'info' : 'warm',
      });
    }
  }
  if (vitals.perceivedTempC < 3.5 && !vitals.isWarmingByFire) {
    chips.push({ id: 'perceived', label: `体感 ${formatTemperature(vitals.perceivedTempC)}`, tone: 'frost' });
  }
  return chips;
}

export function describeEdibleAction(id: ItemId, def: ItemDefinition): { verb: string; effect: string } | null {
  if (!def.edible) return null;
  const parts: string[] = [];
  if (def.edible.hunger) parts.push(`饱食 +${Math.round(def.edible.hunger)}`);
  if (def.edible.thirst) parts.push(`水分 +${Math.round(def.edible.thirst)}`);
  if (def.edible.health) parts.push(`生命 +${Math.round(def.edible.health)}`);
  if (def.edible.warmth) parts.push(`体温 +${Math.round(def.edible.warmth)}`);

  let verb = '食用';
  if (id === 'boiled_water') verb = '饮下';
  else if (id === 'canteen') verb = '饮水';
  else if (id === 'herb') verb = '敷用';

  return {
    verb,
    effect: parts.join(' · ') || '恢复状态',
  };
}

export function formatItemName(id: string, def?: ItemDefinition): string {
  return def?.name || EXTRA_ITEM_NAMES[id] || id;
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Parses an actionHint string such as "[E] 拾取枯枝" or "[左键] 砍伐云杉 (3/3)"
 * into an optional keycap token and the remaining description.
 */
export function parseActionHint(hint: string): { key: string | null; text: string } {
  const trimmed = hint.trim();
  const match = trimmed.match(/^\[([^\]]+)\]\s*(.*)$/);
  if (match) {
    return { key: match[1].trim(), text: match[2].trim() };
  }
  return { key: null, text: trimmed };
}

export function estimateElevationLabel(y: number): string {
  const sign = y >= 0 ? '+' : '';
  return `${sign}${y.toFixed(1)}m`;
}
