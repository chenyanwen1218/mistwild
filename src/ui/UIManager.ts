import type {
  GameSnapshot,
  IUICallbacks,
  ItemId,
  LandmarkInfo,
  NotificationMessage,
  PhotoModeState,
  PlacedStructure,
  QualityPreset,
  RecipeDefinition,
  ToolSlot,
  WeatherType,
} from '../types/game';
import { TIME_PRESET_HOURS } from '../types/game';
import {
  clamp,
  CLOTHING_ITEM_META,
  describeEdibleAction,
  escapeHtml,
  estimateElevationLabel,
  extractCanteenReadout,
  extractClothingReadout,
  formatCompassBearing,
  formatDay,
  formatDistance,
  formatItemName,
  formatTemperature,
  formatTimeOfDay,
  formatWeatherTimePoetry,
  getWeatherLabel,
  getVitalStatusChips,
  isClothingItem,
  parseActionHint,
  QUALITY_LABELS,
  RECIPE_CATEGORY_LABELS,
  TIME_PRESET_LABELS,
  TOOL_LABELS,
  WEATHER_LABELS,
} from './formatters';
import {
  ICONS,
  iconForClothingSlot,
  iconForItem,
  iconForRecipe,
  iconForStructure,
  iconForTimePreset,
  iconForTool,
  iconForWeather,
} from './icons';
import { estimateValleyHeight, MinimapRenderer } from './MinimapRenderer';

interface MoodChipDef {
  id: string;
  label: string;
  sublabel: string;
  hours: number;
  weather: WeatherType;
  icon: string;
}

const TITLE_MOODS: MoodChipDef[] = [
  { id: 'dawn_mist', label: '清晨薄雾', sublabel: 'DAWN MIST', hours: 6.4, weather: 'misty', icon: ICONS.misty },
  { id: 'clear_noon', label: '晴朗正午', sublabel: 'CLEAR NOON', hours: 12.5, weather: 'clear', icon: ICONS.clear },
  { id: 'golden_hour', label: '金色黄昏', sublabel: 'GOLDEN HOUR', hours: 17.4, weather: 'clear', icon: ICONS.golden_hour },
  { id: 'rainy_night', label: '篝火雨夜', sublabel: 'RAINY CAMP', hours: 21.2, weather: 'rain', icon: ICONS.night_rain },
  { id: 'starry_night', label: '星夜营地', sublabel: 'STARRY NIGHT', hours: 22.8, weather: 'clear', icon: ICONS.night },
];

const WEATHER_OPTIONS: Array<WeatherType | 'snow'> = ['clear', 'misty', 'overcast', 'rain', 'storm', 'snow'];
const TIME_PRESET_KEYS = ['dawn', 'morning', 'noon', 'golden_hour', 'dusk', 'night'] as const;
const TOOL_ORDER: ToolSlot[] = ['hands', 'axe', 'bow', 'torch', 'canteen'];
const QUICK_RESOURCES: Array<{ id: ItemId; short: string }> = [
  { id: 'wood', short: '木材' },
  { id: 'stick', short: '枯枝' },
  { id: 'stone', short: '石块' },
  { id: 'arrow', short: '箭矢' },
  { id: 'berry', short: '浆果' },
  { id: 'cooked_meat', short: '烤肉' },
];

const DEFAULT_ITEM_IDS: string[] = [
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

const DEFAULT_ITEM_NAMES: Record<string, string> = {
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

const COMPASS_MARKS: Array<{ deg: number; zh?: string; major: boolean }> = [
  { deg: 0, zh: '北', major: true },
  { deg: 45, zh: '东北', major: true },
  { deg: 90, zh: '东', major: true },
  { deg: 135, zh: '东南', major: true },
  { deg: 180, zh: '南', major: true },
  { deg: 225, zh: '西南', major: true },
  { deg: 270, zh: '西', major: true },
  { deg: 315, zh: '西北', major: true },
  { deg: 22.5, major: false },
  { deg: 67.5, major: false },
  { deg: 112.5, major: false },
  { deg: 157.5, major: false },
  { deg: 202.5, major: false },
  { deg: 247.5, major: false },
  { deg: 292.5, major: false },
  { deg: 337.5, major: false },
];

const PHOTO_COLOR_GRADES: Array<{ grade: number; label: string }> = [
  { grade: 0, label: '自然' },
  { grade: 1, label: '晨雾' },
  { grade: 2, label: '熔金' },
  { grade: 3, label: '银夜' },
];

const POINTER_HINT_AUTO_HIDE_MS = 4000;
const SPAWN_INTERACTION_GRACE_MS = 2200;
const DAMAGE_FLASH_DEBOUNCE_MS = 125;

type ExtendedCallbacks = IUICallbacks & {
  onReturnToTitle?: () => void;
  onPauseGame?: () => void;
  onContinueSave?: () => void;
};

type ExtendedSnapshot = GameSnapshot & {
  hasInteracted?: boolean;
  structures?: PlacedStructure[];
  canteenCharges?: number;
  canteenRawCharges?: number;
  maxCanteenCharges?: number;
  hasSaveData?: boolean;
  saveSummary?: string;
  summitFireLit?: boolean;
  summitBeaconLit?: boolean;
  dynamicWeatherEnabled?: boolean;
};

function isTypingElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function isValidToolSlot(slot: unknown): slot is ToolSlot {
  return slot === 'hands' || slot === 'axe' || slot === 'bow' || slot === 'torch' || slot === 'canteen';
}

function detectLocalSaveSummary(): { hasSave: boolean; summary: string } {
  try {
    // CRITICAL FIX: Put 'mistwild_expedition_save_v3' FIRST so GameEngine & SurvivalSystem v3 saves are ALWAYS detected!
    const keys = [
      'mistwild_expedition_save_v3',
      'mistwild_save',
      'mistwild_save_v1',
      'mistwild_expedition_save',
      'mistwild_save_data',
    ];
    for (const key of keys) {
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw) as {
          daysSurvived?: number;
          dayCount?: number;
          discoveredCount?: number;
          discoveredIds?: string[];
          discoveredLandmarkIds?: string[];
          landmarks?: Array<{ id?: string; discovered?: boolean }>;
          summitFireCelebrated?: boolean;
          survival?: {
            daysSurvived?: number;
            dayCount?: number;
            discoveredLandmarkIds?: string[];
            landmarks?: Array<{ id?: string; discovered?: boolean }>;
            summitBeaconLit?: boolean;
          };
          savedAt?: number;
        };
        const day = Math.max(
          1,
          Math.floor(
            parsed.dayCount ??
              parsed.daysSurvived ??
              parsed.survival?.dayCount ??
              parsed.survival?.daysSurvived ??
              1
          )
        );
        let disc: number | null = null;
        if (typeof parsed.discoveredCount === 'number') {
          disc = Math.max(0, Math.floor(parsed.discoveredCount));
        } else if (Array.isArray(parsed.landmarks)) {
          disc = parsed.landmarks.filter((l) => Boolean(l && l.discovered)).length;
        } else if (Array.isArray(parsed.discoveredLandmarkIds)) {
          disc = parsed.discoveredLandmarkIds.length;
        } else if (Array.isArray(parsed.survival?.discoveredLandmarkIds)) {
          disc = parsed.survival.discoveredLandmarkIds.length;
        } else if (Array.isArray(parsed.survival?.landmarks)) {
          disc = parsed.survival.landmarks.filter((l) => Boolean(l && l.discovered)).length;
        } else if (Array.isArray(parsed.discoveredIds)) {
          disc = parsed.discoveredIds.length;
        }
        const summitLit = Boolean(parsed.summitFireCelebrated || parsed.survival?.summitBeaconLit);
        const summary =
          disc !== null
            ? summitLit
              ? `第${day}天 · 已勘察${disc}/5处印记 · 烽火已燃`
              : `第${day}天 · 已勘察${disc}/5处印记`
            : `第${day}天 · 已保存远征进度`;
        return { hasSave: true, summary };
      } catch {
        return { hasSave: true, summary: '已保存远征进度' };
      }
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return { hasSave: false, summary: '' };
}

/**
 * AAA Chinese Wilderness Expedition UI Controller for MISTWILD (Wave 2 / v3).
 * Tactile expedition leather & aged field-journal parchment craft (zero CSS backdrop-filter!),
 * live 110m player-centered topographic minimap, zero duplicate map labels, unclipped 5-landmark
 * Field Journal & Crafting list with scroll fade cues, truthful clothing bonuses & worn gear slots,
 * clear canteen labels, Continue Save button, [R] rotate build hint & epic Frostspire Victory banner.
 */
export class UIManager {
  private root: HTMLElement;
  private callbacks: ExtendedCallbacks;
  private container: HTMLDivElement;
  private minimap: MinimapRenderer;

  private heightSampler: ((x: number, z: number) => number) | null = null;
  private structuresProvider: (() => PlacedStructure[]) | null = null;

  private listeners: Array<() => void> = [];
  private visible = true;
  private currentScreen: GameSnapshot['screen'] | null = null;
  private lastSnapshot: ExtendedSnapshot | null = null;

  // Interactive local UI state
  private craftCategory: 'all' | RecipeDefinition['category'] = 'all';
  private resetConfirmArmed = false;
  private resetConfirmTimer: number | null = null;
  private fpsNoticeUntil = 0;
  private immersiveHud = false;
  private survivalNotesExpanded = false;
  private externalHasSaveData = false;
  private externalSaveSummary = '';
  private lastSaveSig = '';

  // Pointer-lock hint & spawn-frame-1 interaction grace tracker
  private internalHasInteracted = false;
  private playingEnteredAtMs = 0;
  private lastPointerPos: { x: number; y: number } | null = null;

  // Notification & atmospheric FX state
  private notifFirstSeen = new Map<number, number>();
  private activeDiscoveryId: number | null = null;
  private lastHitPulseTime = -1;
  private lastDamageFlashMs = 0;
  private lastObservedHealth: number | null = null;
  private lastObservedSummitLit = false;
  private lastSummitVictoryTriggerMs = -1000;
  private summitVictoryHideTimer: number | null = null;
  private summitGlowTimer: number | null = null;
  private lastShutterTimer: number | null = null;
  private lastCanteenSig = '';
  private lastClothingSig = '';
  private bowAiming = false;

  // Change detection signatures to keep 60fps updates ultra-lightweight
  private lastCraftSig = '';
  private lastMapJournalSig = '';
  private lastSettingsSig = '';
  private lastResourceCounts: Partial<Record<ItemId, number>> = {};
  private resourceFlashTimers: Partial<Record<ItemId, number>> = {};
  private lastMinimapDrawMs = -1000;
  private lastFieldMapDrawMs = -1000;

  // Cached DOM element references
  private els: Record<string, HTMLElement> = {};

  constructor(root: HTMLElement, callbacks: IUICallbacks) {
    this.root = root;
    this.callbacks = callbacks as ExtendedCallbacks;
    this.minimap = new MinimapRenderer();
    this.container = document.createElement('div');
    this.container.className = 'mw-ui-root';
    this.buildDom();
    this.root.appendChild(this.container);
  }

  /**
   * Optional integration hook used by GameEngine to align topographic contours with the real 3D terrain.
   */
  setHeightSampler(
    sampler: (x: number, z: number) => number,
    waterLevelSampler?: (x: number, z: number) => number
  ): void {
    this.heightSampler = sampler;
    this.minimap.setHeightSampler(sampler, waterLevelSampler);
    this.lastFieldMapDrawMs = -1000;
    this.lastMinimapDrawMs = -1000;
  }

  /**
   * Optional hook so built campfires, shelters, and cairns appear at exact coordinates on both maps.
   */
  setStructuresProvider(provider: () => PlacedStructure[]): void {
    this.structuresProvider = provider;
    this.lastFieldMapDrawMs = -1000;
    this.lastMinimapDrawMs = -1000;
  }

  /**
   * Optional hook so GameEngine / save system can explicitly show the Title "继续上次远征" button.
   */
  setSaveAvailable(hasSave: boolean, summary = ''): void {
    const changed =
      hasSave !== this.externalHasSaveData ||
      (summary !== '' && summary !== this.externalSaveSummary);
    this.externalHasSaveData = hasSave;
    if (summary !== '') {
      this.externalSaveSummary = summary;
    } else if (!hasSave) {
      this.externalSaveSummary = '';
    }
    if (!changed) return;
    this.lastSaveSig = '';
    if (this.lastSnapshot && this.lastSnapshot.screen === 'title') {
      this.updateTitle(this.lastSnapshot);
    }
  }

  /**
   * Toggle or set minimalist immersive HUD mode (fades secondary chrome & dims non-critical vitals).
   */
  setImmersiveHud(enabled: boolean): void {
    this.immersiveHud = enabled;
    this.toggleClass(this.container, 'mw-immersive-hud', enabled);
    this.toggleClass(this.els.tog_immersiveHud, 'on', enabled);
    this.toggleClass(this.els.btnToggleHud, 'active', enabled);
    if (this.lastSnapshot && this.lastSnapshot.screen === 'playing' && !this.lastSnapshot.photoMode.active) {
      this.setDisplay(this.els.immersiveRestorePill, enabled);
    }
  }

  isImmersiveHud(): boolean {
    return this.immersiveHud;
  }

  toggleImmersiveHud(): boolean {
    this.setImmersiveHud(!this.immersiveHud);
    return this.immersiveHud;
  }

  /**
   * Triggers a lightweight, non-blocking crimson edge flash when taking fall/combat/hazard damage.
   */
  triggerDamageFlash(intensity = 1): void {
    const now = performance.now();
    if (now - this.lastDamageFlashMs < DAMAGE_FLASH_DEBOUNCE_MS) return;
    this.lastDamageFlashMs = now;

    const hitEl = this.els.vignetteHit;
    if (!hitEl) return;
    const clamped = clamp(intensity, 0.25, 1.6);
    hitEl.style.setProperty('--hit-intensity', clamped.toFixed(2));
    hitEl.classList.remove('pulse');
    void hitEl.offsetWidth;
    hitEl.classList.add('pulse');
  }

  /**
   * Triggers an unforgettable, breathtaking full-width golden-bordered Frostspire Summit Victory banner:
   * "霜顶烽火已点燃 · 破云天光倾泻雾岭山谷 · 按 [P] 定格电影瞬间"
   */
  triggerSummitVictory(
    title = '霜顶烽火已点燃',
    subtitle = '破云天光倾泻雾岭山谷，镜水冰湖映出你的荣光。',
    durationSec = 9.5
  ): void {
    const nowMs = performance.now();
    if (nowMs - this.lastSummitVictoryTriggerMs < 450) return;
    this.lastSummitVictoryTriggerMs = nowMs;

    const banner = this.els.summitVictoryBanner;
    if (!banner) return;

    if (this.summitVictoryHideTimer !== null) {
      window.clearTimeout(this.summitVictoryHideTimer);
      this.summitVictoryHideTimer = null;
    }

    this.setText(this.els.summitVictoryTitle, title);
    this.setText(this.els.summitVictorySub, subtitle);
    this.setDisplay(banner, true);
    banner.classList.remove('active');
    void banner.offsetWidth;
    banner.classList.add('active');

    // Subtle non-blocking golden alpine horizon gleam
    const glowEl = this.els.vignetteSummit;
    if (glowEl) {
      glowEl.classList.remove('glow');
      void glowEl.offsetWidth;
      glowEl.classList.add('glow');
      if (this.summitGlowTimer !== null) window.clearTimeout(this.summitGlowTimer);
      this.summitGlowTimer = window.setTimeout(() => {
        glowEl.classList.remove('glow');
        this.summitGlowTimer = null;
      }, 3200);
    }

    const holdMs = Math.max(3500, Math.round(durationSec * 1000));
    this.summitVictoryHideTimer = window.setTimeout(() => {
      banner.classList.remove('active');
      this.summitVictoryHideTimer = window.setTimeout(() => {
        this.setDisplay(banner, false);
        this.summitVictoryHideTimer = null;
      }, 1000);
    }, holdMs);
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.container.style.display = visible ? '' : 'none';
  }

  update(snapshot: GameSnapshot): void {
    const ext = snapshot as ExtendedSnapshot;
    this.lastSnapshot = ext;
    if (!this.visible) return;

    const nowMs = performance.now();
    const prevScreen = this.currentScreen;
    const screenChanged = prevScreen !== ext.screen;
    this.currentScreen = ext.screen;

    if (ext.screen === 'playing' && prevScreen !== 'playing') {
      this.playingEnteredAtMs = nowMs;
      this.lastMinimapDrawMs = -1000;
      if (prevScreen === 'title' || prevScreen === null) {
        this.internalHasInteracted = Boolean(ext.hasInteracted);
        this.lastObservedHealth = ext.vitals.health;
      }
    } else if (ext.screen === 'title' && prevScreen !== 'title') {
      this.internalHasInteracted = false;
      this.lastObservedHealth = ext.vitals.health;
      this.lastSaveSig = '';
    }

    // Sync top-level screen visibility & photo mode state classes
    const isPhoto = ext.photoMode.active && (ext.screen === 'playing' || ext.screen === 'paused');

    this.toggleClass(this.container, 'mw-screen-loading', ext.screen === 'loading');
    this.toggleClass(this.container, 'mw-screen-title', ext.screen === 'title');
    this.toggleClass(this.container, 'mw-screen-playing', ext.screen === 'playing');
    this.toggleClass(this.container, 'mw-screen-paused', ext.screen === 'paused');
    this.toggleClass(this.container, 'mw-screen-crafting', ext.screen === 'crafting');
    this.toggleClass(this.container, 'mw-screen-map', ext.screen === 'map');
    this.toggleClass(this.container, 'mw-screen-dead', ext.screen === 'dead');
    this.toggleClass(this.container, 'mw-photo-active', isPhoto);
    this.toggleClass(this.container, 'mw-photo-hud-hidden', isPhoto && ext.photoMode.hideHud);
    this.toggleClass(this.container, 'mw-letterbox-active', isPhoto && ext.photoMode.letterbox);
    this.toggleClass(this.container, 'mw-immersive-hud', this.immersiveHud && ext.screen === 'playing' && !isPhoto);

    // Detect sudden health drop for automatic lightweight damage flash
    if (ext.screen === 'playing' && this.lastObservedHealth !== null) {
      const drop = this.lastObservedHealth - ext.vitals.health;
      if (drop > 1.5) {
        this.triggerDamageFlash(clamp(0.65 + drop * 0.05, 0.65, 1.35));
      }
    }
    this.lastObservedHealth = ext.vitals.health;

    // Detect summit beacon ignition transition automatically
    const summitNowLit = Boolean(ext.summitBeaconLit || ext.summitFireLit);
    if (summitNowLit && !this.lastObservedSummitLit) {
      this.triggerSummitVictory();
    }
    this.lastObservedSummitLit = summitNowLit;

    // Update ambient atmospheric feedback overlays
    this.updateAmbientOverlays(ext, nowMs);

    // Sync screen section display toggles
    this.setDisplay(this.els.loadingScreen, ext.screen === 'loading');
    this.setDisplay(this.els.titleScreen, ext.screen === 'title');
    this.setDisplay(this.els.hudRoot, ext.screen === 'playing' && !isPhoto);
    this.setDisplay(this.els.immersiveRestorePill, this.immersiveHud && ext.screen === 'playing' && !isPhoto);
    this.setDisplay(this.els.craftingModal, ext.screen === 'crafting');
    this.setDisplay(this.els.mapModal, ext.screen === 'map');
    this.setDisplay(this.els.pausedModal, ext.screen === 'paused' && !isPhoto);
    this.setDisplay(this.els.photoModeBar, isPhoto && !ext.photoMode.hideHud);
    this.setDisplay(this.els.photoRestorePill, isPhoto && ext.photoMode.hideHud);
    this.setDisplay(this.els.deadScreen, ext.screen === 'dead');

    // Update active views
    if (ext.screen === 'loading') {
      this.updateLoading(ext);
    } else if (ext.screen === 'title') {
      this.updateTitle(ext);
    } else if (ext.screen === 'playing') {
      if (isPhoto) {
        this.updatePhotoMode(ext);
      } else {
        this.updateHud(ext, nowMs, screenChanged);
      }
    } else if (ext.screen === 'crafting') {
      this.updateCrafting(ext, screenChanged);
    } else if (ext.screen === 'map') {
      this.updateMapModal(ext, nowMs, screenChanged);
    } else if (ext.screen === 'paused') {
      this.updatePaused(ext, screenChanged);
    } else if (ext.screen === 'dead') {
      this.updateDead(ext);
    }

    // Keep 2.39:1 letterbox bars updated whenever Photo Mode letterbox is active
    this.setDisplay(this.els.letterboxTop, isPhoto && ext.photoMode.letterbox);
    this.setDisplay(this.els.letterboxBottom, isPhoto && ext.photoMode.letterbox);
  }

  dispose(): void {
    for (const off of this.listeners) off();
    this.listeners.length = 0;
    if (this.resetConfirmTimer !== null) window.clearTimeout(this.resetConfirmTimer);
    if (this.lastShutterTimer !== null) window.clearTimeout(this.lastShutterTimer);
    if (this.summitVictoryHideTimer !== null) window.clearTimeout(this.summitVictoryHideTimer);
    if (this.summitGlowTimer !== null) window.clearTimeout(this.summitGlowTimer);
    for (const t of Object.values(this.resourceFlashTimers)) {
      if (t !== undefined) window.clearTimeout(t);
    }
    this.resourceFlashTimers = {};
    this.container.remove();
  }

  // =========================================================================
  // DOM CONSTRUCTION
  // =========================================================================

  private buildDom(): void {
    const qualityButtonsHtml = (['balanced', 'high', 'ultra'] as QualityPreset[])
      .map(
        (q) => `
        <button type="button" class="mw-seg-btn" data-quality="${q}">
          <strong>${QUALITY_LABELS[q].zh}</strong>
          <small>${QUALITY_LABELS[q].en}</small>
        </button>`
      )
      .join('');

    const weatherButtonsHtml = WEATHER_OPTIONS.map(
      (w) => `
        <button type="button" class="mw-seg-btn" data-weather="${w}">
          <span class="mw-seg-ico">${iconForWeather(w)}</span>
          <span>${WEATHER_LABELS[w]}</span>
        </button>`
    ).join('');

    this.container.innerHTML = `
      <!-- Ambient Environmental, Damage Flash & Cinematic Feedback Layer -->
      <div class="mw-atmosphere-layer" aria-hidden="true">
        <div class="mw-vignette-base"></div>
        <div class="mw-vignette-warmth" data-ref="vignetteWarmth"></div>
        <div class="mw-vignette-frost" data-ref="vignetteFrost"></div>
        <div class="mw-vignette-underwater" data-ref="vignetteUnderwater"></div>
        <div class="mw-vignette-hit" data-ref="vignetteHit"></div>
        <div class="mw-vignette-summit" data-ref="vignetteSummit"></div>
        <div class="mw-shutter-flash" data-ref="shutterFlash"></div>
        <div class="mw-letterbox mw-letterbox-top" data-ref="letterboxTop"></div>
        <div class="mw-letterbox mw-letterbox-bottom" data-ref="letterboxBottom"></div>
      </div>

      <!-- 1. LOADING SCREEN -->
      <section class="mw-screen mw-loading-screen ui-interactive" data-ref="loadingScreen">
        <div class="mw-loading-topo-bg" aria-hidden="true"></div>
        <div class="mw-loading-center">
          <div class="mw-emblem-crest">${ICONS.crest}</div>
          <h1 class="mw-brand-zh">雾岭荒野</h1>
          <div class="mw-brand-en">M I S T W I L D</div>
          <div class="mw-brand-rule"><span></span></div>
          <p class="mw-brand-sub">高山冰蚀谷地 · 开放世界生存远征</p>

          <div class="mw-loading-track-wrap">
            <div class="mw-loading-meta">
              <span class="mw-loading-status" data-ref="loadingStatus">正在唤醒雾岭山谷...</span>
              <span class="mw-loading-pct" data-ref="loadingPct">0%</span>
            </div>
            <div class="mw-loading-bar">
              <div class="mw-loading-fill" data-ref="loadingFill"></div>
            </div>
          </div>
          <div class="mw-loading-footnote">440m × 440m 实时地形 · 动态气象 · 空间音频</div>
        </div>
      </section>

      <!-- 2. TITLE OVERLAY (floats over live 3D alpine valley) -->
      <section class="mw-screen mw-title-screen" data-ref="titleScreen" style="display:none">
        <div class="mw-title-gradient-left" aria-hidden="true"></div>
        <div class="mw-title-gradient-bottom" aria-hidden="true"></div>

        <!-- Top-right subtle live valley telemetry -->
        <div class="mw-title-telemetry ui-interactive" data-ref="titleTelemetry">
          <span class="mw-live-dot"></span>
          <span class="mw-title-telem-label">雾岭山谷 · 实况</span>
          <span class="mw-dot-sep">·</span>
          <span class="mw-title-telem-ico" data-ref="titleTelemIcon">${ICONS.clear}</span>
          <span data-ref="titleTelemConditions">第1天 · 07:27 · 晴朗 · 12°C</span>
          <span class="mw-pill-tag" data-ref="titleTelemQuality">高清</span>
        </div>

        <!-- Left expedition panel -->
        <div class="mw-title-panel ui-interactive">
          <div class="mw-expedition-tag">
            <span class="mw-tag-diamond"></span>
            <span>远征档案 04 · ALPINE WILDERNESS EXPEDITION</span>
          </div>

          <div class="mw-title-heading">
            <div class="mw-title-crest">${ICONS.crest}</div>
            <div>
              <h1 class="mw-title-zh">雾岭荒野</h1>
              <div class="mw-title-en">M I S T W I L D</div>
            </div>
          </div>

          <div class="mw-title-rule"></div>
          <p class="mw-title-epigraph">
            踏入冰蚀山谷，循溪而居，燃火御寒。<br />
            在松风与雾霭之间，寻回失落的荒野印记。
          </p>

          <div class="mw-title-cta-stack">
            <button type="button" class="mw-btn-primary mw-cta-start" data-ref="btnStartGame">
              <span class="mw-cta-flame">${ICONS.flame_lit}</span>
              <span class="mw-cta-text">
                <strong>踏入荒野 · 开始探索</strong>
                <small>ENTER THE WILDERNESS</small>
              </span>
              <span class="mw-cta-arrow">${ICONS.arrow_right}</span>
            </button>

            <button type="button" class="mw-cta-continue" data-ref="btnContinueSave" style="display:none">
              <span class="mw-cta-save-ico">${ICONS.save_continue}</span>
              <span class="mw-cta-text">
                <strong>继续上次远征</strong>
                <small data-ref="continueSaveSub">CONTINUE EXPEDITION</small>
              </span>
              <span class="mw-cta-arrow">${ICONS.arrow_right}</span>
            </button>
          </div>

          <div class="mw-title-moods">
            <div class="mw-moods-caption">
              <span>山谷氛围 · 实时切换</span>
              <span class="mw-moods-en">LIVE VALLEY MOOD</span>
            </div>
            <div class="mw-moods-grid" data-ref="titleMoodsGrid">
              ${TITLE_MOODS.map(
                (m) => `
                <button type="button" class="mw-mood-chip" data-mood="${m.id}" data-hours="${m.hours}" data-weather="${m.weather}">
                  <span class="mw-mood-ico">${m.icon}</span>
                  <span class="mw-mood-label">${m.label}</span>
                </button>`
              ).join('')}
            </div>
          </div>
        </div>

        <!-- Bottom keybind strip (accurate controls copy including [R] rotate build) -->
        <div class="mw-title-keybinds ui-interactive">
          <div class="mw-keybind-group"><kbd>WASD</kbd><span>移动</span></div>
          <div class="mw-keybind-group"><kbd>Shift</kbd><span>疾行</span></div>
          <div class="mw-keybind-group"><kbd>Space</kbd><span>跳跃</span></div>
          <div class="mw-keybind-group"><kbd>C</kbd><span>蹲伏</span></div>
          <div class="mw-keybind-group"><kbd>E</kbd><span>交互</span></div>
          <div class="mw-keybind-group"><kbd>F</kbd><span>点火/熄火</span></div>
          <div class="mw-keybind-group"><kbd>左键</kbd><span>使用 / 放置</span></div>
          <div class="mw-keybind-group"><kbd>R / 右键</kbd><span>旋转 / 取消建造</span></div>
          <div class="mw-keybind-group"><kbd>Tab</kbd><span>制作背包</span></div>
          <div class="mw-keybind-group"><kbd>M</kbd><span>荒野地图</span></div>
          <div class="mw-keybind-group"><kbd>H</kbd><span>极简界面</span></div>
          <div class="mw-keybind-group"><kbd>P</kbd><span>摄影模式</span></div>
          <div class="mw-keybind-group"><kbd>Esc</kbd><span>暂停设置</span></div>
        </div>
      </section>

      <!-- 3. MINIMALIST IN-GAME HUD -->
      <div class="mw-hud-root" data-ref="hudRoot" style="display:none">
        <!-- Top-Left: subtle expedition landmark tally -->
        <div class="mw-hud-tally">
          <span class="mw-tally-ico">${ICONS.sparkles}</span>
          <span class="mw-tally-label">荒野印记</span>
          <strong data-ref="hudDiscoveredCount">0 / 5</strong>
        </div>

        <!-- Top-Center: scrolling compass ribbon + time/day/weather/temp pill -->
        <div class="mw-hud-top-center">
          <div class="mw-compass-shell">
            <div class="mw-compass-needle"></div>
            <div class="mw-compass-window">
              <div class="mw-compass-strip" data-ref="compassStrip"></div>
            </div>
            <div class="mw-compass-bearing" data-ref="compassBearing">020° · 北</div>
            <div class="mw-compass-waypoint-track">
              <div class="mw-compass-waypoint" data-ref="compassWaypoint" style="display:none"></div>
            </div>
          </div>

          <div class="mw-time-pill">
            <span class="mw-time-weather-ico" data-ref="hudWeatherIcon">${ICONS.clear}</span>
            <span class="mw-time-clock" data-ref="hudClock">07:27</span>
            <span class="mw-dot-sep">·</span>
            <span data-ref="hudDay">第1天</span>
            <span class="mw-dot-sep">·</span>
            <span data-ref="hudWeather">晴朗</span>
            <span class="mw-dot-sep">·</span>
            <span class="mw-time-temp" data-ref="hudTemp">12°C</span>
          </div>
        </div>

        <!-- Top-Right: shortcut pills + optional FPS + live 110m local topographic minimap -->
        <div class="mw-hud-top-right ui-interactive">
          <div class="mw-shortcuts-bar">
            <button type="button" class="mw-shortcut-pill" data-ref="btnOpenCrafting">
              <span>制作</span><kbd>Tab</kbd>
            </button>
            <button type="button" class="mw-shortcut-pill" data-ref="btnOpenMap">
              <span>地图</span><kbd>M</kbd>
            </button>
            <button type="button" class="mw-shortcut-pill" data-ref="btnOpenPhoto">
              <span>摄影</span><kbd>P</kbd>
            </button>
            <button type="button" class="mw-shortcut-pill" data-ref="btnToggleHud" title="切换极简沉浸 HUD [H]">
              <span>极简</span><kbd>H</kbd>
            </button>
            <button type="button" class="mw-shortcut-pill" data-ref="btnPauseHint">
              <span>设置</span><kbd>Esc</kbd>
            </button>
          </div>

          <div class="mw-fps-pill" data-ref="hudFps" style="display:none">60 FPS · 16.6ms</div>

          <div class="mw-minimap-widget" data-ref="minimapTrigger" title="110m 实时局部地形图 · 点击展开全幅荒野心图 [M]">
            <div class="mw-minimap-canvas-frame">
              <canvas class="mw-minimap-canvas" data-ref="hudMinimapCanvas" width="168" height="168"></canvas>
              <span class="mw-minimap-corner nw"></span>
              <span class="mw-minimap-corner ne"></span>
              <span class="mw-minimap-corner sw"></span>
              <span class="mw-minimap-corner se"></span>
            </div>
            <div class="mw-minimap-footer">
              <span data-ref="hudMinimapBearing">北 · 020°</span>
              <span class="mw-minimap-scale">110m</span>
              <span class="mw-minimap-expand">展开 [M]</span>
            </div>
          </div>
        </div>

        <!-- Center: reticle, bow draw ring, contextual interaction prompt -->
        <div class="mw-hud-center">
          <div class="mw-reticle-wrap" data-ref="reticleWrap">
            <svg class="mw-bow-ring" data-ref="bowDrawRing" viewBox="0 0 64 64" style="display:none">
              <circle class="mw-bow-track" cx="32" cy="32" r="26"></circle>
              <circle class="mw-bow-fill" data-ref="bowDrawArc" cx="32" cy="32" r="26"></circle>
            </svg>
            <div class="mw-reticle" data-ref="reticle">
              <span class="mw-reticle-dot"></span>
              <span class="mw-reticle-tick n"></span>
              <span class="mw-reticle-tick s"></span>
              <span class="mw-reticle-tick e"></span>
              <span class="mw-reticle-tick w"></span>
            </div>
            <div class="mw-bow-readout" data-ref="bowReadout" style="display:none">蓄力 0% · 箭 ×0</div>
          </div>

          <div class="mw-interaction-prompt" data-ref="interactionPrompt" style="display:none">
            <div class="mw-interaction-main">
              <kbd class="mw-prompt-key" data-ref="interactionKey" style="display:none">E</kbd>
              <span class="mw-prompt-text" data-ref="interactionText">拾取枯枝</span>
            </div>
            <div class="mw-interaction-sub" data-ref="interactionSub" style="display:none"></div>
            <div class="mw-interaction-secondary" data-ref="interactionSecondary" style="display:none"></div>
            <div class="mw-interaction-progress" data-ref="interactionProgressWrap" style="display:none">
              <div class="mw-interaction-progress-fill" data-ref="interactionProgressFill"></div>
            </div>
          </div>
        </div>

        <!-- Poetic floating discovery banner (upper-center) -->
        <div class="mw-discovery-banner" data-ref="discoveryBanner" style="display:none">
          <div class="mw-discovery-ornament">
            <span class="mw-orn-line"></span>
            <span class="mw-orn-diamond">${ICONS.sparkles}</span>
            <span class="mw-orn-line"></span>
          </div>
          <div class="mw-discovery-kicker">荒野勘察 · 发现新地标</div>
          <h2 class="mw-discovery-title" data-ref="discoveryTitle">镜水冰湖</h2>
          <p class="mw-discovery-sub" data-ref="discoverySub"></p>
        </div>

        <!-- Epic Full-Width Golden-Bordered Frostspire Summit Victory Banner (Non-Blocking) -->
        <div class="mw-summit-banner" data-ref="summitVictoryBanner" style="display:none" aria-live="polite">
          <div class="mw-summit-horizon-beam" aria-hidden="true"></div>
          <div class="mw-summit-card">
            <div class="mw-summit-glow" aria-hidden="true"></div>
            <div class="mw-summit-ornament">
              <span class="mw-orn-line"></span>
              <span class="mw-summit-crest">${ICONS.beacon_crest}</span>
              <span class="mw-orn-line"></span>
            </div>
            <div class="mw-summit-kicker">LEGEND OF FROSTSPIRE SUMMIT · 雾岭巅峰史诗</div>
            <h2 class="mw-summit-title" data-ref="summitVictoryTitle">霜顶烽火已点燃</h2>
            <p class="mw-summit-sub" data-ref="summitVictorySub">
              破云天光倾泻雾岭山谷，镜水冰湖映出你的荣光。
            </p>
            <div class="mw-summit-photo-cue">
              <span class="mw-summit-legend-dot">◆</span>
              <span>按 <kbd>P</kbd> 定格电影瞬间</span>
              <span class="mw-summit-legend-dot">◆</span>
            </div>
          </div>
        </div>

        <!-- Bottom-Left: crisp matte dark-pine survival vitals + canteen/clothing status -->
        <div class="mw-hud-bottom-left">
          <div class="mw-breath-panel" data-ref="breathPanel" style="display:none">
            <div class="mw-vital-row mw-vital-breath">
              <span class="mw-vital-ico">${ICONS.breath}</span>
              <span class="mw-vital-name">屏息</span>
              <div class="mw-vital-bar">
                <div class="mw-vital-fill breath" data-ref="barBreath"></div>
              </div>
              <span class="mw-vital-val" data-ref="valBreath">100</span>
            </div>
          </div>

          <div class="mw-vitals-panel" data-ref="vitalsPanel">
            <div class="mw-vital-row" data-vital="health">
              <span class="mw-vital-ico">${ICONS.health}</span>
              <span class="mw-vital-name">生命</span>
              <div class="mw-vital-bar">
                <div class="mw-vital-fill health" data-ref="barHealth"></div>
              </div>
              <span class="mw-vital-val" data-ref="valHealth">100</span>
            </div>
            <div class="mw-vital-row" data-vital="stamina">
              <span class="mw-vital-ico">${ICONS.stamina}</span>
              <span class="mw-vital-name">体力</span>
              <div class="mw-vital-bar">
                <div class="mw-vital-fill stamina" data-ref="barStamina"></div>
              </div>
              <span class="mw-vital-val" data-ref="valStamina">100</span>
            </div>
            <div class="mw-vital-row" data-vital="warmth" data-ref="rowWarmth">
              <span class="mw-vital-ico">${ICONS.warmth}</span>
              <span class="mw-vital-name">体温</span>
              <div class="mw-vital-bar">
                <div class="mw-vital-fill warmth" data-ref="barWarmth"></div>
              </div>
              <span class="mw-vital-val" data-ref="valWarmth">100</span>
            </div>
            <div class="mw-vital-row" data-vital="thirst">
              <span class="mw-vital-ico">${ICONS.thirst}</span>
              <span class="mw-vital-name">水分</span>
              <div class="mw-vital-bar">
                <div class="mw-vital-fill thirst" data-ref="barThirst"></div>
              </div>
              <span class="mw-vital-val" data-ref="valThirst">100</span>
            </div>
            <div class="mw-vital-row" data-vital="hunger">
              <span class="mw-vital-ico">${ICONS.hunger}</span>
              <span class="mw-vital-name">饱食</span>
              <div class="mw-vital-bar">
                <div class="mw-vital-fill hunger" data-ref="barHunger"></div>
              </div>
              <span class="mw-vital-val" data-ref="valHunger">100</span>
            </div>
          </div>

          <div class="mw-vitals-chips" data-ref="vitalsChips"></div>
        </div>

        <!-- Bottom-Center: expedition toasts & build placement banner (with [R] 45° rotate!) -->
        <div class="mw-hud-bottom-center">
          <div class="mw-toasts-stack" data-ref="toastsStack"></div>

          <div class="mw-placement-banner ui-interactive" data-ref="placementBanner" style="display:none">
            <div class="mw-placement-left">
              <span class="mw-placement-ico" data-ref="placementIcon">${ICONS.campfire}</span>
              <div class="mw-placement-meta">
                <div class="mw-placement-title">
                  <span>正在放置 · </span><strong data-ref="placementName">营火</strong>
                  <span class="mw-placement-valid" data-ref="placementValid">地形平整 · 可建造</span>
                </div>
                <div class="mw-placement-hints">
                  <span><kbd>左键</kbd> 放置</span>
                  <span><kbd>R</kbd> 45°旋转</span>
                  <span><kbd>Q / 右键</kbd> 取消</span>
                </div>
              </div>
            </div>
            <button type="button" class="mw-placement-cancel" data-ref="btnCancelPlacement">取消 [Q]</button>
          </div>

          <div class="mw-pointer-hint" data-ref="pointerHint" style="display:none">
            点击画面锁定视角 · 或按住鼠标左键拖动环顾
          </div>
        </div>

        <!-- Bottom-Right: key resource badges + quick-tool belt -->
        <div class="mw-hud-bottom-right ui-interactive">
          <div class="mw-resources-strip" data-ref="resourcesStrip">
            ${QUICK_RESOURCES.map(
              (r) => `
              <div class="mw-res-badge" data-res="${r.id}" data-ref="res_${r.id}" title="${r.short}">
                <span class="mw-res-ico">${iconForItem(r.id)}</span>
                <span class="mw-res-count" data-ref="resval_${r.id}">0</span>
              </div>`
            ).join('')}
          </div>

          <div class="mw-tool-belt" data-ref="toolBelt">
            ${TOOL_ORDER.map((slot) => {
              const info = TOOL_LABELS[slot];
              return `
                <button type="button" class="mw-tool-slot" data-tool="${slot}" data-ref="tool_${slot}">
                  <span class="mw-tool-key">${info.key}</span>
                  <span class="mw-tool-ico">${iconForTool(slot)}</span>
                  <span class="mw-tool-name">${info.name}</span>
                  <span class="mw-tool-sub" data-ref="toolsub_${slot}"></span>
                </button>`;
            }).join('')}
          </div>
        </div>
      </div>

      <!-- Whisper-subtle restore control when Immersive Minimal HUD is active -->
      <button type="button" class="mw-immersive-restore-pill ui-interactive" data-ref="immersiveRestorePill" style="display:none">
        ${ICONS.hud_toggle}<span>极简沉浸 · 恢复完整 HUD [H]</span>
      </button>

      <!-- 4. CRAFTING & BACKPACK MODAL (EXPEDITION LEATHER SATCHEL & AGED FIELD-JOURNAL PARCHMENT) -->
      <section class="mw-modal-overlay ui-interactive" data-ref="craftingModal" style="display:none">
        <div class="mw-journal-modal mw-crafting-modal">
          <div class="mw-leather-stitch-frame" aria-hidden="true"></div>
          <header class="mw-modal-header mw-leather-header">
            <div class="mw-modal-title-group">
              <span class="mw-modal-kicker">FIELD SATCHEL & WILDERNESS CRAFT</span>
              <h2>远征行囊与野外手作</h2>
            </div>
            <div class="mw-fire-status-pill" data-ref="craftFireStatus"></div>
            <button type="button" class="mw-btn-ghost mw-btn-close" data-ref="btnCloseCrafting">
              <kbd>Tab / Esc</kbd><span>返回荒野</span>
            </button>
          </header>

          <div class="mw-crafting-body">
            <!-- Left Column: Stitched-Leather Expedition Satchel + Canteen Pouch + Worn Clothing Gear Slots -->
            <div class="mw-craft-col mw-backpack-col">
              <div class="mw-col-heading">
                <span class="mw-col-ico">${ICONS.backpack}</span>
                <h3>随身行囊</h3>
                <span class="mw-col-sub">点击食物或饮水可恢复状态</span>
              </div>
              <div class="mw-backpack-vitals" data-ref="backpackVitals"></div>
              <div class="mw-backpack-gear" data-ref="backpackGear"></div>
              <div class="mw-scroll-fade-wrap mw-backpack-scroll-wrap">
                <div class="mw-backpack-list" data-ref="backpackList"></div>
                <div class="mw-scroll-fade-bottom" data-ref="backpackFadeBottom" aria-hidden="true"></div>
              </div>
            </div>

            <!-- Right Column: Aged Field-Journal Parchment Crafting Recipes -->
            <div class="mw-craft-col mw-recipes-col">
              <div class="mw-col-heading">
                <span class="mw-col-ico">${ICONS.axe}</span>
                <h3>野外手作图鉴</h3>
                <span class="mw-col-sub"><span data-ref="craftableSummary">可制作 0 项</span><span class="mw-scroll-inline-hint" data-ref="recipesScrollHint" style="display:none"> · 下滑更多 ↓</span></span>
              </div>
              <div class="mw-category-tabs" data-ref="craftCategoryTabs">
                <button type="button" class="mw-cat-tab active" data-cat="all">全部</button>
                <button type="button" class="mw-cat-tab" data-cat="tool">工具</button>
                <button type="button" class="mw-cat-tab" data-cat="build">建造</button>
                <button type="button" class="mw-cat-tab" data-cat="survival">衣物生存</button>
                <button type="button" class="mw-cat-tab" data-cat="cooking">营火烹饪</button>
              </div>
              <div class="mw-scroll-fade-wrap mw-recipes-scroll-wrap">
                <div class="mw-recipes-list" data-ref="recipesList"></div>
                <div class="mw-scroll-fade-bottom" data-ref="recipesFadeBottom" aria-hidden="true"></div>
              </div>
            </div>
          </div>

          <footer class="mw-craft-footer-bar">
            <span class="mw-craft-foot-tip">在营火旁可煮沸湖水与炙烤猎物 · 缝制鹿皮披肩 / 防雨斗篷 / 皮草护腕可持久抵御高山风寒</span>
            <span class="mw-craft-foot-keys"><kbd>1–5</kbd> 切换工具 · <kbd>Tab / Esc</kbd> 返回</span>
          </footer>
        </div>
      </section>

      <!-- 5. FIELD MAP & DISCOVERY JOURNAL MODAL (ALPINE PARCHMENT + UNCLIPPED 5 LANDMARKS) -->
      <section class="mw-modal-overlay ui-interactive" data-ref="mapModal" style="display:none">
        <div class="mw-journal-modal mw-map-modal">
          <div class="mw-leather-stitch-frame" aria-hidden="true"></div>
          <header class="mw-modal-header mw-leather-header">
            <div class="mw-modal-title-group">
              <span class="mw-modal-kicker">TOPOGRAPHIC SURVEY & FIELD JOURNAL</span>
              <h2>雾岭荒野心图与勘察日志</h2>
            </div>
            <div class="mw-map-progress-badge" data-ref="mapProgressBadge">已勘察地标 0 / 5</div>
            <button type="button" class="mw-btn-ghost mw-btn-close" data-ref="btnCloseMap">
              <kbd>M / Esc</kbd><span>收起地图</span>
            </button>
          </header>

          <div class="mw-map-body">
            <!-- Left: Topographic Alpine Parchment Canvas + Expedition Telemetry -->
            <div class="mw-map-left">
              <div class="mw-fieldmap-frame">
                <div class="mw-fieldmap-stage">
                  <canvas class="mw-fieldmap-canvas" data-ref="fieldMapCanvas" width="460" height="460"></canvas>
                  <div class="mw-fieldmap-legend">
                    <span><i class="leg-diamond"></i>已勘察地标</span>
                    <span><i class="leg-compass"></i>未知印记</span>
                    <span><i class="leg-arrow"></i>当前位置</span>
                    <span><i class="leg-fire"></i>已建营火</span>
                  </div>
                </div>
              </div>
              <div class="mw-map-telemetry" data-ref="mapTelemetry"></div>
              <div class="mw-map-stats-row" data-ref="mapStatsRow"></div>
            </div>

            <!-- Right: Unclipped 5 Landmarks Lore Journal + Compact Wilderness Notes -->
            <div class="mw-map-right">
              <div class="mw-journal-section-head">
                <span class="mw-col-ico">${ICONS.book}</span>
                <h3>五大荒野印记</h3>
                <div class="mw-journal-progress-dots" data-ref="journalProgressDots"></div>
              </div>
              <div class="mw-landmarks-scroll-wrap mw-scroll-fade-wrap">
                <div class="mw-landmarks-list" data-ref="landmarksList"></div>
                <div class="mw-scroll-fade-bottom" data-ref="landmarksFadeBottom" aria-hidden="true">
                  <span class="mw-scroll-cue">下滑查看更多印记 ↓</span>
                </div>
              </div>

              <div class="mw-survival-notes" data-ref="survivalNotes">
                <button type="button" class="mw-notes-header-btn" data-ref="btnToggleNotes">
                  <span class="mw-notes-title">${ICONS.flame_lit}<span>荒野生存手记</span></span>
                  <span class="mw-notes-toggle-label" data-ref="notesToggleLabel">展开 +3</span>
                </button>
                <ul class="mw-notes-list" data-ref="notesList"></ul>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- 6. PAUSE & SETTINGS MODAL -->
      <section class="mw-modal-overlay ui-interactive" data-ref="pausedModal" style="display:none">
        <div class="mw-journal-modal mw-paused-modal">
          <div class="mw-leather-stitch-frame" aria-hidden="true"></div>
          <header class="mw-modal-header mw-leather-header">
            <div class="mw-modal-title-group">
              <span class="mw-modal-kicker">PAUSED · EXPEDITION SETTINGS</span>
              <h2>远征暂歇与荒野设置</h2>
            </div>
            <button type="button" class="mw-btn-primary mw-btn-resume" data-ref="btnResumeTop">
              继续探索 [Esc]
            </button>
          </header>

          <div class="mw-paused-body">
            <!-- Left: Atmosphere, Time & Audio -->
            <div class="mw-settings-col">
              <div class="mw-settings-group">
                <div class="mw-group-label">
                  <span>山谷天候</span><span class="mw-group-en">WEATHER</span>
                </div>
                <div class="mw-segmented mw-weather-grid" data-ref="pauseWeatherBtns">
                  ${weatherButtonsHtml}
                </div>
              </div>

              <div class="mw-settings-group">
                <div class="mw-group-label">
                  <span>时刻预设</span><span class="mw-group-en">TIME OF DAY</span>
                </div>
                <div class="mw-segmented mw-time-presets-grid" data-ref="pauseTimePresets">
                  ${TIME_PRESET_KEYS.map(
                    (k) => `
                    <button type="button" class="mw-seg-btn" data-time-preset="${k}">
                      <span class="mw-seg-ico">${iconForTimePreset(k)}</span>
                      <span>${TIME_PRESET_LABELS[k]}</span>
                    </button>`
                  ).join('')}
                </div>
                <div class="mw-slider-row">
                  <span class="mw-slider-caption">当前时刻</span>
                  <input type="range" class="mw-range mw-range-time" data-ref="sliderPauseTime" min="0" max="23.95" step="0.05" />
                  <span class="mw-slider-val" data-ref="valPauseTime">07:27</span>
                </div>
                <div class="mw-slider-row">
                  <span class="mw-slider-caption">昼夜流速</span>
                  <input type="range" class="mw-range" data-ref="sliderTimeSpeed" min="0" max="3" step="0.1" />
                  <span class="mw-slider-val" data-ref="valTimeSpeed">1.0×</span>
                </div>
              </div>

              <div class="mw-settings-group">
                <div class="mw-group-label">
                  <span>荒野声音</span><span class="mw-group-en">AUDIO</span>
                </div>
                <div class="mw-slider-row">
                  <span class="mw-slider-caption">主音量</span>
                  <input type="range" class="mw-range" data-ref="sliderMasterVol" min="0" max="1" step="0.05" />
                  <span class="mw-slider-val" data-ref="valMasterVol">85%</span>
                </div>
                <div class="mw-slider-row">
                  <span class="mw-slider-caption">环境音</span>
                  <input type="range" class="mw-range" data-ref="sliderAmbientVol" min="0" max="1" step="0.05" />
                  <span class="mw-slider-val" data-ref="valAmbientVol">75%</span>
                </div>
                <div class="mw-slider-row">
                  <span class="mw-slider-caption">音效</span>
                  <input type="range" class="mw-range" data-ref="sliderSfxVol" min="0" max="1" step="0.05" />
                  <span class="mw-slider-val" data-ref="valSfxVol">85%</span>
                </div>
              </div>
            </div>

            <!-- Right: Graphics, Rendering & Camera -->
            <div class="mw-settings-col">
              <div class="mw-settings-group">
                <div class="mw-group-label">
                  <span>画质预设</span><span class="mw-group-en">QUALITY</span>
                </div>
                <div class="mw-segmented mw-quality-grid" data-ref="pauseQualityBtns">
                  ${qualityButtonsHtml}
                </div>
              </div>

              <div class="mw-settings-group">
                <div class="mw-group-label">
                  <span>渲染与显示</span><span class="mw-group-en">PIPELINE</span>
                </div>
                <div class="mw-toggles-grid">
                  <button type="button" class="mw-toggle-row" data-toggle="shadowsEnabled" data-ref="tog_shadowsEnabled">
                    <span>实时阴影</span><span class="mw-switch"></span>
                  </button>
                  <button type="button" class="mw-toggle-row" data-toggle="godRaysEnabled" data-ref="tog_godRaysEnabled">
                    <span>丁达尔光束</span><span class="mw-switch"></span>
                  </button>
                  <button type="button" class="mw-toggle-row" data-toggle="ssaoEnabled" data-ref="tog_ssaoEnabled">
                    <span>接触 AO</span><span class="mw-switch"></span>
                  </button>
                  <button type="button" class="mw-toggle-row" data-toggle="waterReflections" data-ref="tog_waterReflections">
                    <span>水面反射</span><span class="mw-switch"></span>
                  </button>
                  <button type="button" class="mw-toggle-row" data-toggle="cameraBob" data-ref="tog_cameraBob">
                    <span>镜头步态</span><span class="mw-switch"></span>
                  </button>
                  <button type="button" class="mw-toggle-row" data-toggle="showFps" data-ref="tog_showFps">
                    <span>显示 FPS</span><span class="mw-switch"></span>
                  </button>
                  <button type="button" class="mw-toggle-row" data-toggle="dynamicWeather" data-ref="tog_dynamicWeather">
                    <span>动态天气</span><span class="mw-switch"></span>
                  </button>
                  <button type="button" class="mw-toggle-row" data-toggle="immersiveHud" data-ref="tog_immersiveHud">
                    <span>极简沉浸 [H]</span><span class="mw-switch"></span>
                  </button>
                </div>
              </div>

              <div class="mw-settings-group">
                <div class="mw-group-label">
                  <span>视角操控</span><span class="mw-group-en">CAMERA</span>
                </div>
                <div class="mw-slider-row">
                  <span class="mw-slider-caption">视野 FOV</span>
                  <input type="range" class="mw-range" data-ref="sliderFov" min="45" max="95" step="1" />
                  <span class="mw-slider-val" data-ref="valFov">68°</span>
                </div>
                <div class="mw-slider-row">
                  <span class="mw-slider-caption">鼠标灵敏</span>
                  <input type="range" class="mw-range" data-ref="sliderSens" min="0.3" max="2.5" step="0.05" />
                  <span class="mw-slider-val" data-ref="valSens">1.00</span>
                </div>
              </div>
            </div>
          </div>

          <footer class="mw-modal-footer">
            <div class="mw-footer-left">
              <button type="button" class="mw-btn-secondary" data-ref="btnPausePhoto">
                ${ICONS.camera}<span>摄影模式 [P]</span>
              </button>
              <button type="button" class="mw-btn-ghost" data-ref="btnReturnToTitle">
                ${ICONS.title_home}<span>返回主标题</span>
              </button>
              <button type="button" class="mw-btn-danger-ghost" data-ref="btnResetGame">
                重置远征
              </button>
            </div>
            <button type="button" class="mw-btn-primary" data-ref="btnResumeBottom">
              返回山谷
            </button>
          </footer>
        </div>
      </section>

      <!-- 7. CINEMATIC PHOTO MODE BAR -->
      <div class="mw-photo-dock ui-interactive" data-ref="photoModeBar" style="display:none">
        <div class="mw-photo-topbar">
          <div class="mw-photo-badge">
            <span class="mw-photo-rec"></span>
            <span>摄影模式 · PHOTO MODE</span>
          </div>
          <div class="mw-photo-hints">
            <span><kbd>WASD</kbd> 自由移动</span>
            <span><kbd>Space / C</kbd> 升降潜水</span>
            <span>左键拖动环顾</span>
          </div>
        </div>
        <div class="mw-photo-controls">
          <label class="mw-photo-ctrl">
            <span class="mw-photo-ctrl-label">FOV <strong data-ref="photoFovVal">62°</strong></span>
            <input type="range" class="mw-range" data-ref="photoFov" min="30" max="95" step="1" />
          </label>

          <label class="mw-photo-ctrl">
            <span class="mw-photo-ctrl-label">
              天光 <strong data-ref="photoTimeVal">07:27</strong>
              <button type="button" class="mw-photo-mini-reset" data-ref="btnPhotoResetTime" title="同步山谷当前时刻" style="display:none">同步</button>
            </span>
            <input type="range" class="mw-range mw-range-time" data-ref="photoTime" min="0" max="23.95" step="0.05" />
          </label>

          <label class="mw-photo-ctrl">
            <span class="mw-photo-ctrl-label">曝光 <strong data-ref="photoExpVal">0.0 EV</strong></span>
            <input type="range" class="mw-range" data-ref="photoExp" min="-1.5" max="1.5" step="0.1" />
          </label>

          <div class="mw-photo-sep"></div>

          <div class="mw-photo-grades" data-ref="photoGradeBtns">
            ${PHOTO_COLOR_GRADES.map(
              (g) => `<button type="button" class="mw-photo-grade-btn" data-grade="${g.grade}">${g.label}</button>`
            ).join('')}
          </div>

          <div class="mw-photo-sep"></div>

          <button type="button" class="mw-photo-toggle" data-ref="btnPhotoLetterbox">
            ${ICONS.letterbox}<span>2.39:1 遮幅</span><kbd>L</kbd>
          </button>

          <button type="button" class="mw-photo-toggle" data-ref="btnPhotoHideHud">
            ${ICONS.eye}<span>隐藏界面</span><kbd>H</kbd>
          </button>

          <button type="button" class="mw-btn-primary mw-btn-capture" data-ref="btnCapturePhoto">
            ${ICONS.download}<span>保存画面 PNG</span>
          </button>

          <button type="button" class="mw-btn-ghost mw-btn-exit-photo" data-ref="btnClosePhoto">
            退出 <kbd>P</kbd>
          </button>
        </div>
      </div>

      <!-- Whisper-subtle restore control when Photo Mode HUD is hidden -->
      <button type="button" class="mw-photo-restore-pill ui-interactive" data-ref="photoRestorePill" style="display:none">
        ${ICONS.eye}<span>显示摄影控制栏 [H]</span>
      </button>

      <!-- 8. EXPEDITION FALLEN / MEMORIAL OVERLAY -->
      <section class="mw-screen mw-dead-screen ui-interactive" data-ref="deadScreen" style="display:none">
        <div class="mw-dead-card">
          <div class="mw-dead-ico">${ICONS.skull}</div>
          <span class="mw-dead-kicker">EXPEDITION ENDED</span>
          <h2>风雪终归寂静</h2>
          <p class="mw-dead-poem">
            雾岭的寒风掩埋了足迹，但山谷的溪流、石垒与星夜依旧静候你的归来。
          </p>
          <div class="mw-dead-stats" data-ref="deadStats"></div>
          <div class="mw-dead-actions">
            <button type="button" class="mw-btn-primary mw-dead-cta" data-ref="btnRespawn">
              重新踏入荒野
            </button>
            <button type="button" class="mw-btn-secondary mw-dead-home" data-ref="btnDeadReturnTitle">
              ${ICONS.title_home}<span>返回主标题</span>
            </button>
          </div>
        </div>
      </section>
    `;

    this.indexRefs(this.container);
    this.buildCompassTicks();
    this.renderSurvivalNotes();
    this.bindEvents();
  }

  private indexRefs(node: HTMLElement): void {
    const ref = node.dataset?.ref;
    if (ref) this.els[ref] = node;
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i];
      if (child instanceof HTMLElement) this.indexRefs(child);
    }
  }

  private buildCompassTicks(): void {
    const strip = this.els.compassStrip;
    if (!strip) return;
    const pixelsPerDeg = 3.1;
    const widthDeg = 1080;
    strip.style.width = `${widthDeg * pixelsPerDeg}px`;

    const parts: string[] = [];
    for (let cycle = -1; cycle <= 1; cycle++) {
      for (const mark of COMPASS_MARKS) {
        const degAbs = cycle * 360 + mark.deg;
        const x = (degAbs + 360) * pixelsPerDeg;
        if (mark.major && mark.zh) {
          parts.push(
            `<span class="mw-cmp-major" style="left:${x.toFixed(1)}px"><span class="mw-cmp-zh">${mark.zh}</span><span class="mw-cmp-sub">${mark.deg === 0 ? '000' : String(mark.deg).padStart(3, '0')}</span></span>`
          );
        } else {
          parts.push(`<span class="mw-cmp-minor" style="left:${x.toFixed(1)}px"></span>`);
        }
      }
    }
    strip.innerHTML = parts.join('');
  }

  private renderSurvivalNotes(): void {
    if (!this.els.notesList || !this.els.notesToggleLabel) return;
    // Keep collapsed default ultra-compact (1 crisp line) so all 5 landmark cards fit unclipped at 1440x699!
    const notes = this.survivalNotesExpanded
      ? [
          '山雨与深夜会带走体温，靠近点燃的营火可烘干湿衣并迅速回暖。',
          '砍伐云杉可获原木与枯枝，用以搭建营火、避风木棚与石垒路标（按 [R] 旋转）。',
          '水壶灌入生湖水须在营火旁煮沸饮用；缝制鹿皮披肩与防雨斗篷可持久御寒。',
          '登顶霜顶主峰与古烽火台交互点燃圣火，破云天光将照亮整座雾岭山谷。',
        ]
      : [
          '寒雨星夜易失温，营火可烘衣；制御寒衣物、煮沸湖水并登顶点燃霜顶烽火。',
        ];
    this.els.notesList.innerHTML = notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('');
    this.setText(this.els.notesToggleLabel, this.survivalNotesExpanded ? '收起' : '展开 +3');
    this.toggleClass(this.els.survivalNotes, 'expanded', this.survivalNotesExpanded);
    this.updateScrollFade(this.els.landmarksList, this.els.landmarksFadeBottom);
  }

  private listen<K extends keyof HTMLElementEventMap>(
    target: EventTarget | null,
    type: K | string,
    handler: (ev: Event) => void
  ): void {
    if (!target) return;
    target.addEventListener(type, handler);
    this.listeners.push(() => target.removeEventListener(type, handler));
  }

  private triggerContinueSave(): void {
    const extWin = window as unknown as {
      __MISTWILD__?: { continueSave?: () => void; loadSave?: () => void };
    };
    if (typeof this.callbacks.onContinueSave === 'function') {
      this.callbacks.onContinueSave();
    } else if (typeof extWin.__MISTWILD__?.continueSave === 'function') {
      extWin.__MISTWILD__.continueSave();
    } else if (typeof extWin.__MISTWILD__?.loadSave === 'function') {
      extWin.__MISTWILD__.loadSave();
    } else {
      this.callbacks.onStartGame();
    }
  }

  private triggerReturnToTitle(): void {
    this.internalHasInteracted = false;
    this.activeDiscoveryId = null;
    this.notifFirstSeen.clear();
    this.lastObservedSummitLit = false;
    this.lastSaveSig = '';
    if (this.summitVictoryHideTimer !== null) {
      window.clearTimeout(this.summitVictoryHideTimer);
      this.summitVictoryHideTimer = null;
    }
    if (this.els.summitVictoryBanner) {
      this.els.summitVictoryBanner.classList.remove('active');
      this.setDisplay(this.els.summitVictoryBanner, false);
    }
    if (typeof this.callbacks.onReturnToTitle === 'function') {
      this.callbacks.onReturnToTitle();
    } else {
      this.callbacks.onResetGame();
    }
  }

  private bindEvents(): void {
    // Prevent clicks/pointerdowns inside interactive panels from bleeding down to the 3D canvas / pointer lock
    const stopUiBubble = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (target && target.closest('.ui-interactive')) {
        e.stopPropagation();
      }
    };
    this.listen(this.container, 'mousedown', stopUiBubble);
    this.listen(this.container, 'pointerdown', stopUiBubble);

    // Track first real player interaction in gameplay so pointer-lock hint & frame-1 pickup grace clear immediately
    this.listen(window, 'mousedown', (e) => {
      if (this.currentScreen !== 'playing') return;
      const target = e.target as HTMLElement | null;
      if (target && target.closest('.ui-interactive')) return;
      this.internalHasInteracted = true;
    });
    this.listen(window, 'mousemove', (e) => {
      if (this.currentScreen !== 'playing') {
        this.lastPointerPos = null;
        return;
      }
      const me = e as MouseEvent;
      if (this.lastPointerPos) {
        const dist = Math.hypot(me.clientX - this.lastPointerPos.x, me.clientY - this.lastPointerPos.y);
        if (dist > 6 || Math.abs(me.movementX) + Math.abs(me.movementY) > 4) {
          this.internalHasInteracted = true;
        }
      }
      this.lastPointerPos = { x: me.clientX, y: me.clientY };
    });
    this.listen(window, 'keydown', (e) => {
      const ke = e as KeyboardEvent;
      if (isTypingElement(ke.target)) return;

      if (this.currentScreen === 'playing') {
        if (
          ke.code === 'KeyW' ||
          ke.code === 'KeyA' ||
          ke.code === 'KeyS' ||
          ke.code === 'KeyD' ||
          ke.code === 'Space' ||
          ke.code === 'KeyE' ||
          ke.code === 'KeyF' ||
          ke.code === 'KeyR' ||
          ke.code.startsWith('Arrow')
        ) {
          this.internalHasInteracted = true;
        }
        if (ke.code === 'KeyH' && !ke.repeat && !(this.lastSnapshot?.photoMode.active)) {
          this.toggleImmersiveHud();
        }
      }
    });

    const bindClick = (el: HTMLElement | null | undefined, fn: (e: MouseEvent) => void) => {
      if (!el) return;
      this.listen(el, 'click', (ev) => {
        ev.stopPropagation();
        if (ev.currentTarget instanceof HTMLElement) {
          ev.currentTarget.blur();
        }
        fn(ev as MouseEvent);
      });
    };

    // Title Screen
    bindClick(this.els.btnStartGame, () => this.callbacks.onStartGame());
    bindClick(this.els.btnContinueSave, () => this.triggerContinueSave());
    this.listen(this.els.titleMoodsGrid, 'click', (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('.mw-mood-chip');
      if (!btn) return;
      btn.blur();
      const hours = parseFloat(btn.dataset.hours || '7.5');
      const weather = (btn.dataset.weather || 'clear') as WeatherType;
      this.callbacks.onSetTimeOfDay(hours);
      this.callbacks.onSetWeather(weather);
    });

    // HUD Shortcuts & Quick Tools
    const unlockPointerSafely = () => {
      if (document.pointerLockElement && typeof document.exitPointerLock === 'function') {
        try {
          document.exitPointerLock();
        } catch {
          /* ignore */
        }
      }
    };
    bindClick(this.els.btnOpenCrafting, () => {
      unlockPointerSafely();
      this.callbacks.onOpenCrafting();
    });
    bindClick(this.els.btnOpenMap, () => {
      unlockPointerSafely();
      this.callbacks.onToggleMap();
    });
    bindClick(this.els.minimapTrigger, () => {
      unlockPointerSafely();
      this.callbacks.onToggleMap();
    });
    bindClick(this.els.btnOpenPhoto, () => {
      unlockPointerSafely();
      this.callbacks.onUpdatePhotoMode({ active: true });
    });
    bindClick(this.els.btnToggleHud, () => this.toggleImmersiveHud());
    bindClick(this.els.immersiveRestorePill, () => this.setImmersiveHud(false));
    bindClick(this.els.btnPauseHint, () => {
      unlockPointerSafely();
      // CRITICAL BUG FIX: Always open Pause & Settings modal cleanly when clicking HUD [设置 Esc] button!
      if (typeof this.callbacks.onPauseGame === 'function') {
        this.callbacks.onPauseGame();
      } else {
        const extWin = window as unknown as {
          __MISTWILD__?: { setScreen?: (s: GameSnapshot['screen']) => void };
        };
        if (typeof extWin.__MISTWILD__?.setScreen === 'function') {
          extWin.__MISTWILD__.setScreen('paused');
        } else {
          this.fpsNoticeUntil = performance.now() + 2200;
        }
      }
    });
    bindClick(this.els.btnCancelPlacement, () => this.callbacks.onCancelPlacement());

    this.listen(this.els.toolBelt, 'click', (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('.mw-tool-slot');
      if (!btn || btn.classList.contains('locked')) return;
      btn.blur();
      const slot = btn.dataset.tool as ToolSlot | undefined;
      if (slot) this.callbacks.onEquipTool(slot);
    });

    // Crafting Modal + Scroll Fade Tracking
    bindClick(this.els.btnCloseCrafting, () => this.callbacks.onCloseCrafting());
    this.listen(this.els.craftCategoryTabs, 'click', (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('.mw-cat-tab');
      if (!btn) return;
      btn.blur();
      const cat = btn.dataset.cat as 'all' | RecipeDefinition['category'] | undefined;
      if (cat) {
        this.craftCategory = cat;
        this.lastCraftSig = '';
        if (this.lastSnapshot) this.updateCrafting(this.lastSnapshot, true);
      }
    });
    this.listen(this.els.backpackList, 'scroll', () => {
      this.updateScrollFade(this.els.backpackList, this.els.backpackFadeBottom);
    });
    this.listen(this.els.recipesList, 'scroll', () => {
      this.updateScrollFade(this.els.recipesList, this.els.recipesFadeBottom);
    });
    this.listen(this.els.backpackList, 'click', (ev) => {
      const consumeBtn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-consume-item]');
      if (consumeBtn && !consumeBtn.disabled) {
        consumeBtn.blur();
        const id = consumeBtn.dataset.consumeItem as ItemId | undefined;
        if (id) this.callbacks.onConsumeItem(id);
        return;
      }
      const equipBtn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-equip-slot]');
      if (equipBtn && !equipBtn.disabled) {
        equipBtn.blur();
        const slot = equipBtn.dataset.equipSlot as ToolSlot | undefined;
        if (slot) this.callbacks.onEquipTool(slot);
      }
    });
    this.listen(this.els.recipesList, 'click', (ev) => {
      const craftBtn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-craft-recipe]');
      if (!craftBtn || craftBtn.disabled) return;
      craftBtn.blur();
      const recipeId = craftBtn.dataset.craftRecipe as RecipeDefinition['id'] | undefined;
      if (recipeId) this.callbacks.onCraftRecipe(recipeId);
    });

    // Field Map Modal + Scroll Fade Tracking
    bindClick(this.els.btnCloseMap, () => this.callbacks.onToggleMap());
    bindClick(this.els.btnToggleNotes, () => {
      this.survivalNotesExpanded = !this.survivalNotesExpanded;
      this.renderSurvivalNotes();
    });
    this.listen(this.els.landmarksList, 'scroll', () => {
      this.updateScrollFade(this.els.landmarksList, this.els.landmarksFadeBottom);
    });

    // Pause & Settings Modal
    bindClick(this.els.btnResumeTop, () => this.callbacks.onResumeGame());
    bindClick(this.els.btnResumeBottom, () => this.callbacks.onResumeGame());
    bindClick(this.els.btnReturnToTitle, () => this.triggerReturnToTitle());
    bindClick(this.els.btnPausePhoto, () => {
      this.callbacks.onResumeGame();
      this.callbacks.onUpdatePhotoMode({ active: true });
    });

    this.listen(this.els.pauseWeatherBtns, 'click', (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-weather]');
      if (!btn) return;
      btn.blur();
      const w = btn.dataset.weather as WeatherType | undefined;
      if (w) this.callbacks.onSetWeather(w);
    });

    this.listen(this.els.pauseTimePresets, 'click', (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-time-preset]');
      if (!btn) return;
      btn.blur();
      const preset = btn.dataset.timePreset as keyof typeof TIME_PRESET_HOURS | undefined;
      if (preset && TIME_PRESET_HOURS[preset] !== undefined) {
        this.callbacks.onSetTimeOfDay(TIME_PRESET_HOURS[preset]);
      }
    });

    this.listen(this.els.pauseQualityBtns, 'click', (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-quality]');
      if (!btn) return;
      btn.blur();
      const q = btn.dataset.quality as QualityPreset | undefined;
      if (q) this.callbacks.onApplySettings({ quality: q });
    });

    for (const key of [
      'shadowsEnabled',
      'godRaysEnabled',
      'ssaoEnabled',
      'waterReflections',
      'cameraBob',
      'showFps',
      'dynamicWeather',
    ] as const) {
      bindClick(this.els[`tog_${key}`], () => {
        if (!this.lastSnapshot) return;
        const cur = this.lastSnapshot.settings[key];
        this.callbacks.onApplySettings({ [key]: !cur });
      });
    }

    bindClick(this.els.tog_immersiveHud, () => this.toggleImmersiveHud());

    this.bindRange(this.els.sliderPauseTime, (v) => this.callbacks.onSetTimeOfDay(v));
    this.bindRange(this.els.sliderTimeSpeed, (v) => this.callbacks.onApplySettings({ timeSpeed: v }));
    this.bindRange(this.els.sliderMasterVol, (v) => this.callbacks.onApplySettings({ masterVolume: v }));
    this.bindRange(this.els.sliderAmbientVol, (v) => this.callbacks.onApplySettings({ ambientVolume: v }));
    this.bindRange(this.els.sliderSfxVol, (v) => this.callbacks.onApplySettings({ sfxVolume: v }));
    this.bindRange(this.els.sliderFov, (v) => this.callbacks.onApplySettings({ fov: Math.round(v) }));
    this.bindRange(this.els.sliderSens, (v) => this.callbacks.onApplySettings({ mouseSensitivity: v }));

    bindClick(this.els.btnResetGame, () => {
      if (!this.resetConfirmArmed) {
        this.resetConfirmArmed = true;
        this.setText(this.els.btnResetGame, '再次点击确认重置');
        this.toggleClass(this.els.btnResetGame, 'armed', true);
        if (this.resetConfirmTimer !== null) window.clearTimeout(this.resetConfirmTimer);
        this.resetConfirmTimer = window.setTimeout(() => {
          this.resetConfirmArmed = false;
          this.setText(this.els.btnResetGame, '重置远征');
          this.toggleClass(this.els.btnResetGame, 'armed', false);
        }, 3600);
      } else {
        this.resetConfirmArmed = false;
        if (this.resetConfirmTimer !== null) window.clearTimeout(this.resetConfirmTimer);
        this.setText(this.els.btnResetGame, '重置远征');
        this.toggleClass(this.els.btnResetGame, 'armed', false);
        this.callbacks.onResetGame();
      }
    });

    // Photo Mode Bar
    this.bindRange(this.els.photoFov, (v) => this.callbacks.onUpdatePhotoMode({ fov: Math.round(v) }));
    this.bindRange(this.els.photoTime, (v) => this.callbacks.onUpdatePhotoMode({ timeOverride: v }));
    this.bindRange(this.els.photoExp, (v) =>
      this.callbacks.onUpdatePhotoMode({ exposureBias: Math.round(v * 10) / 10 })
    );

    this.listen(this.els.photoGradeBtns, 'click', (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-grade]');
      if (!btn) return;
      btn.blur();
      const grade = parseInt(btn.dataset.grade || '0', 10);
      this.callbacks.onSetColorGrade?.(grade);
      if (this.lastSnapshot) {
        (this.lastSnapshot as ExtendedSnapshot).colorGrade = grade;
        this.updatePhotoMode(this.lastSnapshot);
      }
    });

    bindClick(this.els.btnPhotoResetTime, () => this.callbacks.onUpdatePhotoMode({ timeOverride: null }));
    bindClick(this.els.btnPhotoLetterbox, () => {
      if (!this.lastSnapshot) return;
      this.callbacks.onUpdatePhotoMode({ letterbox: !this.lastSnapshot.photoMode.letterbox });
    });
    bindClick(this.els.btnPhotoHideHud, () => {
      if (!this.lastSnapshot) return;
      this.callbacks.onUpdatePhotoMode({ hideHud: !this.lastSnapshot.photoMode.hideHud });
    });
    bindClick(this.els.photoRestorePill, () => this.callbacks.onUpdatePhotoMode({ hideHud: false }));
    bindClick(this.els.btnCapturePhoto, () => {
      this.triggerShutterFlash();
      this.callbacks.onCapturePhoto();
    });
    bindClick(this.els.btnClosePhoto, () => this.callbacks.onClosePhotoMode());

    // Fallen screen
    bindClick(this.els.btnRespawn, () => this.callbacks.onResetGame());
    bindClick(this.els.btnDeadReturnTitle, () => this.triggerReturnToTitle());
  }

  private bindRange(el: HTMLElement, onChange: (val: number) => void): void {
    this.listen(el, 'input', () => {
      if (el instanceof HTMLInputElement) {
        onChange(parseFloat(el.value));
      }
    });
  }

  // =========================================================================
  // UPDATE HELPERS PER SCREEN
  // =========================================================================

  private updateAmbientOverlays(snapshot: ExtendedSnapshot, nowMs: number): void {
    const playing = snapshot.screen === 'playing' || snapshot.screen === 'paused';
    const v = snapshot.vitals;

    const warmthOn = playing && v.isWarmingByFire;
    this.toggleClass(this.els.vignetteWarmth, 'active', warmthOn);

    const isWarmBeaconVictory = Boolean(snapshot.summitBeaconLit && v.isWarmingByFire);
    const frostSeverity = playing && !isWarmBeaconVictory ? clamp((34 - v.warmth) / 34, 0, 1) : 0;
    const frostEl = this.els.vignetteFrost;
    this.toggleClass(frostEl, 'active', !isWarmBeaconVictory && (frostSeverity > 0.04 || (playing && v.freezing)));
    if (frostEl) {
      const opacity = playing && !isWarmBeaconVictory ? (v.freezing ? Math.max(0.62, frostSeverity) : frostSeverity * 0.65) : 0;
      frostEl.style.opacity = opacity.toFixed(2);
    }

    this.toggleClass(this.els.vignetteUnderwater, 'active', playing && v.isUnderwater);

    const pulse = snapshot.lastActionPulse;
    if (playing && pulse && pulse.type === 'hit' && pulse.t !== this.lastHitPulseTime) {
      this.lastHitPulseTime = pulse.t;
      this.triggerDamageFlash(1.0);
    }
    void nowMs;
  }

  private updateLoading(snapshot: GameSnapshot): void {
    const pct = Math.round(clamp(snapshot.loadingProgress, 0, 1) * 100);
    this.setText(this.els.loadingPct, `${pct}%`);
    this.setText(this.els.loadingStatus, snapshot.loadingStatus || '正在唤醒雾岭山谷...');
    this.els.loadingFill.style.width = `${pct}%`;
  }

  private updateTitle(snapshot: ExtendedSnapshot): void {
    const atmo = snapshot.atmosphere;
    const isNight = Boolean(atmo.isNight);
    const weatherLabel = getWeatherLabel(atmo.weather);
    const cond = `${formatDay(atmo.dayCount)} · ${formatTimeOfDay(atmo.timeOfDay)} · ${weatherLabel} · ${formatTemperature(snapshot.vitals.ambientTempC)}`;
    this.setText(this.els.titleTelemConditions, cond);
    this.setText(this.els.titleTelemQuality, QUALITY_LABELS[snapshot.settings.quality].zh);
    const titleIconKey = `${atmo.weather}_${isNight ? 'night' : 'day'}`;
    if (this.els.titleTelemIcon.dataset.key !== titleIconKey) {
      this.els.titleTelemIcon.dataset.key = titleIconKey;
      this.els.titleTelemIcon.innerHTML = iconForWeather(atmo.weather, isNight);
      this.toggleClass(this.els.titleTelemIcon, 'is-night', isNight);
    }

    // Continue Save button (shown whenever hasSaveData is true or localStorage save exists)
    const localSave = detectLocalSaveSummary();
    const hasSave = Boolean(snapshot.hasSaveData || this.externalHasSaveData || localSave.hasSave);
    const snapSummary =
      snapshot.saveSummary && snapshot.saveSummary !== 'CONTINUE EXPEDITION'
        ? snapshot.saveSummary
        : '';
    const extSummary =
      this.externalSaveSummary && this.externalSaveSummary !== 'CONTINUE EXPEDITION'
        ? this.externalSaveSummary
        : '';
    const summary = snapSummary || extSummary || localSave.summary || '继续上次远征';
    const saveSig = `${hasSave}#${summary}`;
    if (saveSig !== this.lastSaveSig) {
      this.lastSaveSig = saveSig;
      this.setDisplay(this.els.btnContinueSave, hasSave);
      if (hasSave) {
        this.setText(this.els.continueSaveSub, summary);
      }
    }

    let activeMoodId = '';
    if (atmo.weather === 'misty' && Math.abs(atmo.timeOfDay - 6.4) < 1.8) activeMoodId = 'dawn_mist';
    else if (atmo.weather === 'rain' && Math.abs(atmo.timeOfDay - 21.2) < 2.2) activeMoodId = 'rainy_night';
    else if (atmo.weather === 'clear') {
      if (Math.abs(atmo.timeOfDay - 12.5) < 2.0) activeMoodId = 'clear_noon';
      else if (Math.abs(atmo.timeOfDay - 17.4) < 1.8) activeMoodId = 'golden_hour';
      else if (atmo.timeOfDay > 21.0 || atmo.timeOfDay < 4.2) activeMoodId = 'starry_night';
    }
    const chips = this.els.titleMoodsGrid.querySelectorAll<HTMLButtonElement>('.mw-mood-chip');
    chips.forEach((chip) => {
      this.toggleClass(chip, 'active', chip.dataset.mood === activeMoodId);
    });
  }

  private updateHud(snapshot: ExtendedSnapshot, nowMs: number, screenChanged: boolean): void {
    const { vitals, inventory, atmosphere, player, settings, metrics } = snapshot;
    const canteen = extractCanteenReadout(snapshot);
    const clothing = extractClothingReadout(snapshot);

    // Top-left landmark tally
    const totalLm = snapshot.landmarks?.length || 5;
    this.setText(this.els.hudDiscoveredCount, `${snapshot.discoveredCount} / ${totalLm}`);

    // Top-center compass ribbon + bearing + optional waypoint pip
    const compass = formatCompassBearing(player.yaw);
    const strip = this.els.compassStrip;
    const win = strip.parentElement;
    const winW = win ? win.clientWidth || 320 : 320;
    const pixelsPerDeg = 3.1;
    const offsetX = winW * 0.5 - (360 + compass.bearing) * pixelsPerDeg;
    strip.style.transform = `translate3d(${offsetX.toFixed(1)}px, 0, 0)`;
    this.setText(this.els.compassBearing, `${compass.degreesLabel} · ${compass.cardinalZh}`);
    this.setText(this.els.hudMinimapBearing, `${compass.cardinalZh} · ${compass.degreesLabel}`);

    this.updateCompassWaypoint(snapshot);

    // Time / day / weather / temp pill — renders crescent moon + stars at night & supports snow!
    const weatherKey = atmosphere.weather;
    const isNight = Boolean(atmosphere.isNight);
    const weatherIconKey = `${weatherKey}_${isNight ? 'night' : 'day'}`;
    if (this.els.hudWeatherIcon.dataset.weather !== weatherIconKey) {
      this.els.hudWeatherIcon.dataset.weather = weatherIconKey;
      this.els.hudWeatherIcon.innerHTML = iconForWeather(weatherKey, isNight);
      this.toggleClass(this.els.hudWeatherIcon, 'is-night', isNight);
    }
    this.setText(this.els.hudClock, formatTimeOfDay(atmosphere.timeOfDay));
    this.setText(this.els.hudDay, formatDay(atmosphere.dayCount));
    this.setText(this.els.hudWeather, getWeatherLabel(weatherKey));
    this.setText(this.els.hudTemp, formatTemperature(vitals.ambientTempC));
    this.toggleClass(this.els.hudTemp, 'cold', vitals.ambientTempC <= 3.5 || vitals.freezing);
    this.toggleClass(this.els.hudTemp, 'warm', vitals.isWarmingByFire);

    // Top-right FPS readout (optional setting OR brief notice when clicking Settings pill)
    const showFps = settings.showFps;
    const showNotice = nowMs < this.fpsNoticeUntil;
    if (showFps) {
      this.setDisplay(this.els.hudFps, true);
      this.setText(
        this.els.hudFps,
        `${metrics.fps} FPS · ${metrics.frameTimeMs.toFixed(1)}ms · ${metrics.drawCalls} DC`
      );
      this.toggleClass(this.els.hudFps, 'notice', false);
    } else if (showNotice) {
      this.setDisplay(this.els.hudFps, true);
      this.setText(this.els.hudFps, '按 Esc 打开设置与画质面板');
      this.toggleClass(this.els.hudFps, 'notice', true);
    } else {
      this.setDisplay(this.els.hudFps, false);
    }

    // Top-right LIVE 110m player-centered local topographic HUD minimap (~16fps, instant snap on enter!)
    if (!this.immersiveHud && (screenChanged || this.lastMinimapDrawMs < 0 || nowMs - this.lastMinimapDrawMs >= 60)) {
      this.lastMinimapDrawMs = nowMs;
      const mmCanvas = this.els.hudMinimapCanvas as HTMLCanvasElement;
      this.minimap.renderMinimap(mmCanvas, snapshot, {
        structures: this.structuresProvider ? this.structuresProvider() : undefined,
        playerPos: player.position,
        playerYaw: player.yaw,
        playerWarmingByFire: vitals.isWarmingByFire,
        nearestFireDistance: snapshot.nearestFireDistance,
        summitBeaconLit: Boolean(snapshot.summitBeaconLit || snapshot.summitFireLit),
        snapCenter: screenChanged,
      });
    }

    // Center reticle, bow draw ring & contextual interaction prompt
    this.updateReticleAndInteraction(snapshot, nowMs);

    // Bottom-left survival vitals + canteen & truthful warmth clothing status chips
    this.updateVitals(snapshot, canteen, clothing);

    // Bottom-right resources & quick-tool belt (with zero-ambiguity canteen readout)
    this.updateQuickBelt(snapshot, canteen, nowMs);

    // Bottom-center placement banner & auto-hiding pointer-lock hint
    this.updatePlacementBanner(snapshot);
    const externalHasInteracted = Boolean(snapshot.hasInteracted);
    const elapsedSincePlaying = nowMs - this.playingEnteredAtMs;
    const showPointerHint =
      !snapshot.pointerLocked &&
      !externalHasInteracted &&
      !this.internalHasInteracted &&
      !snapshot.photoMode.active &&
      !this.immersiveHud &&
      elapsedSincePlaying < POINTER_HINT_AUTO_HIDE_MS;
    this.setDisplay(this.els.pointerHint, showPointerHint);

    // Notifications: poetic discovery banner + summit beacon auto-trigger + expedition toasts
    this.updateNotifications(snapshot, nowMs);
  }

  private updateCompassWaypoint(snapshot: ExtendedSnapshot): void {
    const wpEl = this.els.compassWaypoint;
    const px = snapshot.player.position.x;
    const pz = snapshot.player.position.z;

    let label = '';
    let wx = 0;
    let wz = 0;
    let tone = 'amber';

    const structures: PlacedStructure[] = this.structuresProvider
      ? this.structuresProvider()
      : snapshot.structures ?? [];
    const litFires = structures.filter((s) => s.type === 'campfire' && s.lit);
    if (litFires.length > 0) {
      let bestD = 55;
      for (const f of litFires) {
        const d = Math.hypot(f.x - px, f.z - pz);
        if (d < bestD) {
          bestD = d;
          label = '营火';
          wx = f.x;
          wz = f.z;
          tone = 'fire';
        }
      }
    }

    if (!label) {
      let bestD = 999;
      for (const lm of snapshot.landmarks) {
        if (lm.discovered) continue;
        const d = Math.hypot(lm.position.x - px, lm.position.z - pz);
        if (d < bestD) {
          bestD = d;
          label = lm.name;
          wx = lm.position.x;
          wz = lm.position.z;
          tone = 'landmark';
        }
      }
    }

    if (!label) {
      this.setDisplay(wpEl, false);
      return;
    }

    const targetBearing = yawToBearingFromDelta(wx - px, wz - pz);
    const playerBearing = formatCompassBearing(snapshot.player.yaw).bearing;
    const delta = ((targetBearing - playerBearing + 540) % 360) - 180;
    const inView = Math.abs(delta) <= 62;

    this.setDisplay(wpEl, true);
    wpEl.dataset.tone = tone;
    const arrow = inView ? '◆' : delta < 0 ? '◀' : '▶';
    const dist = formatDistance(Math.hypot(wx - px, wz - pz));
    this.setText(wpEl, `${arrow} ${label} · ${dist}`);
  }

  private updateReticleAndInteraction(snapshot: ExtendedSnapshot, nowMs: number): void {
    const { interaction, inventory } = snapshot;
    const hasTarget = interaction !== null;
    this.toggleClass(this.els.reticle, 'has-target', hasTarget);
    this.bowAiming = inventory.equippedTool === 'bow' && inventory.bowDrawAmount > 0.05;
    this.toggleClass(this.els.reticleWrap, 'bow-aiming', this.bowAiming);

    const showBow = inventory.equippedTool === 'bow' && inventory.bowDrawAmount > 0.01;
    this.setDisplay(this.els.bowDrawRing, showBow);
    this.setDisplay(this.els.bowReadout, showBow);
    if (showBow) {
      const circ = 2 * Math.PI * 26;
      const draw = clamp(inventory.bowDrawAmount, 0, 1);
      const offset = circ * (1 - draw);
      if (this.els.bowDrawArc?.style) {
        this.els.bowDrawArc.style.strokeDashoffset = offset.toFixed(1);
      }
      this.toggleClass(this.els.bowDrawArc, 'charged', draw >= 0.95);
      const arrows = inventory.items.arrow || 0;
      this.setText(this.els.bowReadout, `蓄力 ${Math.round(draw * 100)}% · 箭 ×${arrows}`);
    }

    const promptEl = this.els.interactionPrompt;
    if (!interaction) {
      this.setDisplay(promptEl, false);
      return;
    }

    // Keep hunting sightline crystal clear while drawing bow (suppress passive resource/tree/water prompts!)
    if (
      this.bowAiming &&
      (interaction.type === 'resource' ||
        interaction.type === 'tree' ||
        interaction.type === 'water' ||
        interaction.type === 'rust_cache')
    ) {
      this.setDisplay(promptEl, false);
      return;
    }

    // Suppress passive ground-stone/branch pickup prompt on spawn frame 1 so opening vistas stay pristine!
    const justSpawned =
      nowMs - this.playingEnteredAtMs < SPAWN_INTERACTION_GRACE_MS &&
      !this.internalHasInteracted &&
      !snapshot.hasInteracted;
    if (
      justSpawned &&
      interaction.type === 'resource' &&
      (interaction.label.includes('溪石') || interaction.label.includes('枯枝'))
    ) {
      this.setDisplay(promptEl, false);
      return;
    }

    this.setDisplay(promptEl, true);
    const parsed = parseActionHint(interaction.actionHint || '');
    if (parsed.key) {
      this.setDisplay(this.els.interactionKey, true);
      this.setText(this.els.interactionKey, parsed.key);
    } else {
      this.setDisplay(this.els.interactionKey, false);
    }
    this.setText(this.els.interactionText, parsed.text || interaction.label);

    if (interaction.sublabel) {
      this.setDisplay(this.els.interactionSub, true);
      this.setText(this.els.interactionSub, interaction.sublabel);
    } else if (interaction.label && parsed.text && interaction.label !== parsed.text) {
      this.setDisplay(this.els.interactionSub, true);
      this.setText(this.els.interactionSub, `${interaction.label} · ${formatDistance(interaction.distance)}`);
    } else {
      this.setDisplay(this.els.interactionSub, false);
    }

    if (interaction.secondaryHint) {
      this.setDisplay(this.els.interactionSecondary, true);
      this.setText(this.els.interactionSecondary, interaction.secondaryHint);
    } else {
      this.setDisplay(this.els.interactionSecondary, false);
    }

    if (typeof interaction.progress === 'number' && interaction.progress > 0) {
      this.setDisplay(this.els.interactionProgressWrap, true);
      this.els.interactionProgressFill.style.width = `${Math.round(clamp(interaction.progress, 0, 1) * 100)}%`;
    } else {
      this.setDisplay(this.els.interactionProgressWrap, false);
    }
  }

  private updateVitals(
    snapshot: GameSnapshot,
    canteen: ReturnType<typeof extractCanteenReadout>,
    clothing: ReturnType<typeof extractClothingReadout>
  ): void {
    const v = snapshot.vitals;
    const hpPct = clamp((v.health / Math.max(1, v.maxHealth)) * 100, 0, 100);
    const stPct = clamp((v.stamina / Math.max(1, v.maxStamina)) * 100, 0, 100);
    const wmPct = clamp((v.warmth / Math.max(1, v.maxWarmth)) * 100, 0, 100);
    const brPct = clamp(v.breath, 0, 100);
    const thPct = clamp(v.thirst, 0, 100);
    const huPct = clamp(v.hunger, 0, 100);

    this.setVitalBar('Health', hpPct, Math.round(v.health), hpPct < 28);
    this.setVitalBar('Stamina', stPct, Math.round(v.stamina), v.exhausted || stPct < 18);
    this.setVitalBar('Warmth', wmPct, Math.round(v.warmth), v.freezing || wmPct < 26);
    this.setVitalBar('Thirst', thPct, Math.round(v.thirst), thPct < 22);
    this.setVitalBar('Hunger', huPct, Math.round(v.hunger), huPct < 22);

    this.toggleClass(this.els.rowWarmth, 'warming', v.isWarmingByFire);
    this.toggleClass(this.els.rowWarmth, 'freezing', v.freezing || wmPct < 28);
    this.toggleClass(this.els.vitalsPanel, 'by-fire', v.isWarmingByFire);
    this.toggleClass(this.els.vitalsPanel, 'freezing', v.freezing || wmPct < 22);

    const vitalAlert =
      hpPct < 42 ||
      wmPct < 36 ||
      thPct < 24 ||
      huPct < 24 ||
      v.isWarmingByFire ||
      v.isUnderwater ||
      v.freezing;
    this.toggleClass(this.els.vitalsPanel, 'alert', vitalAlert);

    const showBreath = v.isUnderwater || v.breath < 98.5;
    this.setDisplay(this.els.breathPanel, showBreath);
    if (showBreath) {
      this.setVitalBar('Breath', brPct, Math.round(v.breath), brPct < 28);
    }

    const chips = getVitalStatusChips(v, { clothing, canteen });
    const sig = chips.map((c) => `${c.id}:${c.label}:${c.tone}`).join('|');
    if (this.els.vitalsChips.dataset.sig !== sig) {
      this.els.vitalsChips.dataset.sig = sig;
      this.els.vitalsChips.innerHTML = chips
        .map((c) => `<span class="mw-status-chip ${c.tone}">${escapeHtml(c.label)}</span>`)
        .join('');
    }
  }

  private setVitalBar(suffix: string, pct: number, displayVal: number, low: boolean): void {
    const fill = this.els[`bar${suffix}`];
    const val = this.els[`val${suffix}`];
    if (fill) fill.style.width = `${pct.toFixed(1)}%`;
    if (val) this.setText(val, String(displayVal));
    const row = fill?.closest('.mw-vital-row');
    if (row instanceof HTMLElement) {
      this.toggleClass(row, 'low', low);
    }
  }

  private updateQuickBelt(
    snapshot: GameSnapshot,
    canteen: ReturnType<typeof extractCanteenReadout>,
    nowMs: number
  ): void {
    const { inventory } = snapshot;

    for (const r of QUICK_RESOURCES) {
      const count = inventory.items[r.id] || 0;
      const prev = this.lastResourceCounts[r.id];
      this.lastResourceCounts[r.id] = count;

      const badge = this.els[`res_${r.id}`];
      const valEl = this.els[`resval_${r.id}`];
      if (valEl) this.setText(valEl, String(count));
      if (badge) {
        this.toggleClass(badge, 'empty', count === 0);
        if (prev !== undefined && count > prev) {
          this.toggleClass(badge, 'flash', true);
          const existing = this.resourceFlashTimers[r.id];
          if (existing !== undefined) window.clearTimeout(existing);
          this.resourceFlashTimers[r.id] = window.setTimeout(() => {
            this.toggleClass(badge, 'flash', false);
          }, 650);
        }
      }
    }

    // Quick-tool belt slots (clear, non-clipped canteen water readout!)
    for (const slot of TOOL_ORDER) {
      const btn = this.els[`tool_${slot}`];
      const sub = this.els[`toolsub_${slot}`];
      const def = TOOL_LABELS[slot];
      const owned = !def.item || (inventory.items[def.item] || 0) > 0;
      const active = inventory.equippedTool === slot;

      if (btn) {
        this.toggleClass(btn, 'active', active);
        this.toggleClass(btn, 'locked', !owned);
        if (slot === 'canteen') {
          btn.title = canteen.label;
        }
      }

      if (sub) {
        let label = '';
        if (slot === 'bow') {
          const arrows = inventory.items.arrow || 0;
          label = owned ? `箭×${arrows}` : '未制作';
        } else if (slot === 'canteen') {
          label = canteen.shortLabel;
          this.toggleClass(sub, 'canteen-empty', canteen.owned && canteen.isEmpty);
          this.toggleClass(sub, 'canteen-raw', canteen.hasRawWater);
        } else if (slot === 'axe' || slot === 'torch') {
          label = owned ? '' : '未制作';
        } else {
          label = active ? '当前' : '';
        }
        this.setText(sub, label);
      }
    }
    void nowMs;
  }

  private updatePlacementBanner(snapshot: GameSnapshot): void {
    const placing = snapshot.inventory.activePlacement;
    const banner = this.els.placementBanner;
    if (!placing) {
      this.setDisplay(banner, false);
      return;
    }

    this.setDisplay(banner, true);
    const zhName = placing === 'campfire' ? '营火' : placing === 'shelter' ? '木棚庇护所' : '石垒路标';
    this.setText(this.els.placementName, zhName);
    if (this.els.placementIcon.dataset.struct !== placing) {
      this.els.placementIcon.dataset.struct = placing;
      this.els.placementIcon.innerHTML = iconForStructure(placing);
    }

    const validEl = this.els.placementValid;
    this.toggleClass(banner, 'invalid', !snapshot.shelterPreviewValid);
    this.toggleClass(validEl, 'valid', snapshot.shelterPreviewValid);
    this.toggleClass(validEl, 'invalid', !snapshot.shelterPreviewValid);
    this.setText(validEl, snapshot.shelterPreviewValid ? '地形平整 · 可放置' : '坡度过大 · 无法放置');
  }

  private updateNotifications(snapshot: GameSnapshot, nowMs: number): void {
    const list = snapshot.notifications || [];
    const activeIds = new Set<number>();

    let activeDiscovery: NotificationMessage | null = null;
    const activeToasts: Array<{ msg: NotificationMessage; opacity: number }> = [];

    for (const msg of list) {
      activeIds.add(msg.id);
      let firstSeen = this.notifFirstSeen.get(msg.id);
      if (firstSeen === undefined) {
        firstSeen = nowMs;
        this.notifFirstSeen.set(msg.id, firstSeen);

        // Auto-detect Frostspire Summit Beacon ignition notifications for epic victory banner
        const combined = `${msg.text || ''} ${msg.subtext || ''}`;
        if (
          (msg.kind === 'discovery' || msg.kind === 'success') &&
          (combined.includes('烽火') ||
            (combined.includes('霜顶主峰') && (combined.includes('点燃') || combined.includes('点亮'))))
        ) {
          this.triggerSummitVictory(
            msg.text && msg.text.length >= 4 ? msg.text : '霜顶烽火已点燃',
            msg.subtext && msg.subtext.length >= 6
              ? msg.subtext
              : '破云天光倾泻雾岭山谷，镜水冰湖映出你的荣光。'
          );
        }
      }
      const ageSec = (nowMs - firstSeen) / 1000;

      if (msg.kind === 'discovery') {
        if (ageSec <= 5.2) {
          activeDiscovery = msg;
        }
      } else if (ageSec <= 4.2) {
        const fadeIn = clamp(ageSec / 0.25, 0, 1);
        const fadeOut = clamp((4.2 - ageSec) / 0.65, 0, 1);
        activeToasts.push({ msg, opacity: Math.min(fadeIn, fadeOut) });
      }
    }

    for (const id of Array.from(this.notifFirstSeen.keys())) {
      if (!activeIds.has(id)) this.notifFirstSeen.delete(id);
    }

    const discEl = this.els.discoveryBanner;
    const summitShowing = this.els.summitVictoryBanner && this.els.summitVictoryBanner.style.display !== 'none';
    // Suppress discovery banner while drawing bow so hunting sightlines (10_bow_drawn_hunt.jpg) stay completely unobstructed!
    if (activeDiscovery && !summitShowing && !this.bowAiming) {
      this.setDisplay(discEl, true);
      if (this.activeDiscoveryId !== activeDiscovery.id) {
        this.activeDiscoveryId = activeDiscovery.id;
        this.setText(this.els.discoveryTitle, activeDiscovery.text);
        this.setText(this.els.discoverySub, activeDiscovery.subtext || '');
        discEl.classList.remove('enter');
        void discEl.offsetWidth;
        discEl.classList.add('enter');
      }
      const ageSec = (nowMs - (this.notifFirstSeen.get(activeDiscovery.id) ?? nowMs)) / 1000;
      discEl.style.opacity = String(clamp((5.2 - ageSec) / 0.85, 0, 1));
    } else {
      this.activeDiscoveryId = null;
      this.setDisplay(discEl, false);
    }

    const stackEl = this.els.toastsStack;
    const visibleToasts = activeToasts.slice(-3);
    if (visibleToasts.length === 0) {
      if (stackEl.childElementCount > 0) stackEl.innerHTML = '';
      return;
    }

    const sig = visibleToasts.map((t) => t.msg.id).join(',');
    if (stackEl.dataset.sig !== sig) {
      stackEl.dataset.sig = sig;
      stackEl.innerHTML = visibleToasts
        .map(
          (t) => `
          <div class="mw-toast mw-toast-${t.msg.kind}" data-toast-id="${t.msg.id}">
            <span class="mw-toast-mark"></span>
            <div class="mw-toast-body">
              <div class="mw-toast-text">${escapeHtml(t.msg.text)}</div>
              ${t.msg.subtext ? `<div class="mw-toast-sub">${escapeHtml(t.msg.subtext)}</div>` : ''}
            </div>
          </div>`
        )
        .join('');
    }

    for (const t of visibleToasts) {
      const node = stackEl.querySelector<HTMLElement>(`[data-toast-id="${t.msg.id}"]`);
      if (node) node.style.opacity = t.opacity.toFixed(2);
    }
  }

  // =========================================================================
  // CRAFTING & BACKPACK MODAL (EXPEDITION LEATHER & AGED PARCHMENT CRAFT)
  // =========================================================================

  private updateCrafting(snapshot: ExtendedSnapshot, force: boolean): void {
    const { vitals, inventory, recipes, itemDefs, nearestFireDistance, nearestFireLit } = snapshot;
    const fireReady = nearestFireLit && nearestFireDistance < 6.5;
    const canteen = extractCanteenReadout(snapshot);
    const clothing = extractClothingReadout(snapshot);
    const itemsRecord = inventory.items as Record<string, number>;

    // Campfire proximity medallion
    const firePill = this.els.craftFireStatus;
    firePill.className = `mw-fire-status-pill ${fireReady ? 'ready' : nearestFireDistance < 8 ? 'unlit' : 'none'}`;
    if (fireReady) {
      firePill.innerHTML = `${ICONS.fire_nearby}<span>营火正旺 · ${formatDistance(nearestFireDistance)} · 可煮沸净水与炙烤</span>`;
    } else if (nearestFireDistance < 8) {
      firePill.innerHTML = `${ICONS.fire_nearby}<span>附近有未点燃营火 · ${formatDistance(nearestFireDistance)}</span>`;
    } else {
      firePill.innerHTML = `${ICONS.fire_nearby}<span>未靠近营火 · 烹饪与煮沸需点燃篝火</span>`;
    }

    // Compact engraved vitals strip inside satchel
    const hp = Math.round(vitals.health);
    const wm = Math.round(vitals.warmth);
    const hu = Math.round(vitals.hunger);
    const th = Math.round(vitals.thirst);
    const vitalsHtml = `
      <span class="mw-mini-vital health">${ICONS.health}<b>${hp}</b> 生命</span>
      <span class="mw-mini-vital ${vitals.freezing ? 'frost' : 'warm'}">${ICONS.warmth}<b>${wm}</b> 体温</span>
      <span class="mw-mini-vital hunger">${ICONS.hunger}<b>${hu}</b> 饱食</span>
      <span class="mw-mini-vital thirst">${ICONS.thirst}<b>${th}</b> 水分</span>
    `;
    if (this.els.backpackVitals.dataset.html !== vitalsHtml) {
      this.els.backpackVitals.dataset.html = vitalsHtml;
      this.els.backpackVitals.innerHTML = vitalsHtml;
    }

    // 1) Canteen Pouch (crystal-clear boiled water vs unmade canteen vs raw lake water!)
    const totalCanteenFilled = (canteen.charges ?? 0) + canteen.rawCharges;
    const canteenPipsHtml = canteen.owned
      ? `<span class="mw-canteen-pips">${Array.from({ length: canteen.maxCharges }, (_, i) => {
          const isRaw = i >= (canteen.charges ?? 0) && i < totalCanteenFilled;
          const isSafe = i < (canteen.charges ?? 0);
          return `<i class="${isSafe ? 'filled' : isRaw ? 'raw' : ''}"></i>`;
        }).join('')}</span>`
      : '';

    let canteenDetailHtml = '';
    if (!canteen.owned) {
      canteenDetailHtml = `
        <div class="mw-canteen-lines">
          <span class="mw-canteen-boiled">${escapeHtml(canteen.waterLabel)}</span>
          <span class="mw-canteen-state">${escapeHtml(canteen.statusLabel)}</span>
        </div>`;
    } else if (canteen.hasRawWater) {
      canteenDetailHtml = `
        <div class="mw-canteen-lines">
          <span class="mw-canteen-raw-label">${escapeHtml(canteen.label)}</span>
        </div>`;
    } else {
      canteenDetailHtml = `<div class="mw-gear-tile-sub">${escapeHtml(canteen.label)}</div>`;
    }

    // 2) Dedicated 3-Slot Worn Clothing / Warmth Gear Rack (TRUTHFUL bonuses matching catalog.ts!)
    const clothingSlotsHtml = `
      <div class="mw-clothing-rack">
        <div class="mw-clothing-rack-head">
          <span class="mw-clothing-rack-title">御寒装束 · 穿戴槽</span>
          <span class="mw-clothing-summary-badge">
            ${
              clothing.items.length > 0
                ? `保暖 ${escapeHtml(clothing.totalWarmthLabel)}${clothing.rainProtection ? ' · 68%防雨' : ''}`
                : '单层秋装 · 0/3'
            }
          </span>
        </div>
        <div class="mw-clothing-slots">
          ${clothing.slots
            .map((slot) => {
              const ico = iconForClothingSlot(slot.id, slot.equipped);
              return `
                <div class="mw-cloth-slot ${slot.equipped ? 'worn' : 'empty'} ${slot.rainProof ? 'rain' : 'warm'}" title="${escapeHtml(slot.name)}：${escapeHtml(slot.statDesc)}">
                  <div class="mw-cloth-slot-ico">${ico}</div>
                  <div class="mw-cloth-slot-info">
                    <span class="mw-cloth-slot-name">${escapeHtml(slot.name)}</span>
                    <span class="mw-cloth-slot-bonus">${escapeHtml(slot.bonusText)}</span>
                  </div>
                  <span class="mw-cloth-slot-state">${slot.equipped ? '已穿戴' : '未制'}</span>
                </div>`;
            })
            .join('')}
        </div>
      </div>
    `;

    const gearHtml = `
      <div class="mw-gear-tile canteen ${canteen.owned ? 'owned' : 'unowned'} ${canteen.owned && canteen.isEmpty ? 'empty' : ''} ${canteen.hasRawWater ? 'has-raw' : ''}">
        <div class="mw-gear-tile-ico">${ICONS.canteen}</div>
        <div class="mw-gear-tile-body">
          <div class="mw-gear-tile-head">
            <span class="mw-gear-tile-title">饮水补给</span>
            ${canteenPipsHtml}
          </div>
          ${canteenDetailHtml}
        </div>
      </div>
      ${clothingSlotsHtml}
    `;

    const gearSig = `${canteen.label}#${canteen.charges}#${canteen.rawCharges}#${clothing.slots.map((s) => `${s.id}:${s.equipped}`).join(',')}#${clothing.totalWarmthLabel}`;
    if (this.lastCanteenSig + '|' + this.lastClothingSig !== gearSig) {
      this.lastCanteenSig = canteen.label + String(canteen.charges) + ':' + String(canteen.rawCharges);
      this.lastClothingSig = clothing.slots.map((s) => `${s.id}:${s.equipped}`).join(',') + clothing.totalWarmthLabel;
      this.els.backpackGear.innerHTML = gearHtml;
    }

    // Compute craftable status for each recipe (blocking re-crafting already-worn clothing!)
    const isClothingRecipe = (r: RecipeDefinition): boolean =>
      Boolean(r.outputItem && isClothingItem(r.outputItem, itemDefs[r.outputItem] as GameSnapshot['itemDefs'][ItemId]));

    const isRecipeAlreadyWornClothing = (r: RecipeDefinition): boolean =>
      isClothingRecipe(r) && Boolean(r.outputItem && (itemsRecord[r.outputItem] || 0) > 0);

    const isRecipeCraftable = (r: RecipeDefinition): { ok: boolean; reason: string } => {
      if (isRecipeAlreadyWornClothing(r)) {
        return { ok: false, reason: '已穿戴' };
      }
      if (r.requiresNearbyFire && !fireReady) {
        return { ok: false, reason: '需靠近点燃营火' };
      }
      for (const [matId, need] of Object.entries(r.costs) as Array<[ItemId, number | undefined]>) {
        if (!need) continue;
        const have = itemsRecord[matId] || 0;
        if (have < need) {
          return { ok: false, reason: '材料不足' };
        }
      }
      return { ok: true, reason: '' };
    };

    const craftableCount = recipes.filter((r) => isRecipeCraftable(r).ok).length;
    this.setText(this.els.craftableSummary, `当前可制作 ${craftableCount} 项`);

    const itemIdsSet = new Set<string>([
      ...DEFAULT_ITEM_IDS,
      ...Object.keys(DEFAULT_ITEM_NAMES),
      ...Object.keys(itemDefs || {}),
      ...Object.keys(inventory.items || {}),
    ]);
    const allItemIds = Array.from(itemIdsSet) as ItemId[];

    const invSig = allItemIds.map((id) => `${id}:${itemsRecord[id] || 0}`).join('|');
    const recipesSig = recipes
      .map((r) => `${r.id}:${r.name}:${r.description}:${Object.entries(r.costs).map(([k, v]) => `${k}${v}`).join('')}`)
      .join(',');
    const itemsDefsSig = Object.keys(itemDefs || {}).join(',');
    const sig = `${invSig}#${inventory.equippedTool}#${fireReady}#${this.craftCategory}#${recipesSig}#${itemsDefsSig}#${canteen.charges}#${canteen.rawCharges}`;
    if (!force && sig === this.lastCraftSig) {
      this.updateScrollFade(this.els.backpackList, this.els.backpackFadeBottom);
      this.updateScrollFade(this.els.recipesList, this.els.recipesFadeBottom);
      return;
    }
    this.lastCraftSig = sig;

    // Update category tab active state
    const tabs = this.els.craftCategoryTabs.querySelectorAll<HTMLButtonElement>('.mw-cat-tab');
    tabs.forEach((t) => this.toggleClass(t, 'active', t.dataset.cat === this.craftCategory));

    // Render Left Column: Satchel Backpack Items
    const ownedItems = allItemIds.filter((id) => (itemsRecord[id] || 0) > 0);
    ownedItems.sort((a, b) => {
      const da = itemDefs[a];
      const db = itemDefs[b];
      const rank = (id: ItemId, edible?: boolean, equip?: string) => {
        if (edible) return 0;
        if (isClothingItem(id, itemDefs[id])) return 1;
        if (equip) return 2;
        if (id === 'wood' || id === 'stick' || id === 'stone' || id === 'flint' || (id as string) === 'deer_hide') return 3;
        return 4;
      };
      return rank(a, Boolean(da?.edible), da?.equippable) - rank(b, Boolean(db?.edible), db?.equippable);
    });

    if (ownedItems.length === 0) {
      this.els.backpackList.innerHTML = `
        <div class="mw-empty-pack">
          <div class="mw-empty-ico">${ICONS.backpack}</div>
          <p>行囊尚空</p>
          <small>在林间搜寻枯枝、河滩石块与浆果丛，制作你的第一把石斧与御寒营火。</small>
        </div>
      `;
    } else {
      this.els.backpackList.innerHTML = ownedItems
        .map((id) => {
          const count = itemsRecord[id] || 0;
          const def = itemDefs[id];
          const name = formatItemName(id, def);
          const desc = def?.description || '';
          const edibleInfo = def ? describeEdibleAction(id, def) : null;
          const rawEquip = (def as { equippable?: string } | undefined)?.equippable;
          const equipSlot = isValidToolSlot(rawEquip) ? rawEquip : undefined;
          const isEquipped = equipSlot && inventory.equippedTool === equipSlot;
          const clothingMeta = CLOTHING_ITEM_META[id];
          const isClothing = isClothingItem(id, def);

          let actionBtn = `<span class="mw-item-passive-tag">材料</span>`;
          if (id === 'canteen' && edibleInfo) {
            if (canteen.charges !== null && canteen.charges <= 0 && !canteen.hasRawWater) {
              actionBtn = `<span class="mw-item-passive-tag empty-canteen">水壶空 · 湖畔装满</span>`;
            } else if (canteen.hasRawWater && (!canteen.charges || canteen.charges <= 0)) {
              actionBtn = `<span class="mw-item-passive-tag raw-canteen">壶内生水 · 营火煮沸</span>`;
            } else {
              actionBtn = `
                <button type="button" class="mw-item-action consume" data-consume-item="${id}">
                  ${edibleInfo.verb}
                </button>`;
            }
          } else if (edibleInfo) {
            actionBtn = `
              <button type="button" class="mw-item-action consume" data-consume-item="${id}">
                ${edibleInfo.verb}
              </button>`;
          } else if (equipSlot) {
            actionBtn = `
              <button type="button" class="mw-item-action equip ${isEquipped ? 'equipped' : ''}" data-equip-slot="${equipSlot}">
                ${isEquipped ? '已装备' : '装备'}
              </button>`;
          } else if (isClothing) {
            actionBtn = `<span class="mw-item-worn-tag">✓ 穿戴中</span>`;
          } else if (id === 'arrow') {
            actionBtn = `<span class="mw-item-passive-tag">弓矢</span>`;
          } else if ((id as string) === 'deer_hide') {
            actionBtn = `<span class="mw-item-passive-tag hide-mat">制衣良材</span>`;
          }

          // Truthful readable descriptions — exact bonuses, zero '+14°' lies!
          let detailText = edibleInfo ? edibleInfo.effect : desc;
          if (id === 'canteen') {
            detailText = `${canteen.label}${desc ? ` · ${desc}` : ''}`;
          } else if (clothingMeta) {
            detailText = `${clothingMeta.statDesc} — ${desc}`;
          }

          return `
            <div class="mw-item-card ${edibleInfo ? 'consumable' : isClothing ? 'clothing' : equipSlot ? 'tool' : 'resource'}">
              <div class="mw-item-icon">${iconForItem(id)}</div>
              <div class="mw-item-info">
                <div class="mw-item-top">
                  <span class="mw-item-name">${escapeHtml(name)}</span>
                  <span class="mw-item-count">×${count}</span>
                </div>
                <div class="mw-item-desc">${escapeHtml(detailText)}</div>
              </div>
              ${actionBtn}
            </div>
          `;
        })
        .join('');
    }

    // Render Right Column: Aged Field-Journal Parchment Crafting Recipes
    const filtered =
      this.craftCategory === 'all'
        ? recipes
        : recipes.filter((r) => r.category === this.craftCategory);

    if (filtered.length === 0) {
      this.els.recipesList.innerHTML = `<div class="mw-empty-pack"><p>此分类暂无配方</p></div>`;
    } else {
      this.els.recipesList.innerHTML = filtered
        .map((r) => {
          const check = isRecipeCraftable(r);
          const catInfo = RECIPE_CATEGORY_LABELS[r.category] || RECIPE_CATEGORY_LABELS.survival;
          const costEntries = Object.entries(r.costs) as Array<[ItemId, number]>;
          const costsHtml = costEntries
            .map(([matId, need]) => {
              const have = itemsRecord[matId] || 0;
              const enough = have >= need;
              const matName = formatItemName(matId, itemDefs[matId]);
              return `
                <span class="mw-cost-pill ${enough ? 'met' : 'missing'}">
                  <span class="mw-cost-ico">${iconForItem(matId)}</span>
                  <span>${escapeHtml(matName)}</span>
                  <b>${have}/${need}</b>
                </span>`;
            })
            .join('');

          const clothingMeta = r.outputItem ? CLOTHING_ITEM_META[r.outputItem] : undefined;
          const wornClothing = isRecipeAlreadyWornClothing(r);

          const outputTag = r.createsStructure
            ? '放置建筑'
            : clothingMeta
            ? clothingMeta.bonusText
            : r.outputCount && r.outputCount > 1
            ? `产出 ×${r.outputCount}`
            : '手作装备';

          const fireBadge = r.requiresNearbyFire
            ? `<span class="mw-recipe-fire ${fireReady ? 'ready' : 'needed'}">${ICONS.fire_nearby}${fireReady ? '营火就绪' : '需点燃营火'}</span>`
            : '';

          const alreadyOwned =
            !r.createsStructure &&
            r.outputItem &&
            (itemsRecord[r.outputItem] || 0) > 0 &&
            r.outputItem !== 'arrow' &&
            r.outputItem !== 'boiled_water' &&
            r.outputItem !== 'cooked_meat' &&
            r.outputItem !== 'cooked_fish' &&
            r.outputItem !== 'herb';

          const actionLabel =
            wornClothing
              ? '已穿戴'
              : r.category === 'cooking'
              ? '烹饪'
              : r.createsStructure
              ? '开始建造'
              : clothingMeta
              ? '缝制'
              : alreadyOwned && check.ok
              ? '再制'
              : '制作';

          return `
            <article class="mw-recipe-card ${check.ok ? 'craftable' : 'locked'} ${wornClothing ? 'worn-gear' : alreadyOwned ? 'owned' : ''}">
              <div class="mw-recipe-head">
                <div class="mw-recipe-icon">${iconForRecipe(r.id)}</div>
                <div class="mw-recipe-title-wrap">
                  <div class="mw-recipe-title-line">
                    <h4>${escapeHtml(r.name)}</h4>
                    <span class="mw-recipe-cat ${clothingMeta ? 'cloth-bonus' : ''}">${escapeHtml(catInfo.zh)} · ${escapeHtml(outputTag)}</span>
                    ${wornClothing ? `<span class="mw-recipe-owned">${ICONS.check}已穿戴</span>` : alreadyOwned ? `<span class="mw-recipe-owned">${ICONS.check}已备</span>` : ''}
                    ${fireBadge}
                  </div>
                  <p class="mw-recipe-desc">${escapeHtml(r.description)}</p>
                </div>
              </div>
              <div class="mw-recipe-foot">
                <div class="mw-recipe-costs">${costsHtml}</div>
                <button
                  type="button"
                  class="mw-craft-btn ${check.ok ? 'ready' : ''}"
                  data-craft-recipe="${r.id}"
                  ${check.ok ? '' : 'disabled'}
                  title="${escapeHtml(check.ok ? `${actionLabel}${r.name}` : check.reason)}"
                >
                  <span>${check.ok ? actionLabel : check.reason}</span>
                </button>
              </div>
            </article>
          `;
        })
        .join('');
    }

    // Update smooth bottom scroll fade affordances after DOM commit
    requestAnimationFrame(() => {
      this.updateScrollFade(this.els.backpackList, this.els.backpackFadeBottom);
      this.updateScrollFade(this.els.recipesList, this.els.recipesFadeBottom);
    });
  }

  // =========================================================================
  // FIELD MAP & DISCOVERY JOURNAL MODAL (UNCLIPPED 5 LANDMARKS + ZERO DUPLICATES)
  // =========================================================================

  private updateMapModal(snapshot: ExtendedSnapshot, nowMs: number, screenChanged: boolean): void {
    const landmarks = snapshot.landmarks || [];
    const discovered = landmarks.filter((l) => l.discovered).length;
    this.setText(this.els.mapProgressBadge, `已勘察地标 ${discovered} / ${landmarks.length}`);

    const dotsHtml = landmarks
      .map((l) => `<span class="mw-prog-dot ${l.discovered ? 'done' : ''}" title="${escapeHtml(l.name)}"></span>`)
      .join('');
    if (this.els.journalProgressDots.dataset.html !== dotsHtml) {
      this.els.journalProgressDots.dataset.html = dotsHtml;
      this.els.journalProgressDots.innerHTML = dotsHtml;
    }

    // Render full Swiss Alpine parchment Field Map canvas cleanly
    if (screenChanged || nowMs - this.lastFieldMapDrawMs >= 66) {
      this.lastFieldMapDrawMs = nowMs;
      const mapCanvas = this.els.fieldMapCanvas as HTMLCanvasElement;
      const size = Math.min(Math.max(320, mapCanvas.clientWidth || 430), 560);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetPx = Math.round(size * dpr);
      if (mapCanvas.width !== targetPx || mapCanvas.height !== targetPx) {
        mapCanvas.width = targetPx;
        mapCanvas.height = targetPx;
      }
      this.minimap.render(mapCanvas, snapshot, {
        structures: this.structuresProvider ? this.structuresProvider() : undefined,
        playerPos: snapshot.player.position,
        playerYaw: snapshot.player.yaw,
        playerWarmingByFire: snapshot.vitals.isWarmingByFire,
        nearestFireDistance: snapshot.nearestFireDistance,
        summitBeaconLit: Boolean(snapshot.summitBeaconLit || snapshot.summitFireLit),
      });
    }

    const px = snapshot.player.position.x;
    const pz = snapshot.player.position.z;
    const elev = this.heightSampler ? this.heightSampler(px, pz) : estimateValleyHeight(px, pz);
    const compass = formatCompassBearing(snapshot.player.yaw);
    const atmo = snapshot.atmosphere;

    const telemHtml = `
      <span>坐标 <b>X ${Math.round(px)} · Z ${Math.round(pz)}</b></span>
      <span>海拔 <b>${estimateElevationLabel(elev)}</b></span>
      <span>朝向 <b>${compass.degreesLabel} ${compass.cardinalZh}</b></span>
      <span>天候 <b>${formatDay(atmo.dayCount)} ${formatTimeOfDay(atmo.timeOfDay)} · ${getWeatherLabel(atmo.weather)} ${formatTemperature(snapshot.vitals.ambientTempC)}</b></span>
    `;
    if (this.els.mapTelemetry.dataset.html !== telemHtml) {
      this.els.mapTelemetry.dataset.html = telemHtml;
      this.els.mapTelemetry.innerHTML = telemHtml;
    }

    const structureCount =
      (this.structuresProvider ? this.structuresProvider().length : snapshot.craftedStructuresCount) || 0;
    const statsHtml = `
      <div class="mw-stat-tile">
        <span class="mw-stat-label">存活天数</span>
        <strong>${Math.max(1, Math.floor(snapshot.daysSurvived))}</strong>
      </div>
      <div class="mw-stat-tile">
        <span class="mw-stat-label">已勘察地标</span>
        <strong>${discovered} / ${landmarks.length}</strong>
      </div>
      <div class="mw-stat-tile">
        <span class="mw-stat-label">搭建建筑</span>
        <strong>${structureCount}</strong>
      </div>
      <div class="mw-stat-tile">
        <span class="mw-stat-label">山谷时刻</span>
        <strong>${formatWeatherTimePoetry(atmo)}</strong>
      </div>
    `;
    if (this.els.mapStatsRow.dataset.html !== statsHtml) {
      this.els.mapStatsRow.dataset.html = statsHtml;
      this.els.mapStatsRow.innerHTML = statsHtml;
    }

    // Landmark Journal Cards (all 5 fit cleanly unclipped at 1440x699!)
    const summitLit = Boolean(snapshot.summitBeaconLit || snapshot.summitFireLit);
    const lmSig = `${summitLit ? '1' : '0'}#${landmarks
      .map((l) => {
        const d = Math.round(Math.hypot(l.position.x - px, l.position.z - pz));
        return `${l.id}:${l.discovered}:${d}`;
      })
      .join('|')}`;
    if (screenChanged || lmSig !== this.lastMapJournalSig) {
      this.lastMapJournalSig = lmSig;
      this.els.landmarksList.innerHTML = landmarks
        .map((lm) => this.renderLandmarkCard(lm, snapshot, summitLit))
        .join('');
      requestAnimationFrame(() => {
        this.updateScrollFade(this.els.landmarksList, this.els.landmarksFadeBottom);
      });
    }
  }

  private renderLandmarkCard(lm: LandmarkInfo, snapshot: ExtendedSnapshot, summitLit: boolean): string {
    const dist = Math.hypot(
      lm.position.x - snapshot.player.position.x,
      lm.position.z - snapshot.player.position.z
    );
    const cleanStoryNote = (lm.storyNote || '').replace(/。””$/, '。”').trim();
    const formattedStoryNote =
      cleanStoryNote.includes('“') || cleanStoryNote.includes('”')
        ? cleanStoryNote
        : `“${cleanStoryNote}”`;
    if (lm.discovered) {
      const summitExtra =
        lm.id === 'frostspire_summit'
          ? `<div class="mw-lm-summit-tag ${summitLit ? 'lit' : ''}">${ICONS.campfire}<span>${
              summitLit ? '霜顶烽火已点燃 · 光芒照亮整座山谷' : '峰顶烽火台已就绪 · 靠近按 [E] 点燃照亮山谷'
            }</span></div>`
          : '';
      return `
        <article class="mw-landmark-card discovered">
          <div class="mw-lm-header">
            <div class="mw-lm-crest discovered">${ICONS.check}</div>
            <div class="mw-lm-titles">
              <div class="mw-lm-name">${escapeHtml(lm.name)}</div>
              <div class="mw-lm-en">${escapeHtml(lm.englishName)}</div>
            </div>
            <span class="mw-lm-badge discovered">${ICONS.check}<span>已勘察 · ${formatDistance(dist)}</span></span>
          </div>
          <p class="mw-lm-desc">${escapeHtml(lm.description)}</p>
          <blockquote class="mw-lm-lore">${escapeHtml(formattedStoryNote)}</blockquote>
          ${summitExtra}
        </article>
      `;
    }

    return `
      <article class="mw-landmark-card undiscovered">
        <div class="mw-lm-header">
          <div class="mw-lm-crest undiscovered">${ICONS.compass}</div>
          <div class="mw-lm-titles">
            <div class="mw-lm-name">${escapeHtml(lm.name)}</div>
            <div class="mw-lm-en">${escapeHtml(lm.englishName)}</div>
          </div>
          <span class="mw-lm-badge undiscovered">${formatDistance(dist)}</span>
        </div>
        <p class="mw-lm-desc">${escapeHtml(lm.description)}</p>
        <div class="mw-lm-locked-note">
          ${ICONS.lock}<span>踏入此地标范围，解锁尘封的荒野手记</span>
        </div>
      </article>
    `;
  }

  // =========================================================================
  // PAUSE & SETTINGS MODAL
  // =========================================================================

  private updatePaused(snapshot: ExtendedSnapshot, screenChanged: boolean): void {
    const { atmosphere, settings } = snapshot;

    const wBtns = this.els.pauseWeatherBtns.querySelectorAll<HTMLButtonElement>('[data-weather]');
    wBtns.forEach((b) => this.toggleClass(b, 'active', b.dataset.weather === atmosphere.weather));

    const tBtns = this.els.pauseTimePresets.querySelectorAll<HTMLButtonElement>('[data-time-preset]');
    tBtns.forEach((b) => {
      const key = b.dataset.timePreset as keyof typeof TIME_PRESET_HOURS | undefined;
      const h = key ? TIME_PRESET_HOURS[key] : -99;
      this.toggleClass(b, 'active', Math.abs(atmosphere.timeOfDay - h) < 1.1);
    });

    const qBtns = this.els.pauseQualityBtns.querySelectorAll<HTMLButtonElement>('[data-quality]');
    qBtns.forEach((b) => this.toggleClass(b, 'active', b.dataset.quality === settings.quality));

    for (const key of [
      'shadowsEnabled',
      'godRaysEnabled',
      'ssaoEnabled',
      'waterReflections',
      'cameraBob',
      'showFps',
      'dynamicWeather',
    ] as const) {
      const val = key === 'dynamicWeather' ? Boolean(settings.dynamicWeather ?? snapshot.dynamicWeatherEnabled ?? true) : Boolean(settings[key]);
      this.toggleClass(this.els[`tog_${key}`], 'on', val);
    }
    this.toggleClass(this.els.tog_immersiveHud, 'on', this.immersiveHud);

    this.syncRange(this.els.sliderPauseTime, atmosphere.timeOfDay, screenChanged);
    this.setText(this.els.valPauseTime, formatTimeOfDay(atmosphere.timeOfDay));

    this.syncRange(this.els.sliderTimeSpeed, settings.timeSpeed, screenChanged);
    this.setText(this.els.valTimeSpeed, settings.timeSpeed <= 0.02 ? '静止' : `${settings.timeSpeed.toFixed(1)}×`);

    this.syncRange(this.els.sliderMasterVol, settings.masterVolume, screenChanged);
    this.setText(this.els.valMasterVol, `${Math.round(settings.masterVolume * 100)}%`);

    this.syncRange(this.els.sliderAmbientVol, settings.ambientVolume, screenChanged);
    this.setText(this.els.valAmbientVol, `${Math.round(settings.ambientVolume * 100)}%`);

    this.syncRange(this.els.sliderSfxVol, settings.sfxVolume, screenChanged);
    this.setText(this.els.valSfxVol, `${Math.round(settings.sfxVolume * 100)}%`);

    this.syncRange(this.els.sliderFov, settings.fov, screenChanged);
    this.setText(this.els.valFov, `${Math.round(settings.fov)}°`);

    this.syncRange(this.els.sliderSens, settings.mouseSensitivity, screenChanged);
    this.setText(this.els.valSens, settings.mouseSensitivity.toFixed(2));
    void WEATHER_LABELS;
  }

  // =========================================================================
  // CINEMATIC PHOTO MODE
  // =========================================================================

  private updatePhotoMode(snapshot: GameSnapshot): void {
    const pm: PhotoModeState = snapshot.photoMode;
    const effectiveTime = pm.timeOverride !== null ? pm.timeOverride : snapshot.atmosphere.timeOfDay;

    this.syncRange(this.els.photoFov, pm.fov, false);
    this.setText(this.els.photoFovVal, `${Math.round(pm.fov)}°`);

    this.syncRange(this.els.photoTime, effectiveTime, false);
    this.setText(this.els.photoTimeVal, formatTimeOfDay(effectiveTime));
    this.setDisplay(this.els.btnPhotoResetTime, pm.timeOverride !== null);

    this.syncRange(this.els.photoExp, pm.exposureBias, false);
    const sign = pm.exposureBias > 0.05 ? '+' : '';
    this.setText(this.els.photoExpVal, `${sign}${pm.exposureBias.toFixed(1)} EV`);

    const curGrade = snapshot.colorGrade ?? 0;
    const gBtns = this.els.photoGradeBtns?.querySelectorAll<HTMLButtonElement>('[data-grade]');
    gBtns?.forEach((b) => this.toggleClass(b, 'active', parseInt(b.dataset.grade || '0', 10) === curGrade));

    this.toggleClass(this.els.btnPhotoLetterbox, 'active', pm.letterbox);
    this.toggleClass(this.els.btnPhotoHideHud, 'active', pm.hideHud);
  }

  private triggerShutterFlash(): void {
    const el = this.els.shutterFlash;
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
    if (this.lastShutterTimer !== null) window.clearTimeout(this.lastShutterTimer);
    this.lastShutterTimer = window.setTimeout(() => {
      el.classList.remove('flash');
    }, 420);
  }

  // =========================================================================
  // FALLEN / MEMORIAL SCREEN
  // =========================================================================

  private updateDead(snapshot: GameSnapshot): void {
    const totalLm = snapshot.landmarks?.length || 5;
    const html = `
      <div class="mw-dead-stat"><span>存活天数</span><strong>${Math.max(1, Math.floor(snapshot.daysSurvived))} 天</strong></div>
      <div class="mw-dead-stat"><span>荒野印记</span><strong>${snapshot.discoveredCount} / ${totalLm}</strong></div>
      <div class="mw-dead-stat"><span>搭建建筑</span><strong>${snapshot.craftedStructuresCount} 处</strong></div>
    `;
    if (this.els.deadStats.dataset.html !== html) {
      this.els.deadStats.dataset.html = html;
      this.els.deadStats.innerHTML = html;
    }
  }

  // =========================================================================
  // LIGHTWEIGHT DOM DIFFING & SCROLL FADE UTILITIES
  // =========================================================================

  private updateScrollFade(listEl: HTMLElement | undefined, fadeEl: HTMLElement | undefined): void {
    if (!listEl || !fadeEl) return;
    const remaining = listEl.scrollHeight - listEl.clientHeight - listEl.scrollTop;
    const canScrollDown = listEl.scrollHeight > listEl.clientHeight + 6 && remaining > 6;
    this.toggleClass(fadeEl, 'visible', canScrollDown);
    if (listEl === this.els.recipesList && this.els.recipesScrollHint) {
      this.setDisplay(this.els.recipesScrollHint, canScrollDown);
    }
  }

  private setText(el: HTMLElement | undefined, text: string): void {
    if (el && el.textContent !== text) {
      el.textContent = text;
    }
  }

  private setDisplay(el: HTMLElement | undefined, visible: boolean): void {
    if (!el) return;
    const next = visible ? '' : 'none';
    if (el.style.display !== next) {
      el.style.display = next;
    }
  }

  private toggleClass(el: HTMLElement | undefined, cls: string, on: boolean): void {
    if (!el) return;
    if (el.classList.contains(cls) !== on) {
      el.classList.toggle(cls, on);
    }
  }

  private syncRange(el: HTMLElement | undefined, value: number, force: boolean): void {
    if (!(el instanceof HTMLInputElement)) return;
    if (!force && document.activeElement === el) return;
    const str = String(value);
    if (Math.abs(parseFloat(el.value) - value) > 0.005) {
      el.value = str;
    }
    const min = parseFloat(el.min || '0');
    const max = parseFloat(el.max || '100');
    const pct = max > min ? clamp(((value - min) / (max - min)) * 100, 0, 100) : 0;
    el.style.setProperty('--range-pct', `${pct.toFixed(1)}%`);
  }
}

function yawToBearingFromDelta(dx: number, dz: number): number {
  const rad = Math.atan2(dx, -dz);
  return ((rad * 180) / Math.PI + 360) % 360;
}
