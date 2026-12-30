import type { ItemId, RecipeId, StructureType, TimeOfDayPreset, ToolSlot, WeatherType } from '../types/game';

const SVG_OPEN = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">`;

function wrap(inner: string, extraClass = ''): string {
  return `${extraClass ? `<span class="mw-ico ${extraClass}">` : ''}${SVG_OPEN}${inner}</svg>${extraClass ? '</span>' : ''}`;
}

export const ICONS = {
  crest: wrap(
    `<path d="M2 19L8.5 8.5L12 13.5L16 6L22 19" stroke-width="1.5"/>
     <path d="M4 19h16"/>
     <path d="M6.5 12.2l2-1.1 1.4 1.5" stroke-width="1.35"/>
     <path d="M14.2 9.6L16 8l1.8 1.6" stroke-width="1.35"/>
     <path d="M2.5 15.5c2.2 0 3.2 1.2 5.4 1.2s3.2-1.2 5.4-1.2 3.2 1.2 5.4 1.2 2.8-.8 2.8-.8" stroke-width="1.2" opacity="0.65"/>`
  ),

  // Tools (ToolSlot)
  hands: wrap(
    `<path d="M8 12V6.5a1.5 1.5 0 0 1 3 0V11"/>
     <path d="M11 10.5V5a1.5 1.5 0 0 1 3 0v5.5"/>
     <path d="M14 11V6.8a1.5 1.5 0 0 1 3 0V13"/>
     <path d="M17 12.5a1.5 1.5 0 0 1 3 0v2.2c0 3.5-2.2 5.8-5.8 5.8h-2.6c-2.6 0-4.6-1.5-5.6-3.8L4.2 12.8a1.4 1.4 0 0 1 2.4-1.3L8 13.5V12"/>`
  ),
  axe: wrap(
    `<path d="M4 20L14 10"/>
     <path d="M12.2 4.5l6.8 4.2-2.4 4.1-6.8-4.2 2.4-4.1z"/>
     <path d="M14.6 12.8L17 16.8"/>`
  ),
  bow: wrap(
    `<path d="M6 3.5C14.5 6.5 14.5 17.5 6 20.5"/>
     <path d="M6 3.5L6 20.5" stroke-dasharray="1.8 2.2"/>
     <path d="M3 12h15.5"/>
     <path d="M16.5 9.2L19.5 12l-3 2.8"/>`
  ),
  torch: wrap(
    `<path d="M12 21V12"/>
     <path d="M9.5 15h5"/>
     <path d="M12 3.2c1.8 2.1 3.6 3.8 3.6 6.1a3.6 3.6 0 1 1-7.2 0c0-1.7 1.1-3.2 2.2-4.4.2 1.1.8 1.8 1.4 2.1.4-1.3.3-2.6 0-3.8z"/>`
  ),
  canteen: wrap(
    `<rect x="6" y="6.5" width="12" height="14" rx="4"/>
     <path d="M9.5 6.5V4h5v2.5"/>
     <path d="M6 12.5h12" stroke-width="1.3"/>
     <path d="M14.5 4h2.8c1.4 0 2.2 1 2.2 2.3V13" stroke-width="1.35" opacity="0.7"/>`
  ),

  // Items (ItemId)
  wood: wrap(
    `<path d="M3.5 14.5L14.5 4.5l4.5 4.5-11 10z"/>
     <ellipse cx="16.8" cy="6.8" rx="2.6" ry="2.6"/>
     <path d="M6 13.5l3 3M9.5 10l3 3"/>`
  ),
  stick: wrap(
    `<path d="M4 18.5L17.5 5"/>
     <path d="M10 12.5l3.5 2.5"/>
     <path d="M14 9l2.2-3.8"/>`
  ),
  stone: wrap(
    `<path d="M4 15.5l2.8-7.8L13.5 5l6 5.2.5 6.3-6.5 3z"/>
     <path d="M6.8 7.7L11 12l8.5-1.8M11 12l2.5 7.5" opacity="0.65"/>`
  ),
  flint: wrap(
    `<path d="M5 16l4-11 9 3-2 10-7 2z"/>
     <path d="M9 5l3 7 6-4M12 12l-3 6" stroke-width="1.4"/>`
  ),
  berry: wrap(
    `<circle cx="9" cy="13" r="3.2"/>
     <circle cx="15.2" cy="12.2" r="3"/>
     <circle cx="12.2" cy="17" r="2.9"/>
     <path d="M12 9.2c0-2.5 1.5-4 3.8-4.5-.3 2.2-1.6 3.8-3.8 4.5z"/>
     <path d="M12 9.2c-.6-2-2-3.1-4-3.4.3 2 1.7 3.2 4 3.4z"/>`
  ),
  mushroom: wrap(
    `<path d="M5 12.5C5 8.2 8 5 12 5s7 3.2 7 7.5H5z"/>
     <path d="M10.2 12.5l-.5 6.2c0 .8.8 1.3 2.3 1.3s2.3-.5 2.3-1.3l-.5-6.2"/>
     <circle cx="9" cy="9.5" r="0.9" fill="currentColor" stroke="none"/>
     <circle cx="14.6" cy="8.8" r="1" fill="currentColor" stroke="none"/>
     <circle cx="12" cy="10.6" r="0.7" fill="currentColor" stroke="none"/>`
  ),
  herb: wrap(
    `<path d="M12 21V10"/>
     <path d="M12 14.5c-3.8 0-6-2.2-6-5.8 3.6 0 6 2.1 6 5.8z"/>
     <path d="M12 11c3.6 0 5.8-2.2 5.8-5.8C14.4 5.2 12 7.3 12 11z"/>
     <path d="M12 18c3 0 4.8-1.6 4.8-4.4-2.8 0-4.8 1.6-4.8 4.4z"/>`
  ),
  raw_meat: wrap(
    `<path d="M6.2 10.2c1.6-4.2 6.2-5.8 10-3.4 3.4 2.1 4.4 6.1 2 9.3-2.2 3-6.6 3.8-9.8 1.8-2.6-1.6-3.6-4.8-2.2-7.7z"/>
     <circle cx="11.5" cy="12" r="2.1"/>`
  ),
  cooked_meat: wrap(
    `<path d="M5.5 13.5c0-3.6 2.9-6.5 6.5-6.5s6.5 2.9 6.5 6.5-2.9 5-6.5 5-6.5-1.4-6.5-5z"/>
     <path d="M10.5 5.5c.4-1.2 1.1-1.8 1.1-2.5M14 5.2c.4-1.1 1-1.6 1-2.2" stroke-width="1.35" opacity="0.8"/>
     <path d="M9.5 13.5c1-1 2-1 3 0s2 1 3 0"/>`
  ),
  raw_fish: wrap(
    `<path d="M4 12c2.5-4 6.2-6 10-6 2.8 0 5 1.8 6.5 4L22 7.5v9l-1.5-2.5c-1.5 2.2-3.7 4-6.5 4-3.8 0-7.5-2-10-6z"/>
     <circle cx="8.5" cy="10.8" r="0.9" fill="currentColor" stroke="none"/>`
  ),
  cooked_fish: wrap(
    `<path d="M3.5 14.5h17"/>
     <path d="M5.5 13.5c2-3.2 5-5 8.3-5 2.5 0 4.4 1.5 5.4 3.3l1.8-2v6.2l-1.8-1.9c-1 1.5-2.6 2.4-4.8 2.4-3.4 0-6.5-1.1-8.9-3z"/>
     <path d="M10 6.5c.5-1.2 1.2-1.7 1.2-2.5M13.5 6.2c.5-1.1 1.1-1.6 1.1-2.3" stroke-width="1.35"/>`
  ),
  arrow: wrap(
    `<path d="M4 20L19 5"/>
     <path d="M15 5h4v4"/>
     <path d="M4 16.5v3.5h3.5M6.8 13.8v3.4h3.4"/>`
  ),
  boiled_water: wrap(
    `<path d="M6 10h10l1.2 8.2a2 2 0 0 1-2 2.3H6.8a2 2 0 0 1-2-2.3L6 10z"/>
     <path d="M16 11.8h2.2a1.8 1.8 0 0 1 0 3.6h-1.4"/>
     <path d="M9.2 7.5c.5-1.2 1.3-1.8 1.3-3M12.5 7.5c.5-1.2 1.3-1.8 1.3-3" stroke-width="1.35"/>`
  ),

  // Structures (StructureType)
  campfire: wrap(
    `<path d="M4.5 19.5l4-4M19.5 19.5l-4-4M5.5 17l13 3M18.5 17l-13 3"/>
     <path d="M12 3c2.4 2.7 4.3 4.6 4.3 7.2a4.3 4.3 0 1 1-8.6 0c0-2 1.2-3.6 2.5-4.9.2 1.2.9 2 1.8 2.3.4-1.5.4-3.1 0-4.6z"/>`
  ),
  shelter: wrap(
    `<path d="M3 19L12 5l9 14H3z"/>
     <path d="M9 19v-5.5h6V19"/>
     <path d="M12 5V3" stroke-width="1.3"/>`
  ),
  cairn: wrap(
    `<ellipse cx="12" cy="18.5" rx="6.5" ry="2.2"/>
     <ellipse cx="12" cy="14.2" rx="5" ry="1.9"/>
     <ellipse cx="12" cy="10.4" rx="3.6" ry="1.6"/>
     <ellipse cx="12" cy="7.2" rx="2.2" ry="1.3"/>`
  ),

  // Vitals
  health: wrap(
    `<path d="M12 20s-7-4.4-7-10a4.2 4.2 0 0 1 7-3.1A4.2 4.2 0 0 1 19 10c0 5.6-7 10-7 10z"/>
     <path d="M9.5 11h5M12 8.5v5" stroke-width="1.6"/>`
  ),
  stamina: wrap(
    `<path d="M13.5 3L5.5 13h5.8L10.5 21l8.5-10.5h-6.2L13.5 3z"/>`
  ),
  warmth: wrap(
    `<path d="M12 3c2.3 2.6 4.2 4.5 4.2 7.1a4.2 4.2 0 1 1-8.4 0c0-1.9 1.2-3.5 2.5-4.8.2 1.2.9 1.9 1.7 2.2.4-1.4.4-2.9 0-4.5z"/>
     <path d="M12 17.5V21"/>`
  ),
  thirst: wrap(
    `<path d="M12 3.5c3.4 4.2 6 7.2 6 10.3a6 6 0 1 1-12 0c0-3.1 2.6-6.1 6-10.3z"/>`
  ),
  hunger: wrap(
    `<path d="M4 13.5h16c-.6 4.1-3.7 6.5-8 6.5s-7.4-2.4-8-6.5z"/>
     <path d="M8.5 10.5c.6-2.8 2.1-4.5 3.5-4.5s2.9 1.7 3.5 4.5"/>
     <path d="M12 6V3.5" stroke-width="1.4"/>`
  ),
  breath: wrap(
    `<circle cx="8.5" cy="14.5" r="3.2"/>
     <circle cx="15.8" cy="9.5" r="2.4"/>
     <circle cx="13.8" cy="16.5" r="1.6"/>`
  ),

  // Weather & Time
  clear: wrap(
    `<circle cx="12" cy="12" r="4"/>
     <path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6"/>`
  ),
  misty: wrap(
    `<path d="M4 9.5h13.5a2.5 2.5 0 1 0-2.3-3.4"/>
     <path d="M3.5 13.5h17"/>
     <path d="M6 17.5h12.5"/>`
  ),
  overcast: wrap(
    `<path d="M7.5 17.5h10.2a3.7 3.7 0 0 0 .6-7.4 5.2 5.2 0 0 0-10-1.5 3.9 3.9 0 0 0-.8 8.9z"/>`
  ),
  rain: wrap(
    `<path d="M7.5 14.5h10a3.5 3.5 0 0 0 .5-7 5 5 0 0 0-9.6-1.4 3.7 3.7 0 0 0-.9 8.4z"/>
     <path d="M8.5 17.5l-1 2.8M12.5 17.5l-1 2.8M16.5 17.5l-1 2.8"/>`
  ),
  storm: wrap(
    `<path d="M7.5 13.5h10a3.5 3.5 0 0 0 .5-7 5 5 0 0 0-9.6-1.4 3.7 3.7 0 0 0-.9 8.4z"/>
     <path d="M12.8 13l-2.6 4h3.4l-2 4.5"/>`
  ),
  dawn: wrap(
    `<path d="M3 18h18"/>
     <path d="M6.5 15.5a5.5 5.5 0 0 1 11 0"/>
     <path d="M12 6.5v2.2M6.2 10.4l1.6 1.5M17.8 10.4l-1.6 1.5"/>`
  ),
  morning: wrap(
    `<circle cx="12" cy="10.5" r="3.4"/>
     <path d="M12 3.2v2M4.8 10.5h2M17.2 10.5h2M6.9 5.4l1.4 1.4M17.1 5.4l-1.4 1.4"/>
     <path d="M4 18.5h16" stroke-width="1.35" opacity="0.65"/>`
  ),
  golden_hour: wrap(
    `<path d="M3 18h18"/>
     <path d="M6.5 16a5.5 5.5 0 0 1 11 0"/>
     <path d="M8 7.5l4-3 4 3"/>`
  ),
  dusk: wrap(
    `<path d="M3 18h18"/>
     <path d="M6.5 16a5.5 5.5 0 0 1 11 0"/>
     <path d="M9.5 5.5L12 8l2.5-2.5"/>`
  ),
  night: wrap(
    `<path d="M18.5 14.2A7.5 7.5 0 1 1 9.8 4.5a6 6 0 0 0 8.7 9.7z"/>
     <path d="M16.5 5.5v2.2M15.4 6.6h2.2" stroke-width="1.4"/>`
  ),

  // HUD & UI
  compass: wrap(
    `<circle cx="12" cy="12" r="8.5"/>
     <polygon points="14.8,9.2 13,13 9.2,14.8 11,11" fill="currentColor" stroke-width="1.2"/>`
  ),
  backpack: wrap(
    `<path d="M6 9a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v9a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V9z"/>
     <path d="M9 5V3.5h6V5"/>
     <rect x="9" y="12.5" width="6" height="4.5" rx="1"/>`
  ),
  map: wrap(
    `<polygon points="3.5,6.5 9,4.5 15,6.5 20.5,4.5 20.5,17.5 15,19.5 9,17.5 3.5,19.5"/>
     <path d="M9 4.5v13M15 6.5v13"/>`
  ),
  camera: wrap(
    `<path d="M4 8.5h3.2l1.5-2h6.6l1.5 2H20a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z"/>
     <circle cx="12" cy="13.5" r="3.3"/>`
  ),
  settings: wrap(
    `<circle cx="12" cy="12" r="3"/>
     <path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M18.4 5.6l-1.8 1.8M7.4 16.6l-1.8 1.8"/>`
  ),
  flame_lit: wrap(
    `<path d="M12 3.5c2.4 2.8 4.4 4.8 4.4 7.5a4.4 4.4 0 1 1-8.8 0c0-2 1.3-3.7 2.6-5.1.2 1.3 1 2.1 1.8 2.4.4-1.5.4-3.2 0-4.8z"/>`
  ),
  lock: wrap(
    `<rect x="5.5" y="10.5" width="13" height="9.5" rx="2"/>
     <path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3"/>`
  ),
  check: wrap(`<polyline points="4.5,12.5 9.5,17.5 19.5,6.5" stroke-width="2"/>`),
  close: wrap(`<path d="M6 6l12 12M18 6L6 18"/>`),
  sparkles: wrap(
    `<path d="M12 3l1.8 4.8L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.7L12 3z"/>
     <path d="M18.5 14.5l.9 2.3 2.3.9-2.3.9-.9 2.3-.9-2.3-2.3-.9 2.3-.9.9-2.3z"/>`
  ),
  warning: wrap(
    `<path d="M12 3.5L21.5 20H2.5L12 3.5z"/>
     <path d="M12 10v4.5M12 17.2v.4" stroke-width="1.8"/>`
  ),
  download: wrap(
    `<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5"/>
     <path d="M4.5 18.5h15"/>`
  ),
  eye: wrap(
    `<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/>
     <circle cx="12" cy="12" r="2.8"/>`
  ),
  letterbox: wrap(
    `<rect x="3" y="5" width="18" height="14" rx="1.5"/>
     <path d="M3 8.5h18M3 15.5h18"/>`
  ),
  book: wrap(
    `<path d="M4.5 5.5A2.5 2.5 0 0 1 7 3h13v16H7a2.5 2.5 0 0 0-2.5 2V5.5z"/>
     <path d="M4.5 18.5A2.5 2.5 0 0 1 7 16h13"/>
     <path d="M9 8h7M9 12h5"/>`
  ),
  arrow_right: wrap(`<path d="M5 12h14M13 6l6 6-6 6"/>`),
  skull: wrap(
    `<path d="M6 11.5a6 6 0 1 1 12 0c0 2.2-1.2 3.8-3 4.5V19a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-3c-1.8-.7-3-2.3-3-4.5z"/>
     <circle cx="9.5" cy="11.5" r="1.3" fill="currentColor" stroke="none"/>
     <circle cx="14.5" cy="11.5" r="1.3" fill="currentColor" stroke="none"/>`
  ),
  fire_nearby: wrap(
    `<path d="M12 3.5c2.1 2.4 3.8 4.2 3.8 6.7a3.8 3.8 0 1 1-7.6 0c0-1.8 1.1-3.2 2.3-4.4.2 1.1.8 1.8 1.6 2.1.4-1.4.3-2.8-.1-4.4z"/>
     <path d="M4 20h16" stroke-width="1.5" opacity="0.6"/>`
  ),
  eye_off: wrap(
    `<path d="M3 3l18 18"/>
     <path d="M10.5 6.2A9.5 9.5 0 0 1 21.5 12a13.4 13.4 0 0 1-3 3.4M6.4 6.8A13.3 13.3 0 0 0 2.5 12s3.5 6 9.5 6c1.7 0 3.2-.4 4.5-1.1"/>`
  ),
} as const;

export function iconForTool(slot: ToolSlot): string {
  return ICONS[slot] ?? ICONS.hands;
}

export function iconForItem(id: ItemId): string {
  switch (id) {
    case 'wood':
      return ICONS.wood;
    case 'stick':
      return ICONS.stick;
    case 'stone':
      return ICONS.stone;
    case 'flint':
      return ICONS.flint;
    case 'berry':
      return ICONS.berry;
    case 'mushroom':
      return ICONS.mushroom;
    case 'herb':
      return ICONS.herb;
    case 'raw_meat':
      return ICONS.raw_meat;
    case 'cooked_meat':
      return ICONS.cooked_meat;
    case 'raw_fish':
      return ICONS.raw_fish;
    case 'cooked_fish':
      return ICONS.cooked_fish;
    case 'axe':
      return ICONS.axe;
    case 'bow':
      return ICONS.bow;
    case 'arrow':
      return ICONS.arrow;
    case 'torch':
      return ICONS.torch;
    case 'canteen':
      return ICONS.canteen;
    case 'boiled_water':
      return ICONS.boiled_water;
    default:
      return ICONS.backpack;
  }
}

export function iconForStructure(type: StructureType): string {
  return ICONS[type] ?? ICONS.campfire;
}

export function iconForRecipe(id: RecipeId): string {
  switch (id) {
    case 'axe':
      return ICONS.axe;
    case 'arrows':
      return ICONS.arrow;
    case 'torch':
      return ICONS.torch;
    case 'canteen':
      return ICONS.canteen;
    case 'campfire':
      return ICONS.campfire;
    case 'shelter':
      return ICONS.shelter;
    case 'cairn':
      return ICONS.cairn;
    case 'boiled_water':
      return ICONS.boiled_water;
    case 'cook_meat':
      return ICONS.cooked_meat;
    case 'cook_fish':
      return ICONS.cooked_fish;
    case 'herb_poultice':
      return ICONS.herb;
    default:
      return ICONS.backpack;
  }
}

export function iconForWeather(w: WeatherType): string {
  return ICONS[w] ?? ICONS.clear;
}

export function iconForTimePreset(p: TimeOfDayPreset): string {
  if (p === 'dawn') return ICONS.dawn;
  if (p === 'morning') return ICONS.morning;
  if (p === 'noon') return ICONS.clear;
  if (p === 'golden_hour') return ICONS.golden_hour;
  if (p === 'dusk') return ICONS.dusk;
  return ICONS.night;
}
