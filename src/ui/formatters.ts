import type {
  AtmosphereState,
  ItemId,
  ItemDefinition,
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
  if (h >= 18.6 && h < 19.9) return '暮色四合';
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

export interface StatusChip {
  id: string;
  label: string;
  tone: 'warm' | 'frost' | 'warn' | 'info';
}

export function getVitalStatusChips(vitals: SurvivalVitals): StatusChip[] {
  const chips: StatusChip[] = [];
  if (vitals.isUnderwater) {
    chips.push({ id: 'underwater', label: '水下屏息', tone: 'frost' });
  }
  if (vitals.isWarmingByFire) {
    chips.push({ id: 'fire', label: '篝火取暖', tone: 'warm' });
  }
  if (vitals.isSheltered) {
    chips.push({ id: 'shelter', label: '避风庇护', tone: 'warm' });
  }
  if (vitals.freezing || vitals.warmth < 22) {
    chips.push({ id: 'freeze', label: '失温危险', tone: 'frost' });
  }
  if (vitals.isWet) {
    chips.push({ id: 'wet', label: '衣物潮湿', tone: 'frost' });
  }
  if (vitals.exhausted) {
    chips.push({ id: 'exhausted', label: '体力透支', tone: 'warn' });
  }
  if (vitals.perceivedTempC < 4 && !vitals.isWarmingByFire) {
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
