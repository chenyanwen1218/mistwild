import type { ItemId, RecipeId, StructureType, TimeOfDayPreset, ToolSlot, WeatherType } from '../types/game';

const SVG_LINE_OPEN = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">`;
const SVG_ILLUST_OPEN = `<svg class="mw-svg-illust" viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">`;

function lineSvg(inner: string): string {
  return `${SVG_LINE_OPEN}${inner}</svg>`;
}

function illustSvg(inner: string): string {
  return `${SVG_ILLUST_OPEN}${inner}</svg>`;
}

export const ICONS = {
  // Brand Crest: layered alpine ridge + snowcap + golden sun + pine mist line
  crest: illustSvg(
    `<path d="M2 19.5L8.5 8.5L12.2 13.8L16.2 6.2L22 19.5Z" fill="#1b2b23" stroke="#e8a855" stroke-width="1.45" stroke-linejoin="round"/>
     <path d="M6.3 12.3L8.5 8.5L10.8 12.4L9.4 11.6L8.5 12.6L7.6 11.6Z" fill="#f4ecdc" opacity="0.92"/>
     <path d="M14.1 10.2L16.2 6.2L18.5 10.3L16.8 9.2L15.8 10.3L15 9.4Z" fill="#f4ecdc" opacity="0.95"/>
     <circle cx="18.4" cy="5.4" r="2.1" fill="#f4bf6c" opacity="0.9"/>
     <path d="M2.5 16.3c2.2 0 3.3 1.1 5.5 1.1s3.3-1.1 5.5-1.1 3.3 1.1 5.5 1.1c1.6 0 2.4-.5 3-.8" stroke="#9ec5d6" stroke-width="1.2" opacity="0.8"/>
     <path d="M4 19.5h16" stroke="#e8a855" stroke-width="1.35"/>`
  ),

  // =========================================================================
  // TOOLS (ToolSlot) — Warm Shaded Expedition Illustrations
  // =========================================================================
  hands: illustSvg(
    `<path d="M7.6 11.5V6.8a1.5 1.5 0 0 1 3 0v4.1V5.2a1.5 1.5 0 0 1 3 0v5.7V6.6a1.5 1.5 0 0 1 3 0v6.2-2.1a1.5 1.5 0 0 1 3 0v3.1c0 3.8-2.4 6.2-6.2 6.2h-2.4c-2.8 0-4.8-1.6-5.8-4L3.8 13a1.45 1.45 0 0 1 2.45-1.45L7.6 13.1v-1.6z" fill="#a8764c" stroke="#1c140e" stroke-width="1.15"/>
     <path d="M6.5 14.2c1.2 2.6 3.1 4 5.8 4h1.2c2.2 0 3.8-1 4.6-2.6-1.5.6-3.2.7-4.7.1-2-.8-3.8-1.5-6.9-1.5z" fill="#d3a173" opacity="0.7"/>
     <path d="M8 17.5c1.2 1.1 2.6 1.6 4.6 1.6h1.6v2.1H9.4L8 17.5z" fill="#5c3c26" stroke="#1c140e" stroke-width="0.9"/>`
  ),

  axe: illustSvg(
    `<path d="M4.2 20.4L13.8 9.6l2.1 1.9L6.3 22.2z" fill="#9e6b3f" stroke="#1b130d" stroke-width="1.1"/>
     <path d="M5.3 19.6l8.2-9.2" stroke="#d4a06a" stroke-width="1" opacity="0.75"/>
     <path d="M10.6 10.2l3.1 2.7" stroke="#d9c29a" stroke-width="1.4"/>
     <path d="M11.6 8.6l2.1 1.9" stroke="#c5ad84" stroke-width="1.3"/>
     <path d="M11.8 4.2l7.6 4.4c.6.35.8 1.05.45 1.65l-2.1 3.55c-.35.6-1.1.78-1.7.43l-6.8-4.1 2.55-5.93z" fill="#4c5963" stroke="#151a1f" stroke-width="1.1" stroke-linejoin="round"/>
     <path d="M11.8 4.2l2.1 1.2-2.3 5.5-2.25-1.27L11.8 4.2z" fill="#d8e2ea"/>
     <path d="M18.2 9.4l1.2.7-1.7 2.9-1.2-.7 1.7-2.9z" fill="#eff5fa" opacity="0.88"/>`
  ),

  bow: illustSvg(
    `<path d="M6.2 3.2C14.8 6.2 15.1 17.8 6.2 20.8" stroke="#1d140d" stroke-width="3.4"/>
     <path d="M6.2 3.2C14.8 6.2 15.1 17.8 6.2 20.8" stroke="#b87b45" stroke-width="2.1"/>
     <path d="M6.5 4.4C13.3 7 13.6 16.8 6.5 19.6" stroke="#e3b27c" stroke-width="0.85" opacity="0.85"/>
     <path d="M6.2 3.8L6.2 20.2" stroke="#efe6d6" stroke-width="1.05"/>
     <path d="M12.2 9.8c.5 1.4.5 3 0 4.4" stroke="#5e3922" stroke-width="2.2"/>
     <path d="M3.2 12h15.6" stroke="#d7c09c" stroke-width="1.35"/>
     <polygon points="17.6,12 14.8,10.1 15.6,12 14.8,13.9" fill="#cfdce6" stroke="#1d242b" stroke-width="0.8"/>
     <path d="M3.2 12.9l2.3-1.3v1.3H3.2z" fill="#c95044"/>`
  ),

  torch: illustSvg(
    `<path d="M10.8 12.8l.6 8.5h2.2l.6-8.5z" fill="#8d5b34" stroke="#1b120c" stroke-width="1.05"/>
     <path d="M10.1 14.2h3.8v2.5h-3.8z" fill="#6b472d" stroke="#1b120c" stroke-width="0.9"/>
     <path d="M12 2.2c2.1 2.3 4.3 4.4 4.3 7.1a4.3 4.3 0 1 1-8.6 0c0-1.9 1.1-3.5 2.3-4.8.2 1.3.9 2.1 1.8 2.4.4-1.5.5-3.1.2-4.7z" fill="#e8642a" stroke="#241209" stroke-width="1"/>
     <path d="M12 5.3c1.2 1.4 2.3 2.6 2.3 4.1a2.3 2.3 0 1 1-4.6 0c0-1 .6-1.9 1.2-2.5.2.8.6 1.2 1 1.4.2-1 .2-2-.1-3z" fill="#f8bc58"/>
     <circle cx="12" cy="10.4" r="1.2" fill="#fff4d2"/>`
  ),

  canteen: illustSvg(
    `<defs>
       <linearGradient id="mwGradCanteen" x1="0" y1="0" x2="1" y2="1">
         <stop offset="0%" stop-color="#b97c4e"/>
         <stop offset="55%" stop-color="#8c5530"/>
         <stop offset="100%" stop-color="#5e361d"/>
       </linearGradient>
     </defs>
     <path d="M14.8 4.5h2.6c1.4 0 2.3 1 2.3 2.4v6.4" stroke="#a6744c" stroke-width="1.75"/>
     <rect x="9.2" y="3.2" width="5.6" height="3.3" rx="1" fill="#e0b05c" stroke="#1a130b" stroke-width="1"/>
     <path d="M8.2 6.4h7.6c2 0 3.4 1.7 3.4 3.7v7.2c0 2.1-1.6 3.7-3.7 3.7H8.5c-2.1 0-3.7-1.6-3.7-3.7v-7.2c0-2 1.4-3.7 3.4-3.7z" fill="url(#mwGradCanteen)" stroke="#1b120c" stroke-width="1.1"/>
     <path d="M6.4 8.8c.4-1 1.2-1.5 2.2-1.5h6.8c1.2 0 2.1.7 2.4 1.8-2.8-.7-8.2-.8-11.4-.3z" fill="#dca274" opacity="0.72"/>
     <path d="M5.6 15.6c2.8 1 9.8 1 12.8 0" stroke="#e5b98a" stroke-width="0.9" stroke-dasharray="1.6 1.4" opacity="0.7"/>
     <path d="M12 9.8c1.9 2.1 3.1 3.5 3.1 4.9a3.1 3.1 0 1 1-6.2 0c0-1.4 1.2-2.8 3.1-4.9z" fill="#63b8d1" stroke="#10242b" stroke-width="0.9"/>
     <circle cx="11.1" cy="14.5" r="0.75" fill="#e0f6ff"/>`
  ),

  // =========================================================================
  // ITEMS (ItemId + New Survival/Clothing Items) — Multi-Tone Illustrated Art
  // =========================================================================
  wood: illustSvg(
    `<path d="M3.2 15.2L13.8 4.8l5.1 5.1L8.3 20.3z" fill="#8c5a35" stroke="#1b120c" stroke-width="1.1" stroke-linejoin="round"/>
     <path d="M4.4 14.5l9.6-9.3 1.9 1.9-9.6 9.3z" fill="#ab7548"/>
     <path d="M7.6 13.3l3.2 3.1M10.6 10.3l3.2 3.1" stroke="#54331c" stroke-width="1.05"/>
     <circle cx="16.4" cy="7.4" r="3.1" fill="#d9aa74" stroke="#1b120c" stroke-width="1.05"/>
     <circle cx="16.4" cy="7.4" r="1.65" stroke="#9a6539" stroke-width="0.85"/>
     <circle cx="16.4" cy="7.4" r="0.65" fill="#8c5a35"/>`
  ),

  stick: illustSvg(
    `<path d="M3.8 19.6L17.8 4.4" stroke="#1b120c" stroke-width="3"/>
     <path d="M3.8 19.6L17.8 4.4" stroke="#a67448" stroke-width="1.8"/>
     <path d="M10.4 12.6l4.2 3.1" stroke="#1b120c" stroke-width="2.4"/>
     <path d="M10.4 12.6l4.2 3.1" stroke="#b88759" stroke-width="1.35"/>
     <path d="M13.8 9.1l2.5-4.1" stroke="#1b120c" stroke-width="2.1"/>
     <path d="M13.8 9.1l2.5-4.1" stroke="#c49566" stroke-width="1.15"/>
     <circle cx="17.9" cy="4.4" r="1" fill="#e8caa0"/>`
  ),

  stone: illustSvg(
    `<path d="M3.8 16.2l2.6-8.2 7.4-3.6 6.3 5.1.7 6.4-6.8 3.4z" fill="#7b848c" stroke="#161b20" stroke-width="1.1" stroke-linejoin="round"/>
     <path d="M6.4 8l7.4-3.6 1.1 6.5-4.3 2.2z" fill="#a6b0b8"/>
     <path d="M14.9 10.9l5.2-1.4.7 6.4-6.8 3.4z" fill="#525c64"/>
     <path d="M6.4 8l4.2 5.1-6.8 3.1z" fill="#8f9aa3"/>
     <path d="M9.5 7.2l2.8-.9" stroke="#e2ebf2" stroke-width="1.2"/>
     <path d="M4.8 16.2c1.5-.6 2.8-.4 3.6.5-.8.6-2.1.7-3.3.2z" fill="#6d8a57" opacity="0.85"/>`
  ),

  flint: illustSvg(
    `<path d="M4.8 16.8L8.6 4.4l10.4 3.4-2.5 10.8-7.8 2.2z" fill="#2e3842" stroke="#0f1418" stroke-width="1.1" stroke-linejoin="round"/>
     <path d="M8.6 4.4l4.2 7.2L19 7.8z" fill="#526475"/>
     <path d="M12.8 11.6l6.2-3.8-2.5 10.8z" fill="#1f2830"/>
     <path d="M8.6 4.4l4.2 7.2-7 4.5z" fill="#3f4d5a"/>
     <path d="M9.1 5.8l2.2 3.8M15.8 8.8l1.8-.6" stroke="#c8dce8" stroke-width="1.1"/>
     <circle cx="18.7" cy="4.6" r="1.1" fill="#f6c87e" opacity="0.9"/>`
  ),

  berry: illustSvg(
    `<path d="M12 9.4c.2-2.8 2-4.3 4.6-4.6-.4 2.4-2.1 4.1-4.6 4.6z" fill="#5d8a4c" stroke="#1a2614" stroke-width="0.9"/>
     <path d="M12 9.4c-.8-2.2-2.5-3.4-4.8-3.3.5 2.1 2.2 3.3 4.8 3.3z" fill="#74a15e" stroke="#1a2614" stroke-width="0.9"/>
     <circle cx="8.6" cy="13.2" r="3.45" fill="#c5333f" stroke="#240a0d" stroke-width="1"/>
     <circle cx="15.4" cy="12.6" r="3.25" fill="#dc434e" stroke="#240a0d" stroke-width="1"/>
     <circle cx="12" cy="17.1" r="3.25" fill="#b42634" stroke="#240a0d" stroke-width="1"/>
     <circle cx="7.6" cy="12.1" r="1" fill="#ffccd1"/>
     <circle cx="14.5" cy="11.5" r="0.95" fill="#ffd6da"/>
     <circle cx="11.1" cy="16" r="0.9" fill="#ffccd1"/>`
  ),

  mushroom: illustSvg(
    `<path d="M9.8 12.6l-.6 6.1c0 1 1.1 1.6 2.8 1.6s2.8-.6 2.8-1.6l-.6-6.1z" fill="#eadbc2" stroke="#1d160e" stroke-width="1"/>
     <path d="M10.2 13.8c.8.5 2.8.5 3.6 0" stroke="#c4b093" stroke-width="1"/>
     <path d="M4.2 12.7C4.2 8 7.5 4.4 12 4.4s7.8 3.6 7.8 8.3c0 .8-3.4 1.2-7.8 1.2s-7.8-.4-7.8-1.2z" fill="#b97245" stroke="#1d120b" stroke-width="1.1"/>
     <path d="M5.6 10.4C6.8 7.2 9.2 5.6 12 5.6c2.2 0 4.2 1 5.5 3-2.7-1.1-8.6-1.1-11.9 1.8z" fill="#d9986a" opacity="0.72"/>
     <circle cx="8.5" cy="9.2" r="1.15" fill="#f2e2ca"/>
     <circle cx="14.8" cy="8.4" r="1.2" fill="#f2e2ca"/>
     <circle cx="11.9" cy="10.4" r="0.85" fill="#f2e2ca"/>`
  ),

  herb: illustSvg(
    `<path d="M12 21.5V9.4" stroke="#294422" stroke-width="1.8"/>
     <path d="M12 14.8c-4.2 0-6.8-2.4-6.8-6.4 4.1 0 6.8 2.3 6.8 6.4z" fill="#6ea658" stroke="#1b2b14" stroke-width="0.95"/>
     <path d="M12 11.4c4.1 0 6.6-2.4 6.6-6.4-3.9 0-6.6 2.3-6.6 6.4z" fill="#82ba68" stroke="#1b2b14" stroke-width="0.95"/>
     <path d="M12 18.8c3.1 0 5.1-1.8 5.1-4.9-3 0-5.1 1.8-5.1 4.9z" fill="#5a9148" stroke="#1b2b14" stroke-width="0.9"/>
     <path d="M11.8 5.6c1.1-1.2 2.6-1.4 3.6-.4.9 1 .6 2.5-.5 3.4-1.1.9-2.5.7-3.3-.3-.7-.9-.6-2 .2-2.7z" fill="#f0c769" stroke="#2c2110" stroke-width="0.8"/>`
  ),

  raw_meat: illustSvg(
    `<path d="M5.8 10.4c1.8-4.6 6.8-6.2 10.8-3.8 3.6 2.2 4.7 6.5 2.1 9.9-2.4 3.2-7.1 4-10.5 1.9-2.8-1.8-3.9-5.2-2.4-8z" fill="#b93b42" stroke="#220c0e" stroke-width="1.1"/>
     <path d="M7.8 10.6c1.5-2.7 5-3.6 7.6-2.1 2.4 1.4 3.1 4.1 1.5 6.4-1.5 2.2-4.7 2.8-7 1.4-2-1.2-3-3.5-2.1-5.7z" fill="#d9575e"/>
     <circle cx="11.9" cy="12.4" r="2.1" fill="#f2e3d3" stroke="#3b1819" stroke-width="0.9"/>
     <path d="M9.6 9.8c1.2-.6 2.6-.6 3.8.2" stroke="#f7d8d2" stroke-width="0.9" opacity="0.8"/>`
  ),

  cooked_meat: illustSvg(
    `<path d="M5.2 13.4c0-3.7 3-6.6 6.8-6.6s6.8 2.9 6.8 6.6-3 5.3-6.8 5.3-6.8-1.6-6.8-5.3z" fill="#9e542e" stroke="#1f110a" stroke-width="1.1"/>
     <path d="M6.8 12.6c.5-2.4 2.6-4.1 5.2-4.1s4.8 1.6 5.3 4c-2.5-1-7.6-1.1-10.5.1z" fill="#c97947"/>
     <path d="M8.2 13.2l2.6 2.8M11.2 11.9l2.8 3M14.2 11.6l2.3 2.5" stroke="#4a220f" stroke-width="1.2"/>
     <path d="M10 5.6c.5-1.2 1.2-1.7 1.2-2.6M14 5.3c.5-1.1 1.1-1.6 1.1-2.3" stroke="#f6d2a0" stroke-width="1.2" opacity="0.85"/>`
  ),

  raw_fish: illustSvg(
    `<path d="M3.4 12c2.6-4.1 6.4-6.2 10.2-6.2 3 0 5.3 2 6.8 4.3l2.2-2.4v8.6l-2.2-2.2c-1.5 2.3-3.8 4.1-6.8 4.1-3.8 0-7.6-2.1-10.2-6.2z" fill="#69a5b8" stroke="#10242d" stroke-width="1.05"/>
     <path d="M4.6 12c2.4-2.5 5.8-3.7 9.1-3.7 2.2 0 4 1 5.2 2.4-2.9-.8-10.2-.7-14.3 1.3z" fill="#b4dce8"/>
     <path d="M11.2 6.2l1.8-2.2 1.1 2.3z" fill="#4d8698" stroke="#10242d" stroke-width="0.7"/>
     <circle cx="7.8" cy="11.1" r="1" fill="#12232b"/>
     <circle cx="8.1" cy="10.8" r="0.35" fill="#fff"/>`
  ),

  cooked_fish: illustSvg(
    `<path d="M3.2 15.2h17.6" stroke="#8d5e39" stroke-width="1.65"/>
     <path d="M4.6 13.8c2.1-3.4 5.2-5.4 8.6-5.4 2.6 0 4.7 1.6 5.8 3.5l1.8-2v6.2l-1.8-1.8c-1.1 1.7-2.9 2.7-5.1 2.7-3.6 0-7-1.2-9.3-3.2z" fill="#d18a48" stroke="#241309" stroke-width="1.05"/>
     <path d="M6.4 13.4c2-2.1 4.6-3.2 7.1-3.2 1.9 0 3.4.9 4.2 2-3.1-.8-8.2-.6-11.3 1.2z" fill="#efb972"/>
     <path d="M9.8 6.4c.5-1.2 1.2-1.7 1.2-2.5M13.4 6.1c.5-1.1 1.1-1.6 1.1-2.3" stroke="#fae0b8" stroke-width="1.15"/>`
  ),

  arrow: illustSvg(
    `<path d="M4.2 20.2L17.6 6.8" stroke="#1b120c" stroke-width="2.2"/>
     <path d="M4.2 20.2L17.6 6.8" stroke="#cfa472" stroke-width="1.2"/>
     <polygon points="15.4,5 20,4 19,8.6" fill="#bac8d4" stroke="#161e26" stroke-width="0.95"/>
     <path d="M3.8 16.4l.2 3.6 3.6.2z" fill="#c95044" stroke="#210b0a" stroke-width="0.8"/>
     <path d="M6.6 13.8l.2 3.3 3.3.2z" fill="#e8dec8" stroke="#1f1a12" stroke-width="0.7"/>`
  ),

  boiled_water: illustSvg(
    `<path d="M15.8 11.8h2.3a2.1 2.1 0 0 1 0 4.2h-1.5" stroke="#1b2328" stroke-width="2.2"/>
     <path d="M15.8 11.8h2.3a2.1 2.1 0 0 1 0 4.2h-1.5" stroke="#9eaab3" stroke-width="1.1"/>
     <path d="M5.6 9.8h10.8l1.1 8.5a2 2 0 0 1-2 2.2H6.5a2 2 0 0 1-2-2.2L5.6 9.8z" fill="#7a8b96" stroke="#151d22" stroke-width="1.1"/>
     <path d="M5.4 9.8c1.4-1.2 9.8-1.2 11.2 0s-1.8 2.1-5.6 2.1-6.8-.9-5.6-2.1z" fill="#7ec4d8" stroke="#1a2e36" stroke-width="0.9"/>
     <path d="M7.2 13.2h7.6v4.8H7.2z" fill="#91a3af" opacity="0.45"/>
     <path d="M8.8 7.4c.6-1.3 1.3-1.9 1.3-3.2M12.4 7.2c.6-1.2 1.3-1.8 1.3-2.9" stroke="#eef6fa" stroke-width="1.25"/>`
  ),

  // New Survival & Warm Clothing Illustrated Icons (Warm Hand-Crafted Expedition Art)
  deer_hide: illustSvg(
    `<defs>
       <linearGradient id="mwGradHide" x1="0" y1="0" x2="1" y2="1">
         <stop offset="0%" stop-color="#d8a474"/>
         <stop offset="55%" stop-color="#b37d4f"/>
         <stop offset="100%" stop-color="#8a5833"/>
       </linearGradient>
     </defs>
     <path d="M5.4 5.2l3.2.8 3.4-1.8 3.4 1.8 3.2-.8-1.1 4.4 2.1 4.6-3.6 1.3-.9 4.4-3.1-1.6-3.1 1.6-.9-4.4-3.6-1.3 2.1-4.6-1.1-4.4z" fill="url(#mwGradHide)" stroke="#1f150d" stroke-width="1.05"/>
     <path d="M7.8 10.2l4.2-2.6 4.2 2.6-1.2 4.6h-6z" fill="#e2b68a"/>
     <path d="M10.2 13.8h3.6" stroke="#fff0da" stroke-width="1.35"/>
     <path d="M6.8 7.1l2.1 1M17.2 7.1l-2.1 1" stroke="#f4d8b6" stroke-width="0.95" opacity="0.8"/>`
  ),

  deer_cloak: illustSvg(
    `<defs>
       <linearGradient id="mwGradCloak" x1="0" y1="0" x2="0.8" y2="1">
         <stop offset="0%" stop-color="#cb8c59"/>
         <stop offset="58%" stop-color="#9e6138"/>
         <stop offset="100%" stop-color="#734322"/>
       </linearGradient>
     </defs>
     <path d="M12 3.8c-3.1 0-5.4 1.8-6.3 4.6L3.5 18.8c-.2.9.4 1.6 1.4 1.6h14.2c1 0 1.6-.7 1.4-1.6L18.3 8.4C17.4 5.6 15.1 3.8 12 3.8z" fill="url(#mwGradCloak)" stroke="#1c120b" stroke-width="1.1"/>
     <path d="M7.6 8.8c1.3-2 2.8-2.8 4.4-2.8s3.1.8 4.4 2.8c-1.6 1-3 1.3-4.4 1.3s-2.8-.3-4.4-1.3z" fill="#f0dec6" stroke="#2b1d13" stroke-width="0.85"/>
     <path d="M5.8 17.6l12.4 0" stroke="#e8be8e" stroke-width="1.05" stroke-dasharray="1.6 1.5" opacity="0.78"/>
     <path d="M12 10v10.4" stroke="#4e2e18" stroke-width="1.25"/>
     <circle cx="12" cy="10.8" r="1.7" fill="#f4c776" stroke="#24180a" stroke-width="0.85"/>
     <circle cx="11.5" cy="10.3" r="0.55" fill="#fff6db"/>`
  ),

  alpine_poncho: illustSvg(
    `<defs>
       <linearGradient id="mwGradPoncho" x1="0" y1="0" x2="0.7" y2="1">
         <stop offset="0%" stop-color="#6f947a"/>
         <stop offset="55%" stop-color="#456652"/>
         <stop offset="100%" stop-color="#2b4537"/>
       </linearGradient>
     </defs>
     <path d="M9.2 6.2L12 3.4l2.8 2.8 4.8 3 1.6 10.8H2.8L4.4 9.2z" fill="url(#mwGradPoncho)" stroke="#131f18" stroke-width="1.1"/>
     <path d="M8.2 8.4c1.1-1.9 2.4-3 3.8-3s2.7 1.1 3.8 3c-1.4.85-2.6 1.15-3.8 1.15S9.6 9.25 8.2 8.4z" fill="#a6c4b0" stroke="#132019" stroke-width="0.8"/>
     <path d="M4 16.8c2.7.8 5.4 1.2 8 1.2s5.3-.4 8-1.2" stroke="#b4dce8" stroke-width="1.25"/>
     <path d="M5.4 13.6l1.3-.7m10.5.7l-1.3-.7" stroke="#d6eef7" stroke-width="1.1" stroke-linecap="round"/>
     <path d="M12 10.2v8" stroke="#22382b" stroke-width="1.1" stroke-dasharray="1.8 1.6"/>`
  ),

  fur_wrap: illustSvg(
    `<defs>
       <linearGradient id="mwGradWrap" x1="0" y1="0" x2="1" y2="0">
         <stop offset="0%" stop-color="#b4764a"/>
         <stop offset="50%" stop-color="#8a5431"/>
         <stop offset="100%" stop-color="#b4764a"/>
       </linearGradient>
     </defs>
     <rect x="3.8" y="8.4" width="16.4" height="7.2" rx="3.4" fill="url(#mwGradWrap)" stroke="#1c120b" stroke-width="1.05"/>
     <rect x="2.9" y="7.8" width="4.8" height="8.4" rx="2.3" fill="#f2e2cb" stroke="#241a12" stroke-width="0.95"/>
     <rect x="16.3" y="7.8" width="4.8" height="8.4" rx="2.3" fill="#f2e2cb" stroke="#241a12" stroke-width="0.95"/>
     <path d="M9.4 10.6h5.2M9.4 13.4h5.2" stroke="#f0bc78" stroke-width="1.45" stroke-linecap="round"/>
     <circle cx="12" cy="12" r="1.15" fill="#fae2b2" stroke="#2b1a0d" stroke-width="0.6"/>`
  ),

  // Empty worn-gear slot silhouettes (stitched field-guide style)
  slot_cloak_empty: lineSvg(
    `<path d="M12 3.8c-2.6 0-4.6 1.6-5.4 4.2L4.4 19.4h15.2L17.4 8c-.8-2.6-2.8-4.2-5.4-4.2z" stroke-dasharray="2.2 2"/>
     <path d="M9 8.4c1-1.4 2-2 3-2s2 .6 3 2M12 10.5v8" stroke-width="1.3" opacity="0.72"/>`
  ),
  slot_poncho_empty: lineSvg(
    `<path d="M9.4 6.2L12 3.8l2.6 2.4 4.6 2.8 1.6 10.6H3.2L4.8 9z" stroke-dasharray="2.2 2"/>
     <path d="M4.6 16.6c2.5.7 5 1 7.4 1s4.9-.3 7.4-1" stroke-width="1.3" opacity="0.72"/>`
  ),
  slot_wrap_empty: lineSvg(
    `<rect x="3.5" y="8.2" width="17" height="7.6" rx="3.5" stroke-dasharray="2.2 2"/>
     <path d="M8 10.6v2.8M16 10.6v2.8M10.6 12h2.8" stroke-width="1.3" opacity="0.72"/>`
  ),

  // Frostspire Summit Beacon Legend Crest (epic golden peak + signal fire)
  beacon_crest: illustSvg(
    `<path d="M2.2 20.2L8.2 10.6l3.8 5.4 4.1-8.4 5.7 12.6Z" fill="#241c14" stroke="#f2b964" stroke-width="1.45" stroke-linejoin="round"/>
     <path d="M6.2 13.8l2-3.2 2 3.3-1.2-.5-.8 1.1-.8-1zM14 10.4l2.1-2.8 2.1 4-1.5-.7-.9 1.1-.9-.9z" fill="#fff3d6"/>
     <path d="M16.1 2.2c1.8 1.9 3.2 3.3 3.2 5.1a3.2 3.2 0 1 1-6.4 0c0-1.5.9-2.7 1.8-3.6.15 1 .7 1.6 1.35 1.8.3-1.1.35-2.1.05-3.3z" fill="#f28b32" stroke="#2b1305" stroke-width="0.75"/>
     <path d="M16.1 4.4c.9.9 1.5 1.7 1.5 2.7a1.5 1.5 0 1 1-3 0c0-.7.4-1.3.9-1.8.1.5.35.8.7.95.15-.7.15-1.3-.05-1.85z" fill="#ffe39e"/>
     <path d="M2.5 20.2h19" stroke="#f6ca7c" stroke-width="1.5"/>
     <path d="M5 4.2l1.1 1.6M4.2 7.8l1.6.6M19.8 3.8l-1.2 1.4" stroke="#f8d28c" stroke-width="1.3" stroke-linecap="round"/>`
  ),

  // Continue Saved Expedition Icon (brass expedition lantern & trail compass)
  save_continue: illustSvg(
    `<circle cx="12" cy="11" r="6.2" fill="#2b2015" stroke="#e8a855" stroke-width="1.25"/>
     <polygon points="14.6,8.4 12.8,12.8 9.4,14.6 11.2,10.2" fill="#f7ca7c" stroke="#1e150c" stroke-width="0.7"/>
     <path d="M8 18.8h8M12 17.4v1.4" stroke="#e8a855" stroke-width="1.4" stroke-linecap="round"/>
     <circle cx="12" cy="11" r="1" fill="#fff6de"/>`
  ),

  // =========================================================================
  // STRUCTURES (StructureType) — Rich Illustrated Miniatures
  // =========================================================================
  campfire: illustSvg(
    `<ellipse cx="12" cy="19.4" rx="8.4" ry="2.4" fill="#3b444c" stroke="#14191e" stroke-width="0.95"/>
     <path d="M6.4 19.4l11.2-1.2M17.6 19.4L6.4 18.2" stroke="#7a4c2b" stroke-width="2"/>
     <path d="M12 3.1c2.5 2.8 4.6 4.9 4.6 7.7a4.6 4.6 0 1 1-9.2 0c0-2.1 1.3-3.9 2.7-5.2.2 1.3 1 2.1 1.9 2.5.4-1.6.4-3.3 0-5z" fill="#e86329" stroke="#240e05" stroke-width="1"/>
     <path d="M12 6.6c1.4 1.6 2.7 2.9 2.7 4.5a2.7 2.7 0 1 1-5.4 0c0-1.2.7-2.2 1.4-2.9.2.8.7 1.3 1.2 1.6.2-1.1.2-2.2.1-3.2z" fill="#f8c158"/>
     <circle cx="12" cy="12.4" r="1.4" fill="#fff6d6"/>`
  ),

  shelter: illustSvg(
    `<path d="M2.6 18.8L12 4.8l9.4 14H2.6z" fill="#6c4c34" stroke="#1a110b" stroke-width="1.1" stroke-linejoin="round"/>
     <path d="M3.2 17.8L12 4.8l4.2 6.3-8.4 6.7z" fill="#8d6849"/>
     <path d="M2.4 18.8h19.2" stroke="#d4a373" stroke-width="1.3"/>
     <path d="M9 18.8v-5.2h6v5.2z" fill="#211610" stroke="#140d09" stroke-width="0.9"/>
     <path d="M10.2 18.8v-4h3.6v4z" fill="#f0a14e" opacity="0.85"/>`
  ),

  cairn: illustSvg(
    `<ellipse cx="12" cy="19" rx="7.2" ry="2.1" fill="#606a73" stroke="#151a1f" stroke-width="0.95"/>
     <ellipse cx="12" cy="15.1" rx="5.6" ry="1.9" fill="#7d8891" stroke="#151a1f" stroke-width="0.95"/>
     <ellipse cx="12" cy="11.4" rx="4" ry="1.65" fill="#97a3ac" stroke="#151a1f" stroke-width="0.95"/>
     <ellipse cx="12" cy="8" rx="2.5" ry="1.4" fill="#b8c4cc" stroke="#151a1f" stroke-width="0.95"/>
     <circle cx="16.8" cy="5.4" r="1.2" fill="#f2b660"/>`
  ),

  // =========================================================================
  // VITALS — Rich Multi-Tone Shaded Icons
  // =========================================================================
  health: illustSvg(
    `<path d="M12 20.4S4.2 15.6 4.2 9.9A4.6 4.6 0 0 1 12 6.6a4.6 4.6 0 0 1 7.8 3.3c0 5.7-7.8 10.5-7.8 10.5z" fill="#cf534b" stroke="#240a09" stroke-width="1"/>
     <path d="M12 19.4s-6.6-4.2-6.6-9.2c0-1.4.7-2.6 1.8-3.1 2.2 2.8 6.4 2.8 8.6 0 1.1.5 1.8 1.7 1.8 3.1 0 5-5.6 9.2-5.6 9.2z" fill="#e8786d" opacity="0.55"/>
     <path d="M9.6 11.3h4.8M12 8.9v4.8" stroke="#fff4f0" stroke-width="1.6"/>`
  ),

  stamina: illustSvg(
    `<path d="M13.8 2.8L5.4 13.2h5.9L10.3 21.2l8.8-10.8h-6.3L13.8 2.8z" fill="#e5b55a" stroke="#241a08" stroke-width="1" stroke-linejoin="round"/>
     <path d="M13.2 4.6L7.6 12h4.4l-.8 5.4 5.6-6.9h-4.2l.6-5.9z" fill="#fbe2a1"/>`
  ),

  warmth: illustSvg(
    `<path d="M12 3c2.4 2.7 4.3 4.7 4.3 7.4a4.3 4.3 0 1 1-8.6 0c0-2 1.3-3.7 2.6-5 .2 1.2.9 2 1.7 2.3.4-1.4.4-2.9 0-4.7z" fill="#eb8739" stroke="#241006" stroke-width="1"/>
     <circle cx="12" cy="16.4" r="2.2" fill="#f7b85c" stroke="#241006" stroke-width="0.9"/>
     <path d="M12 18.5v3" stroke="#f7c97a" stroke-width="1.4"/>`
  ),

  thirst: illustSvg(
    `<path d="M12 3.4c3.5 4.4 6.1 7.4 6.1 10.6a6.1 6.1 0 1 1-12.2 0c0-3.2 2.6-6.2 6.1-10.6z" fill="#5ca9c0" stroke="#0e252d" stroke-width="1"/>
     <path d="M10 11.4c-1.3 1.2-2 2.4-2 3.7 0 1.7 1 2.9 2.4 3.3-1-1.6-1.2-4.1-.4-7z" fill="#d6f2fa" opacity="0.8"/>`
  ),

  hunger: illustSvg(
    `<path d="M3.8 13.2h16.4c-.7 4.3-3.9 6.8-8.2 6.8s-7.5-2.5-8.2-6.8z" fill="#829e65" stroke="#141f0e" stroke-width="1.05"/>
     <path d="M5 14.5h14c-1.1 2.4-3.6 4-7 4s-5.9-1.6-7-4z" fill="#a8c486" opacity="0.7"/>
     <path d="M8.2 10.4c.6-2.8 2.2-4.6 3.8-4.6s3.2 1.8 3.8 4.6" stroke="#d8b57c" stroke-width="1.6"/>
     <path d="M12 5.8V3" stroke="#d8b57c" stroke-width="1.4"/>`
  ),

  breath: illustSvg(
    `<circle cx="8.2" cy="14.8" r="3.4" fill="#7fc2d8" stroke="#0e222b" stroke-width="0.95"/>
     <circle cx="16" cy="9.2" r="2.7" fill="#a8dcec" stroke="#0e222b" stroke-width="0.95"/>
     <circle cx="13.8" cy="17" r="1.8" fill="#c9eef8" stroke="#0e222b" stroke-width="0.85"/>
     <circle cx="7.2" cy="13.8" r="1" fill="#eefaff"/>
     <circle cx="15.2" cy="8.3" r="0.8" fill="#eefaff"/>`
  ),

  // =========================================================================
  // WEATHER & TIME — Rich Atmospheric Multi-Tone Icons (FIXED NIGHT MOON!)
  // =========================================================================
  clear: illustSvg(
    `<circle cx="12" cy="12" r="4.4" fill="#f4b955" stroke="#3b2408" stroke-width="0.95"/>
     <circle cx="10.8" cy="10.7" r="1.6" fill="#fff2c6" opacity="0.85"/>
     <path d="M12 2.4v2.2M12 19.4v2.2M2.4 12h2.2M19.4 12h2.2M5.2 5.2l1.6 1.6M17.2 17.2l1.6 1.6M18.8 5.2l-1.6 1.6M6.8 17.2l-1.6 1.6" stroke="#f2b658" stroke-width="1.75"/>`
  ),

  night: illustSvg(
    `<path d="M18.8 14.6A7.8 7.8 0 1 1 9.6 4.2a6.2 6.2 0 0 0 9.2 10.4z" fill="#d6e7f2" stroke="#1b2d3d" stroke-width="1.05"/>
     <path d="M10.2 5.8a6.4 6.4 0 0 1 4.8 7.6c-.4-2.6-2.2-4.9-4.8-6.1z" fill="#f4fbff" opacity="0.7"/>
     <path d="M16.8 4.6l.7 1.7 1.7.7-1.7.7-.7 1.7-.7-1.7-1.7-.7 1.7-.7.7-1.7z" fill="#f6d290"/>
     <circle cx="20.2" cy="9.8" r="0.95" fill="#e8f4fc"/>
     <circle cx="6.4" cy="17.8" r="0.75" fill="#cde2f0"/>`
  ),

  night_mist: illustSvg(
    `<path d="M16.8 10.8A5.6 5.6 0 1 1 9.4 4.4a4.4 4.4 0 0 0 7.4 6.4z" fill="#cde0ec" stroke="#1a2b38" stroke-width="0.95"/>
     <path d="M3.4 14.4h13.8M4.4 17.6h15.6M7.2 20.4h10.8" stroke="#9ec5d6" stroke-width="1.65"/>`
  ),

  night_cloud: illustSvg(
    `<path d="M15.6 9.6A4.8 4.8 0 1 1 9.4 3.8a3.8 3.8 0 0 0 6.2 5.8z" fill="#d2e3ef" stroke="#182836" stroke-width="0.9"/>
     <path d="M7.2 18.4h10.6a3.8 3.8 0 0 0 .5-7.6 5.3 5.3 0 0 0-10.2-1.4 4 4 0 0 0-.9 9z" fill="#4a5d6e" stroke="#121b24" stroke-width="1"/>
     <path d="M7.6 12.2c1.4-1.6 3.4-2.2 5.4-1.7" stroke="#8ca4b8" stroke-width="1.1"/>`
  ),

  night_rain: illustSvg(
    `<path d="M15.4 8.8A4.4 4.4 0 1 1 9.4 3.4a3.5 3.5 0 0 0 6 5.4z" fill="#cde0ec" stroke="#182836" stroke-width="0.85"/>
     <path d="M7.1 14.2h10.4a3.5 3.5 0 0 0 .4-7 5 5 0 0 0-9.6-1.3 3.7 3.7 0 0 0-1.2 8.3z" fill="#455869" stroke="#121a22" stroke-width="1"/>
     <path d="M8.6 16.8l-1.1 3.1M12.4 16.8l-1.1 3.1M16.2 16.8l-1.1 3.1" stroke="#8ec3d8" stroke-width="1.65"/>`
  ),

  misty: illustSvg(
    `<circle cx="15.8" cy="6.8" r="2.6" fill="#ebd5a8" opacity="0.75"/>
     <path d="M4.2 10.2h13.4a2.6 2.6 0 1 0-2.4-3.6" stroke="#bfd4df" stroke-width="1.8"/>
     <path d="M3.4 14.2h17.2M6.2 18.2h12.2" stroke="#d6e6ee" stroke-width="1.8"/>`
  ),

  overcast: illustSvg(
    `<path d="M7.2 18.4h10.6a3.9 3.9 0 0 0 .5-7.8 5.4 5.4 0 0 0-10.4-1.5 4.1 4.1 0 0 0-.7 9.3z" fill="#8e9ea8" stroke="#1c262c" stroke-width="1.05"/>
     <path d="M6.4 13.2c1.4-2.4 3.6-3.4 6.2-3.2" stroke="#cedbe3" stroke-width="1.15"/>`
  ),

  rain: illustSvg(
    `<path d="M7.2 14.4h10.4a3.6 3.6 0 0 0 .4-7.2 5.1 5.1 0 0 0-9.8-1.4 3.8 3.8 0 0 0-1 8.6z" fill="#6b7f8e" stroke="#16212a" stroke-width="1"/>
     <path d="M8.4 17.2l-1.2 3.2M12.4 17.2l-1.2 3.2M16.4 17.2l-1.2 3.2" stroke="#7ec4d8" stroke-width="1.85"/>`
  ),

  storm: illustSvg(
    `<path d="M7.2 13.6h10.4a3.6 3.6 0 0 0 .4-7.2 5.1 5.1 0 0 0-9.8-1.4 3.8 3.8 0 0 0-1 8.6z" fill="#4a5664" stroke="#121820" stroke-width="1"/>
     <path d="M13 12.4l-3.1 4.5h3.4l-2 4.9 4.9-6.4h-3.5l1.3-3z" fill="#f7ca6a" stroke="#241807" stroke-width="0.7"/>`
  ),

  snow: illustSvg(
    `<path d="M7.4 13.2h9.8a3.4 3.4 0 0 0 .4-6.8 4.9 4.9 0 0 0-9.4-1.3 3.6 3.6 0 0 0-.8 8.1z" fill="#9bb4c4" stroke="#1b2933" stroke-width="0.95"/>
     <path d="M8 17.2v3.4M6.5 18l3 1.8M9.5 18l-3 1.8M15.6 17.6v2.6M14.3 18.3l2.6 1.3M16.9 18.3l-2.6 1.3" stroke="#edf8ff" stroke-width="1.35" stroke-linecap="round"/>`
  ),

  night_snow: illustSvg(
    `<path d="M16.2 10.2A5.2 5.2 0 1 1 9.2 4.2a4.1 4.1 0 0 0 7 6z" fill="#d4e6f2" stroke="#182836" stroke-width="0.9"/>
     <path d="M7.4 13.8h9.6a3.2 3.2 0 0 0 .4-6.4" fill="#4a5d6e" stroke="#121b24" stroke-width="0.95"/>
     <path d="M8.2 17.2v3.4M6.8 18l2.8 1.8M9.6 18l-2.8 1.8M15.6 17.6v2.8M14.4 18.3l2.4 1.4M16.8 18.3l-2.4 1.4" stroke="#e4f4ff" stroke-width="1.25" stroke-linecap="round"/>`
  ),

  dawn: illustSvg(
    `<path d="M3 18.6h18" stroke="#e8a855" stroke-width="1.7"/>
     <path d="M6.4 16.2a5.6 5.6 0 0 1 11.2 0z" fill="#f2a96b" stroke="#2b180a" stroke-width="0.9"/>
     <path d="M12 6.2v2.4M6.2 10.4l1.7 1.6M17.8 10.4l-1.7 1.6" stroke="#f8d29a" stroke-width="1.5"/>`
  ),

  morning: illustSvg(
    `<circle cx="12" cy="10.4" r="3.7" fill="#f6c463" stroke="#3a2408" stroke-width="0.95"/>
     <circle cx="11" cy="9.2" r="1.3" fill="#fff4cf"/>
     <path d="M12 3v1.9M4.4 10.4h1.9M17.7 10.4h1.9M6.7 5.1L8 6.4M17.3 5.1L16 6.4" stroke="#f2b75c" stroke-width="1.55"/>
     <path d="M3.6 18.8h16.8" stroke="#a6c3d1" stroke-width="1.45"/>`
  ),

  golden_hour: illustSvg(
    `<path d="M3 18.6h18" stroke="#e08c42" stroke-width="1.7"/>
     <path d="M6.2 16.4a5.8 5.8 0 0 1 11.6 0z" fill="#eb893e" stroke="#2b1406" stroke-width="0.9"/>
     <path d="M8 7.8l4-3.2 4 3.2" stroke="#f6be78" stroke-width="1.6"/>`
  ),

  dusk: illustSvg(
    `<path d="M3 18.6h18" stroke="#d97c5a" stroke-width="1.7"/>
     <path d="M6.4 16.4a5.6 5.6 0 0 1 11.2 0z" fill="#cc694e" stroke="#24100b" stroke-width="0.9"/>
     <path d="M9.6 5.6L12 8l2.4-2.4" stroke="#e6a188" stroke-width="1.6"/>`
  ),

  flame_lit: illustSvg(
    `<path d="M12 3.2c2.5 2.9 4.5 5 4.5 7.8a4.5 4.5 0 1 1-9 0c0-2.1 1.3-3.9 2.6-5.2.2 1.3 1 2.1 1.8 2.4.4-1.5.4-3.2.1-5z" fill="#e87e36" stroke="#240f05" stroke-width="1"/>
     <path d="M12 6.8c1.4 1.6 2.5 2.9 2.5 4.4a2.5 2.5 0 1 1-5 0c0-1.2.7-2.1 1.4-2.8.2.8.6 1.2 1.1 1.4.2-1 .2-2-.0-3z" fill="#fbd07c"/>
     <circle cx="12" cy="12.1" r="1.25" fill="#fff8e0"/>`
  ),

  fire_nearby: illustSvg(
    `<path d="M12 3.4c2.2 2.6 4 4.5 4 7.1a4 4 0 1 1-8 0c0-1.9 1.1-3.5 2.4-4.7.2 1.2.9 1.9 1.7 2.2.4-1.4.3-2.9-.1-4.6z" fill="#eb8b3d" stroke="#261006" stroke-width="0.9"/>
     <circle cx="12" cy="11.4" r="1.2" fill="#fff4d2"/>
     <path d="M4.2 20.2h15.6" stroke="#e8a855" stroke-width="1.5" opacity="0.72"/>`
  ),

  // =========================================================================
  // HUD, JOURNAL & CHROME ICONS — Crisp Dual-Tone & Navigation
  // =========================================================================
  compass: lineSvg(
    `<circle cx="12" cy="12" r="8.5"/>
     <polygon points="15,9 13.2,13.2 9,15 10.8,10.8" fill="currentColor" stroke-width="1.15"/>`
  ),
  backpack: illustSvg(
    `<path d="M6.2 9.2a4 4 0 0 1 4-4h3.6a4 4 0 0 1 4 4v8.6a2.2 2.2 0 0 1-2.2 2.2H8.4a2.2 2.2 0 0 1-2.2-2.2V9.2z" fill="#8f5d38" stroke="#1b120c" stroke-width="1.1"/>
     <path d="M9.2 5.2V3.6h5.6v1.6" stroke="#d4a373" stroke-width="1.5"/>
     <rect x="8.8" y="12.6" width="6.4" height="4.6" rx="1.1" fill="#b88256" stroke="#1d130c" stroke-width="0.95"/>
     <circle cx="12" cy="14.5" r="0.9" fill="#f2c678"/>`
  ),
  map: illustSvg(
    `<polygon points="3.4,6.6 9,4.4 15,6.6 20.6,4.4 20.6,17.4 15,19.6 9,17.4 3.4,19.6" fill="#d8c7a3" stroke="#1d170f" stroke-width="1.1" stroke-linejoin="round"/>
     <polygon points="9,4.4 15,6.6 15,19.6 9,17.4" fill="#c8b48e" stroke="#1d170f" stroke-width="0.9"/>
     <path d="M5.6 14.6c2.2-1.8 3.8-2.2 6.2-1.4 2.4.8 4.2.4 6.6-1.4" stroke="#4e8696" stroke-width="1.35"/>`
  ),
  camera: lineSvg(
    `<path d="M4 8.5h3.2l1.5-2h6.6l1.5 2H20a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z"/>
     <circle cx="12" cy="13.5" r="3.3"/>`
  ),
  settings: lineSvg(
    `<circle cx="12" cy="12" r="3"/>
     <path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M18.4 5.6l-1.8 1.8M7.4 16.6l-1.8 1.8"/>`
  ),
  lock: lineSvg(
    `<rect x="5.5" y="10.5" width="13" height="9.5" rx="2"/>
     <path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3"/>`
  ),
  check: lineSvg(`<polyline points="4.5,12.5 9.5,17.5 19.5,6.5" stroke-width="2.2"/>`),
  close: lineSvg(`<path d="M6 6l12 12M18 6L6 18"/>`),
  sparkles: illustSvg(
    `<path d="M11.5 2.8l1.8 4.7 4.7 1.8-4.7 1.8-1.8 4.7-1.8-4.7L5 9.3l4.7-1.8 1.8-4.7z" fill="#f0bc6a" stroke="#2b1d0a" stroke-width="0.85"/>
     <path d="M18.6 14.4l.9 2.2 2.2.9-2.2.9-.9 2.2-.9-2.2-2.2-.9 2.2-.9.9-2.2z" fill="#f8e4be"/>`
  ),
  warning: lineSvg(
    `<path d="M12 3.5L21.5 20H2.5L12 3.5z"/>
     <path d="M12 10v4.5M12 17.2v.4" stroke-width="1.8"/>`
  ),
  download: lineSvg(
    `<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5"/>
     <path d="M4.5 18.5h15"/>`
  ),
  eye: lineSvg(
    `<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/>
     <circle cx="12" cy="12" r="2.8"/>`
  ),
  eye_off: lineSvg(
    `<path d="M3 3l18 18"/>
     <path d="M10.5 6.2A9.5 9.5 0 0 1 21.5 12a13.4 13.4 0 0 1-3 3.4M6.4 6.8A13.3 13.3 0 0 0 2.5 12s3.5 6 9.5 6c1.7 0 3.2-.4 4.5-1.1"/>`
  ),
  letterbox: lineSvg(
    `<rect x="3" y="5" width="18" height="14" rx="1.5"/>
     <path d="M3 8.5h18M3 15.5h18"/>`
  ),
  book: illustSvg(
    `<path d="M4.4 5.6A2.6 2.6 0 0 1 7 3h12.8v16.4H7a2.6 2.6 0 0 0-2.6 2V5.6z" fill="#a8744a" stroke="#1c120b" stroke-width="1.05"/>
     <path d="M6.8 4.6h11.4v12.2H6.8z" fill="#eadbc0"/>
     <path d="M9 8h6.8M9 11.4h5" stroke="#6c5239" stroke-width="1.25"/>
     <path d="M4.6 19.2c.4-.9 1.3-1.4 2.4-1.4h12.4v1.8H7c-1.1 0-2 .4-2.4 1.1z" fill="#7a5032"/>`
  ),
  arrow_right: lineSvg(`<path d="M5 12h14M13 6l6 6-6 6"/>`),
  skull: illustSvg(
    `<path d="M6 11.4a6 6 0 1 1 12 0c0 2.3-1.3 3.9-3.1 4.6v3.1a1 1 0 0 1-1 1h-3.8a1 1 0 0 1-1-1V16C7.3 15.3 6 13.7 6 11.4z" fill="#c8d6de" stroke="#131c22" stroke-width="1.05"/>
     <circle cx="9.5" cy="11.4" r="1.45" fill="#162026"/>
     <circle cx="14.5" cy="11.4" r="1.45" fill="#162026"/>
     <path d="M11.1 14.6h1.8L12 13z" fill="#162026"/>`
  ),
  hud_toggle: lineSvg(
    `<rect x="3" y="4.5" width="18" height="15" rx="2"/>
     <path d="M7 9h4M7 12h10M7 15h6" stroke-width="1.45"/>`
  ),
  title_home: lineSvg(
    `<path d="M3.5 11.5L12 4l8.5 7.5"/>
     <path d="M6 10.5V20h12v-9.5"/>
     <path d="M10 20v-5h4v5"/>`
  ),
} as const;

export function iconForTool(slot: ToolSlot): string {
  return ICONS[slot] ?? ICONS.hands;
}

export function iconForItem(id: ItemId | string): string {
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
    case 'deer_hide':
      return ICONS.deer_hide;
    case 'deer_cloak':
    case 'warm_cloak':
    case 'wool_cloak':
      return ICONS.deer_cloak;
    case 'alpine_poncho':
    case 'rain_poncho':
    case 'poncho':
      return ICONS.alpine_poncho;
    case 'fur_wrap':
    case 'gloves':
    case 'wrap':
      return ICONS.fur_wrap;
    default:
      if (id.includes('cloak')) return ICONS.deer_cloak;
      if (id.includes('poncho')) return ICONS.alpine_poncho;
      if (id.includes('wrap') || id.includes('glove')) return ICONS.fur_wrap;
      if (id.includes('hide') || id.includes('pelt')) return ICONS.deer_hide;
      return ICONS.backpack;
  }
}

export function iconForStructure(type: StructureType): string {
  return ICONS[type] ?? ICONS.campfire;
}

export function iconForRecipe(id: RecipeId | string): string {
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
    case 'deer_cloak':
    case 'warm_cloak':
    case 'wool_cloak':
      return ICONS.deer_cloak;
    case 'alpine_poncho':
    case 'rain_poncho':
      return ICONS.alpine_poncho;
    case 'fur_wrap':
      return ICONS.fur_wrap;
    default:
      return iconForItem(id);
  }
}

export function iconForWeather(w: WeatherType | string, isNight = false): string {
  if (isNight) {
    switch (w) {
      case 'clear':
        return ICONS.night;
      case 'misty':
        return ICONS.night_mist;
      case 'overcast':
        return ICONS.night_cloud;
      case 'rain':
        return ICONS.night_rain;
      case 'snow':
        return ICONS.night_snow;
      case 'storm':
        return ICONS.storm;
      default:
        return ICONS.night;
    }
  }
  if (w === 'snow') return ICONS.snow;
  return ICONS[w as WeatherType] ?? ICONS.clear;
}

export function iconForClothingSlot(id: string, equipped: boolean): string {
  if (id === 'deer_cloak' || id.includes('cloak')) return equipped ? ICONS.deer_cloak : ICONS.slot_cloak_empty;
  if (id === 'alpine_poncho' || id.includes('poncho')) return equipped ? ICONS.alpine_poncho : ICONS.slot_poncho_empty;
  if (id === 'fur_wrap' || id.includes('wrap') || id.includes('glove')) return equipped ? ICONS.fur_wrap : ICONS.slot_wrap_empty;
  return equipped ? ICONS.deer_cloak : ICONS.slot_cloak_empty;
}

export function iconForTimePreset(p: TimeOfDayPreset): string {
  if (p === 'dawn') return ICONS.dawn;
  if (p === 'morning') return ICONS.morning;
  if (p === 'noon') return ICONS.clear;
  if (p === 'golden_hour') return ICONS.golden_hour;
  if (p === 'dusk') return ICONS.dusk;
  return ICONS.night;
}
