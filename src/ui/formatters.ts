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

export type ExtendedWeather = WeatherType | 'snow';

export const WEATHER_LABELS: Record<ExtendedWeather, string> = {
  clear: '晴朗',
  misty: '晨雾',
  overcast: '阴云',
  rain: '山雨',
  storm: '雷暴',
  snow: '飘雪',
};

export const WEATHER_EN: Record<ExtendedWeather, string> = {
  clear: 'CLEAR',
  misty: 'MIST',
  overcast: 'OVERCAST',
  rain: 'RAIN',
  storm: 'STORM',
  snow: 'SNOW',
};

export function getWeatherLabel(weather: WeatherType | string): string {
  return WEATHER_LABELS[weather as ExtendedWeather] ?? '晴朗';
}

export function getWeatherEn(weather: WeatherType | string): string {
  return WEATHER_EN[weather as ExtendedWeather] ?? 'CLEAR';
}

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
  raw_meat: '生兽肉',
  cooked_meat: '炙烤兽肉',
  raw_fish: '鲜湖鱼',
  cooked_fish: '炙烤湖鱼',
  axe: '石斧',
  bow: '反曲猎弓',
  arrow: '燧石箭矢',
  torch: '松脂火把',
  canteen: '皮质水壶',
  boiled_water: '煮沸净水',
  deer_hide: '柔韧鹿皮',
  deer_cloak: '鹿皮披肩',
  alpine_poncho: '防雨斗篷',
  fur_wrap: '皮草护腕',
};

export type ClothingSlotKey = 'deer_cloak' | 'alpine_poncho' | 'fur_wrap';

export interface ClothingItemMeta {
  id: ClothingSlotKey;
  slotKey: ClothingSlotKey;
  slotName: string;
  name: string;
  short: string;
  /** Exact ambient warmth retention in °C matching catalog.ts (NO exaggerated +14° lies!) */
  warmthRetentionC: number;
  /** Backwards-compatible numeric warmth field (exact °C value) */
  warmthBonus: number;
  /** Exact rain protection % matching catalog.ts (0..100) */
  rainProtectionPct: number;
  /** Exact wind chill resistance % matching catalog.ts (0..100) */
  windResistPct: number;
  rainProof: boolean;
  /** Concise truthful badge e.g. "+4.8°C 保暖", "68% 防雨", "+3.0°C 抗风寒" */
  bonusText: string;
  shortBonus: string;
  statDesc: string;
}

/**
 * Truthful clothing bonus metadata aligned 1:1 with src/survival/catalog.ts CLOTHING_BONUSES:
 * - deer_cloak:    +4.8°C 保暖 (25% 防雨, 42% 抗风寒)
 * - alpine_poncho: 68% 防雨 (+2.2°C 保暖, 35% 抗风寒)
 * - fur_wrap:      +3.0°C 抗风寒 (15% 防雨, 减缓失温)
 */
export const CLOTHING_SLOTS_ORDER: readonly ClothingSlotKey[] = ['deer_cloak', 'alpine_poncho', 'fur_wrap'] as const;

export const CLOTHING_ITEM_META: Record<string, ClothingItemMeta> = {
  deer_cloak: {
    id: 'deer_cloak',
    slotKey: 'deer_cloak',
    slotName: '披肩护甲',
    name: '鹿皮披肩',
    short: '鹿皮披肩',
    warmthRetentionC: 4.8,
    warmthBonus: 4.8,
    rainProtectionPct: 25,
    windResistPct: 42,
    rainProof: false,
    bonusText: '+4.8°C 保暖',
    shortBonus: '+4.8°C',
    statDesc: '+4.8°C 保暖 · 抗风寒 42%',
  },
  alpine_poncho: {
    id: 'alpine_poncho',
    slotKey: 'alpine_poncho',
    slotName: '防雨油布',
    name: '防雨斗篷',
    short: '防雨斗篷',
    warmthRetentionC: 2.2,
    warmthBonus: 2.2,
    rainProtectionPct: 68,
    windResistPct: 35,
    rainProof: true,
    bonusText: '68% 防雨',
    shortBonus: '68% 防雨',
    statDesc: '68% 防雨隔湿 · +2.2°C 保暖',
  },
  fur_wrap: {
    id: 'fur_wrap',
    slotKey: 'fur_wrap',
    slotName: '护腕皮草',
    name: '皮草护腕',
    short: '皮草护腕',
    warmthRetentionC: 3.0,
    warmthBonus: 3.0,
    rainProtectionPct: 15,
    windResistPct: 32,
    rainProof: false,
    bonusText: '+3.0°C 抗风寒',
    shortBonus: '+3.0°C',
    statDesc: '+3.0°C 抗风寒 · 减缓失温',
  },
};

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function formatTempDelta(deltaC: number): string {
  const rounded = Math.round(deltaC * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `+${text}°C`;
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
  const w = atmo.weather as ExtendedWeather;
  if (w === 'snow') return atmo.isNight ? '星夜飞雪' : '高山飘雪';
  if (w === 'storm') return '雷暴交加';
  if (w === 'rain') return atmo.isNight ? '雨夜篝火' : '山雨淅沥';
  if (w === 'misty') return atmo.isNight ? '夜雾弥漫' : '清晨薄雾';
  if (w === 'overcast') return '阴云低垂';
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
  /** Safe/boiled charges currently inside crafted canteen (null if canteen unmade) */
  charges: number | null;
  /** Unboiled raw water charges currently inside crafted canteen (0..3) */
  rawCharges: number;
  maxCharges: number;
  boiledCount: number;
  /** Explicit canteen ownership/state label, e.g. "水壶：未制作" or "水壶：已空" */
  statusLabel: string;
  /** Explicit boiled water count label, e.g. "煮沸净水 ×1" */
  waterLabel: string;
  /** Full unambiguous combined label for backpack canteen slot */
  label: string;
  /** Concise unambiguous label for HUD slot 5 (zero clipping!) */
  shortLabel: string;
  isEmpty: boolean;
  hasRawWater: boolean;
}

export function extractCanteenReadout(snapshot: GameSnapshot): CanteenReadout {
  const inv = snapshot.inventory as GameSnapshot['inventory'] & {
    canteenCharges?: number;
    canteenRawCharges?: number;
    maxCanteenCharges?: number;
  };
  const snapExt = snapshot as GameSnapshot & {
    canteenCharges?: number;
    canteenRawCharges?: number;
    maxCanteenCharges?: number;
  };
  const vitalsExt = snapshot.vitals as SurvivalVitals & {
    canteenCharges?: number;
    canteenRawCharges?: number;
    maxCanteenCharges?: number;
  };

  const owned = (inv?.items?.canteen || 0) > 0;
  const boiledCount = Math.max(0, Math.round(inv?.items?.boiled_water || 0));
  const rawChargesRaw =
    typeof snapExt.canteenRawCharges === 'number'
      ? snapExt.canteenRawCharges
      : typeof inv?.canteenRawCharges === 'number'
      ? inv.canteenRawCharges
      : typeof vitalsExt?.canteenRawCharges === 'number'
      ? vitalsExt.canteenRawCharges
      : 0;
  const rawCharges = owned ? Math.max(0, Math.round(rawChargesRaw)) : 0;

  const safeChargesRaw =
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

  const charges =
    owned && safeChargesRaw !== null
      ? clamp(Math.round(safeChargesRaw), 0, maxCharges)
      : null;
  const hasRawWater = owned && rawCharges > 0;

  if (!owned) {
    const waterLabel = boiledCount > 0 ? `煮沸净水 ×${boiledCount}` : '暂无煮沸净水';
    const statusLabel = '水壶：未制作';
    return {
      owned: false,
      charges: null,
      rawCharges: 0,
      maxCharges,
      boiledCount,
      statusLabel,
      waterLabel,
      label: boiledCount > 0 ? `${waterLabel} · ${statusLabel}` : statusLabel,
      shortLabel: boiledCount > 0 ? `未制壶·净水${boiledCount}` : '水壶未制作',
      isEmpty: boiledCount === 0,
      hasRawWater: false,
    };
  }

  if (hasRawWater) {
    const safePart = charges !== null && charges > 0 ? `洁净 ${charges}/${maxCharges} · ` : '';
    const waterLabel = `生水 ×${rawCharges}/${maxCharges}`;
    const statusLabel = charges !== null && charges > 0 ? `洁净 ${charges}/${maxCharges}` : '需营火煮沸';
    const label =
      charges !== null && charges > 0
        ? `${safePart}未煮沸生水 ${rawCharges}/${maxCharges}`
        : `壶内生湖水 ×${rawCharges}/${maxCharges} · 营火煮沸更安全`;
    const shortLabel =
      charges !== null && charges > 0
        ? `净${charges}·生${rawCharges}`
        : `生水 ${rawCharges}/${maxCharges}`;
    return {
      owned: true,
      charges,
      rawCharges,
      maxCharges,
      boiledCount,
      statusLabel,
      waterLabel,
      label,
      shortLabel,
      isEmpty: false,
      hasRawWater: true,
    };
  }

  if (charges !== null) {
    const isEmpty = charges <= 0 && boiledCount <= 0;
    const statusLabel = charges > 0 ? `水壶水量 ${charges}/${maxCharges}` : '水壶：已空';
    const waterLabel =
      boiledCount > 0
        ? `煮沸净水 ×${boiledCount}`
        : charges > 0
        ? `洁净饮水 ×${charges}`
        : '湖畔/山溪按 [E] 装满';
    const shortLabel =
      boiledCount > 0
        ? charges > 0
          ? `${charges}/${maxCharges}·净${boiledCount}`
          : `空壶·净${boiledCount}`
        : charges > 0
        ? `水量 ${charges}/${maxCharges}`
        : '水壶已空';
    return {
      owned: true,
      charges,
      rawCharges: 0,
      maxCharges,
      boiledCount,
      statusLabel,
      waterLabel,
      label:
        charges > 0
          ? boiledCount > 0
            ? `水量 ${charges}/${maxCharges} · 煮沸净水 ×${boiledCount}`
            : `水壶水量 ${charges}/${maxCharges} · 洁净可饮`
          : boiledCount > 0
          ? `水壶：已空 · 煮沸净水 ×${boiledCount}`
          : '水壶：已空 · 湖畔/山溪按 [E] 装满',
      shortLabel,
      isEmpty,
      hasRawWater: false,
    };
  }

  return {
    owned: true,
    charges: null,
    rawCharges: 0,
    maxCharges,
    boiledCount,
    statusLabel: '水壶：已备',
    waterLabel: boiledCount > 0 ? `煮沸净水 ×${boiledCount}` : '可湖畔补水',
    label: boiledCount > 0 ? `水壶：已备 · 煮沸净水 ×${boiledCount}` : '水壶：已备 · 可湖畔/山溪装满',
    shortLabel: boiledCount > 0 ? `净水×${boiledCount}` : '水壶就绪',
    isEmpty: false,
    hasRawWater: false,
  };
}

export interface WarmthGearBadge {
  id: string;
  slotKey?: ClothingSlotKey;
  name: string;
  slotName: string;
  /** Exact °C ambient warmth retention */
  warmthRetentionC: number;
  /** Backwards-compatible numeric value (exact °C) */
  warmthBonus: number;
  rainProtectionPct: number;
  windResistPct: number;
  rainProof: boolean;
  /** Truthful bonus text matching catalog.ts, e.g. "+4.8°C 保暖" / "68% 防雨" / "+3.0°C 抗风寒" */
  bonusText: string;
  shortBonus: string;
  statDesc: string;
  equipped: boolean;
}

export interface ClothingSlotView extends WarmthGearBadge {
  slotKey: ClothingSlotKey;
  slotName: string;
  equipped: boolean;
}

export interface ClothingReadout {
  items: WarmthGearBadge[];
  /** Always contains all 3 canonical alpine clothing slots in display order */
  slots: ClothingSlotView[];
  /** Exact total °C ambient warmth retention (e.g. 0, 4.8, 3.0, 2.2, 7.8, 10.0) */
  totalWarmthC: number;
  /** Backwards-compatible numeric total warmth bonus (exact °C) */
  totalWarmthBonus: number;
  /** Truthful formatted total warmth string, e.g. "+4.8°C" or "" if none */
  totalWarmthLabel: string;
  /** Max rain protection % across worn gear (0..100) */
  rainProtectionPct: number;
  /** Combined wind chill resistance % across worn gear (0..100) */
  windResistPct: number;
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
    clothing?: string[] | Record<string, boolean> | { deer_cloak?: boolean; alpine_poncho?: boolean; fur_wrap?: boolean; warmthRetentionC?: number; warmthBonus?: number; rainProtection?: number | boolean };
    equippedClothing?: string[] | Record<string, boolean>;
    warmthGear?: string[];
    clothingWarmthBonus?: number;
    rainProtection?: number | boolean;
  };
  const vitalsExt = snapshot.vitals as SurvivalVitals & {
    clothingWarmthBonus?: number;
    warmthBonus?: number;
    rainProtection?: number | boolean;
    equippedClothing?: string[] | Record<string, boolean>;
  };

  const equippedIds = new Set<string>();

  // 1. Inspect explicit snapshot clothing map/arrays first (SurvivalSystem authoritative state)
  const collectList = (src: unknown) => {
    if (!src) return;
    if (Array.isArray(src)) {
      for (const item of src) {
        if (typeof item === 'string' && item) equippedIds.add(item);
      }
    } else if (typeof src === 'object') {
      for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
        if (v === true && CLOTHING_ITEM_META[k]) equippedIds.add(k);
      }
    }
  };
  collectList(snapExt.clothing);
  collectList(snapExt.equippedClothing);
  collectList(snapExt.warmthGear);
  collectList(vitalsExt.equippedClothing);

  // 2. Also check inventory counts in case caller didn't populate snapshot.clothing map
  const itemsMap = snapshot.inventory?.items as Record<string, number> | undefined;
  if (itemsMap) {
    for (const [id, count] of Object.entries(itemsMap)) {
      if (count > 0 && CLOTHING_ITEM_META[id]) {
        equippedIds.add(id);
      }
    }
  }

  const slots: ClothingSlotView[] = CLOTHING_SLOTS_ORDER.map((slotKey) => {
    const meta = CLOTHING_ITEM_META[slotKey];
    const def = snapshot.itemDefs?.[slotKey as ItemId];
    const equipped = equippedIds.has(slotKey);
    return {
      id: slotKey,
      slotKey,
      slotName: meta.slotName,
      name: def?.name || meta.name,
      warmthRetentionC: meta.warmthRetentionC,
      warmthBonus: meta.warmthBonus,
      rainProtectionPct: meta.rainProtectionPct,
      windResistPct: meta.windResistPct,
      rainProof: meta.rainProof,
      bonusText: meta.bonusText,
      shortBonus: meta.shortBonus,
      statDesc: meta.statDesc,
      equipped,
    };
  });

  const badges: WarmthGearBadge[] = [];
  let totalWarmthC = 0;
  let rainProtectionPct = 0;
  let windResistPct = 0;

  for (const s of slots) {
    if (!s.equipped) continue;
    totalWarmthC += s.warmthRetentionC;
    rainProtectionPct = Math.max(rainProtectionPct, s.rainProtectionPct);
    windResistPct = Math.min(80, windResistPct + Math.round(s.windResistPct * 0.5) + (s.slotKey === 'deer_cloak' ? 21 : 0));
    badges.push(s);
  }

  // Check explicit numeric values if supplied by SurvivalSystem
  const explicitWarmth = snapExt.clothingWarmthBonus ?? vitalsExt.clothingWarmthBonus;
  if (typeof explicitWarmth === 'number' && explicitWarmth >= 0 && explicitWarmth <= 16 && explicitWarmth > totalWarmthC) {
    totalWarmthC = Math.round(explicitWarmth * 10) / 10;
  }
  if (typeof snapExt.rainProtection === 'number') {
    rainProtectionPct = Math.max(rainProtectionPct, Math.round(snapExt.rainProtection * 100));
  } else if (typeof snapExt.clothing === 'object' && snapExt.clothing && !Array.isArray(snapExt.clothing)) {
    const cObj = snapExt.clothing as { warmthRetentionC?: number; warmthBonus?: number; rainProtection?: number | boolean };
    const cw = cObj.warmthRetentionC ?? cObj.warmthBonus;
    if (typeof cw === 'number' && cw >= 0 && cw <= 16 && cw > totalWarmthC) {
      totalWarmthC = Math.round(cw * 10) / 10;
    }
    if (typeof cObj.rainProtection === 'number') {
      rainProtectionPct = Math.max(rainProtectionPct, Math.round(cObj.rainProtection * 100));
    } else if (cObj.rainProtection === true && rainProtectionPct < 68) {
      rainProtectionPct = 68;
    }
  }

  totalWarmthC = Math.round(totalWarmthC * 10) / 10;
  const rainProtection = rainProtectionPct >= 50;
  const totalWarmthLabel = totalWarmthC > 0 ? formatTempDelta(totalWarmthC) : '';
  const summaryText =
    badges.length > 0
      ? badges.map((b) => `${b.name}（${b.bonusText}）`).join(' · ')
      : '单层秋装 · 可缝制御寒与防雨衣物';

  return {
    items: badges,
    slots,
    totalWarmthC,
    totalWarmthBonus: totalWarmthC,
    totalWarmthLabel,
    rainProtectionPct,
    windResistPct,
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
      label: rainProof ? '斗篷隔湿' : '衣物潮湿',
      tone: rainProof ? 'info' : 'frost',
    });
  }
  if (vitals.exhausted) {
    chips.push({ id: 'exhausted', label: '体力透支', tone: 'warn' });
  }
  if (extra?.canteen) {
    const c = extra.canteen;
    if (!c.owned && c.boiledCount > 0) {
      chips.push({ id: 'canteen_unmade', label: `水壶未制 · 煮沸净水×${c.boiledCount}`, tone: 'info' });
    } else if (c.hasRawWater) {
      chips.push({ id: 'canteen_raw', label: `壶内生水×${c.rawCharges} · 宜煮沸`, tone: 'warn' });
    } else if (c.owned && c.charges !== null) {
      if (c.charges <= 0 && c.boiledCount <= 0) {
        chips.push({ id: 'canteen_empty', label: '水壶空 · 湖畔补水', tone: 'warn' });
      } else {
        chips.push({
          id: 'canteen_water',
          label: `水量 ${c.charges}/${c.maxCharges}`,
          tone: 'info',
        });
      }
    }
  }
  if (extra?.clothing && extra.clothing.items.length > 0) {
    for (const gear of extra.clothing.items) {
      chips.push({
        id: `gear_${gear.id}`,
        label: `${gear.name} ${gear.shortBonus}`,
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
