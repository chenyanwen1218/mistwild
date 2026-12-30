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
  describeEdibleAction,
  escapeHtml,
  estimateElevationLabel,
  formatCompassBearing,
  formatDay,
  formatDistance,
  formatTemperature,
  formatTimeOfDay,
  formatWeatherTimePoetry,
  getVitalStatusChips,
  parseActionHint,
  QUALITY_LABELS,
  RECIPE_CATEGORY_LABELS,
  TIME_PRESET_LABELS,
  TOOL_LABELS,
  WEATHER_LABELS,
} from './formatters';
import {
  ICONS,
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
  { id: 'rainy_night', label: '篝火雨夜', sublabel: 'RAINY CAMP', hours: 21.2, weather: 'rain', icon: ICONS.rain },
  { id: 'starry_night', label: '星夜营地', sublabel: 'STARRY NIGHT', hours: 22.8, weather: 'clear', icon: ICONS.night },
];

const WEATHER_OPTIONS: WeatherType[] = ['clear', 'misty', 'overcast', 'rain', 'storm'];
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

const DEFAULT_ITEM_NAMES: Record<ItemId, string> = {
  wood: '云杉木材',
  stick: '干燥枯枝',
  stone: '河滩砾石',
  flint: '黑燧石',
  berry: '高山浆果',
  mushroom: '林地菌菇',
  herb: '野生药草',
  raw_meat: '生兽肉',
  cooked_meat: '炙烤兽肉',
  raw_fish: '湖中生鱼',
  cooked_fish: '炙烤湖鱼',
  axe: '燧石手斧',
  bow: '反曲猎弓',
  arrow: '燧石箭矢',
  torch: '松脂火把',
  canteen: '旅行水壶',
  boiled_water: '煮沸净水',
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

/**
 * AAA Chinese Wilderness Expedition UI Controller for MISTWILD.
 * Renders Loading, Title, Minimalist HUD, Crafting & Backpack, Topographic Field Map & Journal,
 * Pause & Settings, Cinematic Photo Mode, and Fallen Memorial screens.
 */
export class UIManager {
  private root: HTMLElement;
  private callbacks: IUICallbacks;
  private container: HTMLDivElement;
  private minimap: MinimapRenderer;

  private heightSampler: ((x: number, z: number) => number) | null = null;
  private structuresProvider: (() => PlacedStructure[]) | null = null;

  private listeners: Array<() => void> = [];
  private visible = true;
  private currentScreen: GameSnapshot['screen'] | null = null;
  private lastSnapshot: GameSnapshot | null = null;

  // Interactive local UI state
  private craftCategory: 'all' | RecipeDefinition['category'] = 'all';
  private resetConfirmArmed = false;
  private resetConfirmTimer: number | null = null;
  private fpsNoticeUntil = 0;

  // Notification timing tracker (independent of timestamp units!)
  private notifFirstSeen = new Map<number, number>();
  private activeDiscoveryId: number | null = null;
  private lastHitPulseTime = -1;
  private lastShutterTimer: number | null = null;

  // Change detection signatures to keep 60fps updates ultra-lightweight
  private lastBackpackSig = '';
  private lastCraftSig = '';
  private lastMapJournalSig = '';
  private lastSettingsSig = '';
  private lastResourceCounts: Partial<Record<ItemId, number>> = {};
  private resourceFlashTimers: Partial<Record<ItemId, number>> = {};
  private lastMinimapDrawMs = 0;
  private lastFieldMapDrawMs = 0;

  // Cached DOM element references
  private els: Record<string, HTMLElement> = {};

  constructor(root: HTMLElement, callbacks: IUICallbacks) {
    this.root = root;
    this.callbacks = callbacks;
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
    this.lastFieldMapDrawMs = 0;
    this.lastMinimapDrawMs = 0;
  }

  /**
   * Optional hook so built campfires, shelters, and cairns appear at exact coordinates on both maps.
   */
  setStructuresProvider(provider: () => PlacedStructure[]): void {
    this.structuresProvider = provider;
    this.lastFieldMapDrawMs = 0;
    this.lastMinimapDrawMs = 0;
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.container.style.display = visible ? '' : 'none';
  }

  update(snapshot: GameSnapshot): void {
    this.lastSnapshot = snapshot;
    if (!this.visible) return;

    const nowMs = performance.now();
    const prevScreen = this.currentScreen;
    const screenChanged = prevScreen !== snapshot.screen;
    this.currentScreen = snapshot.screen;

    // Sync top-level screen visibility & photo mode state classes
    const isPhoto = snapshot.photoMode.active && (snapshot.screen === 'playing' || snapshot.screen === 'paused');

    this.toggleClass(this.container, 'mw-screen-loading', snapshot.screen === 'loading');
    this.toggleClass(this.container, 'mw-screen-title', snapshot.screen === 'title');
    this.toggleClass(this.container, 'mw-screen-playing', snapshot.screen === 'playing');
    this.toggleClass(this.container, 'mw-screen-paused', snapshot.screen === 'paused');
    this.toggleClass(this.container, 'mw-screen-crafting', snapshot.screen === 'crafting');
    this.toggleClass(this.container, 'mw-screen-map', snapshot.screen === 'map');
    this.toggleClass(this.container, 'mw-screen-dead', snapshot.screen === 'dead');
    this.toggleClass(this.container, 'mw-photo-active', isPhoto);
    this.toggleClass(this.container, 'mw-photo-hud-hidden', isPhoto && snapshot.photoMode.hideHud);
    this.toggleClass(this.container, 'mw-letterbox-active', isPhoto && snapshot.photoMode.letterbox);

    // Update ambient atmospheric feedback overlays
    this.updateAmbientOverlays(snapshot, nowMs);

    // Sync screen section display toggles
    this.setDisplay(this.els.loadingScreen, snapshot.screen === 'loading');
    this.setDisplay(this.els.titleScreen, snapshot.screen === 'title');
    this.setDisplay(this.els.hudRoot, snapshot.screen === 'playing' && !isPhoto);
    this.setDisplay(this.els.craftingModal, snapshot.screen === 'crafting');
    this.setDisplay(this.els.mapModal, snapshot.screen === 'map');
    this.setDisplay(this.els.pausedModal, snapshot.screen === 'paused' && !isPhoto);
    this.setDisplay(this.els.photoModeBar, isPhoto && !snapshot.photoMode.hideHud);
    this.setDisplay(this.els.photoRestorePill, isPhoto && snapshot.photoMode.hideHud);
    this.setDisplay(this.els.deadScreen, snapshot.screen === 'dead');

    // Update active views
    if (snapshot.screen === 'loading') {
      this.updateLoading(snapshot);
    } else if (snapshot.screen === 'title') {
      this.updateTitle(snapshot);
    } else if (snapshot.screen === 'playing') {
      if (isPhoto) {
        this.updatePhotoMode(snapshot);
      } else {
        this.updateHud(snapshot, nowMs);
      }
    } else if (snapshot.screen === 'crafting') {
      this.updateCrafting(snapshot, screenChanged);
    } else if (snapshot.screen === 'map') {
      this.updateMapModal(snapshot, nowMs, screenChanged);
    } else if (snapshot.screen === 'paused') {
      this.updatePaused(snapshot, screenChanged);
    } else if (snapshot.screen === 'dead') {
      this.updateDead(snapshot);
    }

    // Keep 2.39:1 letterbox bars updated whenever Photo Mode letterbox is active
    this.setDisplay(this.els.letterboxTop, isPhoto && snapshot.photoMode.letterbox);
    this.setDisplay(this.els.letterboxBottom, isPhoto && snapshot.photoMode.letterbox);
  }

  dispose(): void {
    for (const off of this.listeners) off();
    this.listeners.length = 0;
    if (this.resetConfirmTimer !== null) window.clearTimeout(this.resetConfirmTimer);
    if (this.lastShutterTimer !== null) window.clearTimeout(this.lastShutterTimer);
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

    this.container.innerHTML = `
      <!-- Ambient Environmental & Cinematic Feedback Layer -->
      <div class="mw-atmosphere-layer" aria-hidden="true">
        <div class="mw-vignette-base"></div>
        <div class="mw-vignette-warmth" data-ref="vignetteWarmth"></div>
        <div class="mw-vignette-frost" data-ref="vignetteFrost"></div>
        <div class="mw-vignette-underwater" data-ref="vignetteUnderwater"></div>
        <div class="mw-vignette-hit" data-ref="vignetteHit"></div>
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
          <span data-ref="titleTelemConditions">第1天 · 07:27 · 晴朗 · 14°C</span>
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

          <button type="button" class="mw-btn-primary mw-cta-start" data-ref="btnStartGame">
            <span class="mw-cta-flame">${ICONS.flame_lit}</span>
            <span class="mw-cta-text">
              <strong>踏入荒野 · 开始探索</strong>
              <small>ENTER THE WILDERNESS</small>
            </span>
            <span class="mw-cta-arrow">${ICONS.arrow_right}</span>
          </button>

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

        <!-- Bottom keybind strip -->
        <div class="mw-title-keybinds ui-interactive">
          <div class="mw-keybind-group"><kbd>WASD</kbd><span>移动</span></div>
          <div class="mw-keybind-group"><kbd>Shift</kbd><span>疾行</span></div>
          <div class="mw-keybind-group"><kbd>Space</kbd><span>跳跃</span></div>
          <div class="mw-keybind-group"><kbd>E / F</kbd><span>交互 / 点火</span></div>
          <div class="mw-keybind-group"><kbd>左键</kbd><span>工具 / 砍伐</span></div>
          <div class="mw-keybind-group"><kbd>右键</kbd><span>防御 / 取消</span></div>
          <div class="mw-keybind-group"><kbd>Tab</kbd><span>制作背包</span></div>
          <div class="mw-keybind-group"><kbd>M</kbd><span>荒野地图</span></div>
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
            <span class="mw-time-temp" data-ref="hudTemp">14°C</span>
          </div>
        </div>

        <!-- Top-Right: shortcut pills + optional FPS + compact topographic minimap -->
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
            <button type="button" class="mw-shortcut-pill" data-ref="btnPauseHint">
              <span>设置</span><kbd>Esc</kbd>
            </button>
          </div>

          <div class="mw-fps-pill" data-ref="hudFps" style="display:none">60 FPS · 16.6ms</div>

          <div class="mw-minimap-widget" data-ref="minimapTrigger" title="点击展开全幅荒野心图 [M]">
            <div class="mw-minimap-canvas-frame">
              <canvas class="mw-minimap-canvas" data-ref="hudMinimapCanvas" width="148" height="148"></canvas>
              <span class="mw-minimap-corner nw"></span>
              <span class="mw-minimap-corner ne"></span>
              <span class="mw-minimap-corner sw"></span>
              <span class="mw-minimap-corner se"></span>
            </div>
            <div class="mw-minimap-footer">
              <span data-ref="hudMinimapBearing">北 · 020°</span>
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

        <!-- Bottom-Left: refined translucent survival vitals -->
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

        <!-- Bottom-Center: expedition toasts & build placement banner -->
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
                  <span><kbd>Q</kbd> 取消</span>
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

      <!-- 4. CRAFTING & BACKPACK MODAL -->
      <section class="mw-modal-overlay ui-interactive" data-ref="craftingModal" style="display:none">
        <div class="mw-journal-modal mw-crafting-modal">
          <header class="mw-modal-header">
            <div class="mw-modal-title-group">
              <span class="mw-modal-kicker">FIELD PACK & CRAFTING</span>
              <h2>远征背包与野外制作</h2>
            </div>
            <div class="mw-fire-status-pill" data-ref="craftFireStatus"></div>
            <button type="button" class="mw-btn-ghost mw-btn-close" data-ref="btnCloseCrafting">
              <kbd>Tab / Esc</kbd><span>返回荒野</span>
            </button>
          </header>

          <div class="mw-crafting-body">
            <!-- Left Column: Backpack Inventory -->
            <div class="mw-craft-col mw-backpack-col">
              <div class="mw-col-heading">
                <span class="mw-col-ico">${ICONS.backpack}</span>
                <h3>随身行囊</h3>
                <span class="mw-col-sub">点击食物或饮水即可食用恢复</span>
              </div>
              <div class="mw-backpack-vitals" data-ref="backpackVitals"></div>
              <div class="mw-backpack-list" data-ref="backpackList"></div>
            </div>

            <!-- Right Column: Crafting Recipes -->
            <div class="mw-craft-col mw-recipes-col">
              <div class="mw-col-heading">
                <span class="mw-col-ico">${ICONS.axe}</span>
                <h3>野外制作</h3>
                <span class="mw-col-sub" data-ref="craftableSummary">可制作 0 项</span>
              </div>
              <div class="mw-category-tabs" data-ref="craftCategoryTabs">
                <button type="button" class="mw-cat-tab active" data-cat="all">全部</button>
                <button type="button" class="mw-cat-tab" data-cat="tool">工具</button>
                <button type="button" class="mw-cat-tab" data-cat="build">建造</button>
                <button type="button" class="mw-cat-tab" data-cat="survival">生存</button>
                <button type="button" class="mw-cat-tab" data-cat="cooking">烹饪</button>
              </div>
              <div class="mw-recipes-list" data-ref="recipesList"></div>
            </div>
          </div>
        </div>
      </section>

      <!-- 5. FIELD MAP & DISCOVERY JOURNAL MODAL -->
      <section class="mw-modal-overlay ui-interactive" data-ref="mapModal" style="display:none">
        <div class="mw-journal-modal mw-map-modal">
          <header class="mw-modal-header">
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
            <!-- Left: Topographic Map Canvas + Expedition Telemetry -->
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

            <!-- Right: 5 Landmarks Lore Journal + Wilderness Notes -->
            <div class="mw-map-right">
              <div class="mw-journal-section-head">
                <span class="mw-col-ico">${ICONS.book}</span>
                <h3>五大荒野印记</h3>
                <span class="mw-col-sub">踏足地标范围即可解锁山谷手记</span>
              </div>
              <div class="mw-landmarks-list" data-ref="landmarksList"></div>

              <div class="mw-survival-notes">
                <div class="mw-notes-title">${ICONS.flame_lit}<span>荒野生存手记</span></div>
                <ul class="mw-notes-list">
                  <li>山雨与深夜会带走体温，靠近点燃的营火可烘干衣物并迅速回暖。</li>
                  <li>砍伐云杉可收获木材与枯枝，用于搭建篝火、木棚庇护所与指路石垒。</li>
                  <li>湖水虽能解渴但冰凉刺骨，靠近篝火可将水壶煮沸并烹饪猎获的兽肉与湖鱼。</li>
                  <li>西谷冷杉深处的苔痕石环盛产草药与菌菇，霜顶主峰的烽火台静候归途守望者。</li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- 6. PAUSE & SETTINGS MODAL -->
      <section class="mw-modal-overlay ui-interactive" data-ref="pausedModal" style="display:none">
        <div class="mw-journal-modal mw-paused-modal">
          <header class="mw-modal-header">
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
                  ${WEATHER_OPTIONS.map(
                    (w) => `
                    <button type="button" class="mw-seg-btn" data-weather="${w}">
                      <span class="mw-seg-ico">${iconForWeather(w)}</span>
                      <span>${WEATHER_LABELS[w]}</span>
                    </button>`
                  ).join('')}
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
                ${ICONS.camera}<span>进入摄影模式 [P]</span>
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
        <div class="mw-photo-badge">
          <span class="mw-photo-rec"></span>
          <span>摄影模式 · PHOTO MODE</span>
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
          <button type="button" class="mw-btn-primary mw-dead-cta" data-ref="btnRespawn">
            重新踏入荒野
          </button>
        </div>
      </section>
    `;

    this.indexRefs(this.container);
    this.buildCompassTicks();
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
    // Build 3 full 360-degree cycles (-360..720) of crisp expedition compass marks for infinite smooth scroll
    const pixelsPerDeg = 3.1;
    const widthDeg = 1080; // -360 to +720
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

  private listen<K extends keyof HTMLElementEventMap>(
    target: EventTarget | null,
    type: K | string,
    handler: (ev: Event) => void
  ): void {
    if (!target) return;
    target.addEventListener(type, handler);
    this.listeners.push(() => target.removeEventListener(type, handler));
  }

  private bindEvents(): void {
    // Prevent clicks inside interactive panels from bleeding down to the 3D canvas
    this.listen(this.container, 'mousedown', (e) => {
      const target = e.target as HTMLElement | null;
      if (target && target.closest('.ui-interactive')) {
        e.stopPropagation();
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
    bindClick(this.els.btnOpenCrafting, () => this.callbacks.onOpenCrafting());
    bindClick(this.els.btnOpenMap, () => this.callbacks.onToggleMap());
    bindClick(this.els.minimapTrigger, () => this.callbacks.onToggleMap());
    bindClick(this.els.btnOpenPhoto, () => this.callbacks.onUpdatePhotoMode({ active: true }));
    bindClick(this.els.btnPauseHint, () => {
      this.fpsNoticeUntil = performance.now() + 2200;
    });
    bindClick(this.els.btnCancelPlacement, () => this.callbacks.onCancelPlacement());

    this.listen(this.els.toolBelt, 'click', (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('.mw-tool-slot');
      if (!btn || btn.classList.contains('locked')) return;
      btn.blur();
      const slot = btn.dataset.tool as ToolSlot | undefined;
      if (slot) this.callbacks.onEquipTool(slot);
    });

    // Crafting Modal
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

    // Field Map Modal
    bindClick(this.els.btnCloseMap, () => this.callbacks.onToggleMap());

    // Pause & Settings Modal
    bindClick(this.els.btnResumeTop, () => this.callbacks.onResumeGame());
    bindClick(this.els.btnResumeBottom, () => this.callbacks.onResumeGame());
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
    ] as const) {
      bindClick(this.els[`tog_${key}`], () => {
        if (!this.lastSnapshot) return;
        const cur = this.lastSnapshot.settings[key];
        this.callbacks.onApplySettings({ [key]: !cur });
      });
    }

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

  private updateAmbientOverlays(snapshot: GameSnapshot, nowMs: number): void {
    const playing = snapshot.screen === 'playing' || snapshot.screen === 'paused';
    const v = snapshot.vitals;

    // Warm campfire amber glow
    const warmthOn = playing && v.isWarmingByFire;
    this.toggleClass(this.els.vignetteWarmth, 'active', warmthOn);

    // Freezing frosty edge
    const frostSeverity = playing ? clamp((34 - v.warmth) / 34, 0, 1) : 0;
    const frostEl = this.els.vignetteFrost;
    this.toggleClass(frostEl, 'active', frostSeverity > 0.04 || (playing && v.freezing));
    if (frostEl) {
      const opacity = playing ? (v.freezing ? Math.max(0.62, frostSeverity) : frostSeverity * 0.65) : 0;
      frostEl.style.opacity = opacity.toFixed(2);
    }

    // Underwater aquatic veil
    this.toggleClass(this.els.vignetteUnderwater, 'active', playing && v.isUnderwater);

    // Subtle hurt edge flash when hit pulse changes
    const pulse = snapshot.lastActionPulse;
    if (playing && pulse && pulse.type === 'hit' && pulse.t !== this.lastHitPulseTime) {
      this.lastHitPulseTime = pulse.t;
      const hitEl = this.els.vignetteHit;
      hitEl.classList.remove('pulse');
      // Force reflow for clean re-trigger
      void hitEl.offsetWidth;
      hitEl.classList.add('pulse');
    }
  }

  private updateLoading(snapshot: GameSnapshot): void {
    const pct = Math.round(clamp(snapshot.loadingProgress, 0, 1) * 100);
    this.setText(this.els.loadingPct, `${pct}%`);
    this.setText(this.els.loadingStatus, snapshot.loadingStatus || '正在唤醒雾岭山谷...');
    this.els.loadingFill.style.width = `${pct}%`;
  }

  private updateTitle(snapshot: GameSnapshot): void {
    const atmo = snapshot.atmosphere;
    const cond = `${formatDay(atmo.dayCount)} · ${formatTimeOfDay(atmo.timeOfDay)} · ${WEATHER_LABELS[atmo.weather]} · ${formatTemperature(snapshot.vitals.ambientTempC)}`;
    this.setText(this.els.titleTelemConditions, cond);
    this.setText(this.els.titleTelemQuality, QUALITY_LABELS[snapshot.settings.quality].zh);

    // Highlight active mood chip if atmosphere closely matches one of the 5 presets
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

  private updateHud(snapshot: GameSnapshot, nowMs: number): void {
    const { vitals, inventory, atmosphere, player, interaction, settings, metrics } = snapshot;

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

    // Time / day / weather / temp pill
    const weatherKey = atmosphere.weather;
    if (this.els.hudWeatherIcon.dataset.weather !== weatherKey) {
      this.els.hudWeatherIcon.dataset.weather = weatherKey;
      this.els.hudWeatherIcon.innerHTML = iconForWeather(weatherKey);
    }
    this.setText(this.els.hudClock, formatTimeOfDay(atmosphere.timeOfDay));
    this.setText(this.els.hudDay, formatDay(atmosphere.dayCount));
    this.setText(this.els.hudWeather, WEATHER_LABELS[weatherKey]);
    this.setText(this.els.hudTemp, formatTemperature(vitals.ambientTempC));
    this.toggleClass(this.els.hudTemp, 'cold', vitals.ambientTempC <= 2 || vitals.freezing);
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

    // Top-right compact topographic minimap (throttled to ~15fps buttery smooth)
    if (nowMs - this.lastMinimapDrawMs >= 66) {
      this.lastMinimapDrawMs = nowMs;
      const mmCanvas = this.els.hudMinimapCanvas as HTMLCanvasElement;
      this.minimap.render(mmCanvas, snapshot, {
        structures: this.structuresProvider ? this.structuresProvider() : undefined,
      });
    }

    // Center reticle, bow draw ring & contextual interaction prompt
    this.updateReticleAndInteraction(snapshot);

    // Bottom-left survival vitals
    this.updateVitals(snapshot);

    // Bottom-right resources & quick-tool belt
    this.updateQuickBelt(snapshot, nowMs);

    // Bottom-center placement banner & unlocked pointer hint
    this.updatePlacementBanner(snapshot);
    const showPointerHint = !snapshot.pointerLocked && !snapshot.photoMode.active;
    this.setDisplay(this.els.pointerHint, showPointerHint);

    // Notifications: poetic discovery banner + expedition toasts
    this.updateNotifications(snapshot, nowMs);
  }

  private updateCompassWaypoint(snapshot: GameSnapshot): void {
    const wpEl = this.els.compassWaypoint;
    const px = snapshot.player.position.x;
    const pz = snapshot.player.position.z;

    // Prefer nearest lit campfire within 55m, otherwise nearest undiscovered landmark
    let label = '';
    let wx = 0;
    let wz = 0;
    let tone = 'amber';

    const structures = this.structuresProvider
      ? this.structuresProvider()
      : (snapshot as GameSnapshot & { structures?: PlacedStructure[] }).structures ?? [];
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

  private updateReticleAndInteraction(snapshot: GameSnapshot): void {
    const { interaction, inventory } = snapshot;
    const hasTarget = interaction !== null;
    this.toggleClass(this.els.reticle, 'has-target', hasTarget);
    this.toggleClass(this.els.reticleWrap, 'bow-aiming', inventory.equippedTool === 'bow' && inventory.bowDrawAmount > 0.02);

    const showBow = inventory.equippedTool === 'bow' && inventory.bowDrawAmount > 0.01;
    this.setDisplay(this.els.bowDrawRing, showBow);
    this.setDisplay(this.els.bowReadout, showBow);
    if (showBow) {
      const circ = 2 * Math.PI * 26;
      const draw = clamp(inventory.bowDrawAmount, 0, 1);
      const offset = circ * (1 - draw);
      this.els.bowDrawArc.style.strokeDashoffset = offset.toFixed(1);
      this.toggleClass(this.els.bowDrawArc, 'charged', draw >= 0.95);
      const arrows = inventory.items.arrow || 0;
      this.setText(this.els.bowReadout, `蓄力 ${Math.round(draw * 100)}% · 箭 ×${arrows}`);
    }

    const promptEl = this.els.interactionPrompt;
    if (!interaction) {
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

  private updateVitals(snapshot: GameSnapshot): void {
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

    // Warmth row visual states (warm amber glow by fire vs frosty cyan when freezing)
    this.toggleClass(this.els.rowWarmth, 'warming', v.isWarmingByFire);
    this.toggleClass(this.els.rowWarmth, 'freezing', v.freezing || wmPct < 28);
    this.toggleClass(this.els.vitalsPanel, 'by-fire', v.isWarmingByFire);
    this.toggleClass(this.els.vitalsPanel, 'freezing', v.freezing || wmPct < 22);

    // Underwater breath bar
    const showBreath = v.isUnderwater || v.breath < 98.5;
    this.setDisplay(this.els.breathPanel, showBreath);
    if (showBreath) {
      this.setVitalBar('Breath', brPct, Math.round(v.breath), brPct < 28);
    }

    // Active condition status chips
    const chips = getVitalStatusChips(v);
    const sig = chips.map((c) => `${c.id}:${c.label}`).join('|');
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

  private updateQuickBelt(snapshot: GameSnapshot, nowMs: number): void {
    const { inventory } = snapshot;

    // Key resource badges with subtle increment flash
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

    // Quick-tool belt slots
    for (const slot of TOOL_ORDER) {
      const btn = this.els[`tool_${slot}`];
      const sub = this.els[`toolsub_${slot}`];
      const def = TOOL_LABELS[slot];
      const owned = !def.item || (inventory.items[def.item] || 0) > 0;
      const active = inventory.equippedTool === slot;

      if (btn) {
        this.toggleClass(btn, 'active', active);
        this.toggleClass(btn, 'locked', !owned);
      }

      if (sub) {
        let label = '';
        if (slot === 'bow') {
          const arrows = inventory.items.arrow || 0;
          label = owned ? `箭×${arrows}` : '未制作';
        } else if (slot === 'canteen') {
          const boiled = inventory.items.boiled_water || 0;
          label = owned ? (boiled > 0 ? `净水×${boiled}` : '空壶') : '未制作';
        } else if (slot === 'axe' || slot === 'torch') {
          label = owned ? '' : '未制作';
        } else {
          label = active ? '当前' : '';
        }
        this.setText(sub, label);
      }
    }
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
      }
      const ageSec = (nowMs - firstSeen) / 1000;

      if (msg.kind === 'discovery') {
        if (ageSec <= 6.2) {
          activeDiscovery = msg;
        }
      } else if (ageSec <= 4.4) {
        const fadeIn = clamp(ageSec / 0.25, 0, 1);
        const fadeOut = clamp((4.4 - ageSec) / 0.65, 0, 1);
        activeToasts.push({ msg, opacity: Math.min(fadeIn, fadeOut) });
      }
    }

    // Clean up expired notification ids
    for (const id of Array.from(this.notifFirstSeen.keys())) {
      if (!activeIds.has(id)) this.notifFirstSeen.delete(id);
    }

    // Discovery banner
    const discEl = this.els.discoveryBanner;
    if (activeDiscovery) {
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
      discEl.style.opacity = String(clamp((6.2 - ageSec) / 0.9, 0, 1));
    } else {
      this.activeDiscoveryId = null;
      this.setDisplay(discEl, false);
    }

    // Expedition toasts (keep last 3)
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
  // CRAFTING & BACKPACK MODAL
  // =========================================================================

  private updateCrafting(snapshot: GameSnapshot, force: boolean): void {
    const { vitals, inventory, recipes, itemDefs, nearestFireDistance, nearestFireLit } = snapshot;
    const fireReady = nearestFireLit && nearestFireDistance < 6.5;

    // Campfire proximity indicator
    const firePill = this.els.craftFireStatus;
    firePill.className = `mw-fire-status-pill ${fireReady ? 'ready' : nearestFireDistance < 8 ? 'unlit' : 'none'}`;
    if (fireReady) {
      firePill.innerHTML = `${ICONS.fire_nearby}<span>营火就绪 · ${formatDistance(nearestFireDistance)} · 可烹饪与净水</span>`;
    } else if (nearestFireDistance < 8) {
      firePill.innerHTML = `${ICONS.fire_nearby}<span>附近有未点燃营火 · ${formatDistance(nearestFireDistance)}</span>`;
    } else {
      firePill.innerHTML = `${ICONS.fire_nearby}<span>未靠近营火 · 烹饪需点燃篝火</span>`;
    }

    // Compact vitals strip inside backpack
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

    // Compute craftable status for each recipe
    const isRecipeCraftable = (r: RecipeDefinition): { ok: boolean; reason: string } => {
      if (r.requiresNearbyFire && !fireReady) {
        return { ok: false, reason: '需靠近点燃营火' };
      }
      for (const [matId, need] of Object.entries(r.costs) as Array<[ItemId, number | undefined]>) {
        if (!need) continue;
        const have = inventory.items[matId] || 0;
        if (have < need) {
          return { ok: false, reason: '材料不足' };
        }
      }
      return { ok: true, reason: '' };
    };

    const craftableCount = recipes.filter((r) => isRecipeCraftable(r).ok).length;
    this.setText(this.els.craftableSummary, `当前可制作 ${craftableCount} 项`);

    // Dirty-check backpack & recipes together
    const invSig = (Object.keys(DEFAULT_ITEM_NAMES) as ItemId[])
      .map((id) => `${id}:${inventory.items[id] || 0}`)
      .join('|');
    const recipesSig = recipes.map((r) => r.id).join(',');
    const sig = `${invSig}#${inventory.equippedTool}#${fireReady}#${this.craftCategory}#${recipesSig}`;
    if (!force && sig === this.lastCraftSig) return;
    this.lastCraftSig = sig;

    // Update category tab active state
    const tabs = this.els.craftCategoryTabs.querySelectorAll<HTMLButtonElement>('.mw-cat-tab');
    tabs.forEach((t) => this.toggleClass(t, 'active', t.dataset.cat === this.craftCategory));

    // Render Left Column: Backpack Items
    const ownedItems = (Object.keys(DEFAULT_ITEM_NAMES) as ItemId[]).filter(
      (id) => (inventory.items[id] || 0) > 0
    );
    // Sort consumables first, then tools, then resources
    ownedItems.sort((a, b) => {
      const da = itemDefs[a];
      const db = itemDefs[b];
      const rank = (id: ItemId, edible?: boolean, equip?: ToolSlot) =>
        edible ? 0 : equip ? 1 : 2 + (id === 'wood' || id === 'stick' || id === 'stone' || id === 'flint' ? 0 : 1);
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
          const count = inventory.items[id] || 0;
          const def = itemDefs[id];
          const name = def?.name || DEFAULT_ITEM_NAMES[id];
          const desc = def?.description || '';
          const edibleInfo = def ? describeEdibleAction(id, def) : null;
          const equipSlot = def?.equippable;
          const isEquipped = equipSlot && inventory.equippedTool === equipSlot;

          let actionBtn = `<span class="mw-item-passive-tag">材料</span>`;
          if (edibleInfo) {
            actionBtn = `
              <button type="button" class="mw-item-action consume" data-consume-item="${id}">
                ${edibleInfo.verb}
              </button>`;
          } else if (equipSlot) {
            actionBtn = `
              <button type="button" class="mw-item-action equip ${isEquipped ? 'equipped' : ''}" data-equip-slot="${equipSlot}">
                ${isEquipped ? '已装备' : '装备'}
              </button>`;
          } else if (id === 'arrow') {
            actionBtn = `<span class="mw-item-passive-tag">弓矢</span>`;
          }

          return `
            <div class="mw-item-card ${edibleInfo ? 'consumable' : equipSlot ? 'tool' : 'resource'}">
              <div class="mw-item-icon">${iconForItem(id)}</div>
              <div class="mw-item-info">
                <div class="mw-item-top">
                  <span class="mw-item-name">${escapeHtml(name)}</span>
                  <span class="mw-item-count">×${count}</span>
                </div>
                <div class="mw-item-desc">${escapeHtml(edibleInfo ? edibleInfo.effect : desc)}</div>
              </div>
              ${actionBtn}
            </div>
          `;
        })
        .join('');
    }

    // Render Right Column: Crafting Recipes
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
          const catInfo = RECIPE_CATEGORY_LABELS[r.category];
          const costEntries = Object.entries(r.costs) as Array<[ItemId, number]>;
          const costsHtml = costEntries
            .map(([matId, need]) => {
              const have = inventory.items[matId] || 0;
              const enough = have >= need;
              const matName = itemDefs[matId]?.name || DEFAULT_ITEM_NAMES[matId];
              return `
                <span class="mw-cost-pill ${enough ? 'met' : 'missing'}">
                  <span class="mw-cost-ico">${iconForItem(matId)}</span>
                  <span>${escapeHtml(matName)}</span>
                  <b>${have}/${need}</b>
                </span>`;
            })
            .join('');

          const outputTag = r.createsStructure
            ? '放置建筑'
            : r.outputCount && r.outputCount > 1
            ? `产出 ×${r.outputCount}`
            : '制作装备';

          const fireBadge = r.requiresNearbyFire
            ? `<span class="mw-recipe-fire ${fireReady ? 'ready' : 'needed'}">${ICONS.fire_nearby}${fireReady ? '营火就绪' : '需点燃营火'}</span>`
            : '';

          const actionLabel =
            r.category === 'cooking'
              ? '烹饪'
              : r.createsStructure
              ? '开始建造'
              : '制作';

          return `
            <article class="mw-recipe-card ${check.ok ? 'craftable' : 'locked'}">
              <div class="mw-recipe-head">
                <div class="mw-recipe-icon">${iconForRecipe(r.id)}</div>
                <div class="mw-recipe-title-wrap">
                  <div class="mw-recipe-title-line">
                    <h4>${escapeHtml(r.name)}</h4>
                    <span class="mw-recipe-cat">${catInfo.zh} · ${outputTag}</span>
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
  }

  // =========================================================================
  // FIELD MAP & DISCOVERY JOURNAL MODAL
  // =========================================================================

  private updateMapModal(snapshot: GameSnapshot, nowMs: number, screenChanged: boolean): void {
    const landmarks = snapshot.landmarks || [];
    const discovered = landmarks.filter((l) => l.discovered).length;
    this.setText(this.els.mapProgressBadge, `已勘察地标 ${discovered} / ${landmarks.length}`);

    // Render topographic map canvas cleanly (live pulsing glow throttled to ~15fps)
    if (screenChanged || nowMs - this.lastFieldMapDrawMs >= 66) {
      this.lastFieldMapDrawMs = nowMs;
      const mapCanvas = this.els.fieldMapCanvas as HTMLCanvasElement;
      const size = Math.min(Math.max(300, mapCanvas.clientWidth || 420), 560);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetPx = Math.round(size * dpr);
      if (mapCanvas.width !== targetPx || mapCanvas.height !== targetPx) {
        mapCanvas.width = targetPx;
        mapCanvas.height = targetPx;
      }
      this.minimap.render(mapCanvas, snapshot, {
        structures: this.structuresProvider ? this.structuresProvider() : undefined,
      });
    }

    // Telemetry footer below map
    const px = snapshot.player.position.x;
    const pz = snapshot.player.position.z;
    const elev = this.heightSampler ? this.heightSampler(px, pz) : estimateValleyHeight(px, pz);
    const compass = formatCompassBearing(snapshot.player.yaw);
    const atmo = snapshot.atmosphere;

    const telemHtml = `
      <span>坐标 <b>X ${Math.round(px)} · Z ${Math.round(pz)}</b></span>
      <span>海拔 <b>${estimateElevationLabel(elev)}</b></span>
      <span>朝向 <b>${compass.degreesLabel} ${compass.cardinalZh}</b></span>
      <span>天候 <b>${formatDay(atmo.dayCount)} ${formatTimeOfDay(atmo.timeOfDay)} · ${WEATHER_LABELS[atmo.weather]} ${formatTemperature(snapshot.vitals.ambientTempC)}</b></span>
    `;
    if (this.els.mapTelemetry.dataset.html !== telemHtml) {
      this.els.mapTelemetry.dataset.html = telemHtml;
      this.els.mapTelemetry.innerHTML = telemHtml;
    }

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
        <strong>${snapshot.craftedStructuresCount}</strong>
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

    // Landmark Journal Cards
    const lmSig = landmarks.map((l) => `${l.id}:${l.discovered}`).join('|');
    if (screenChanged || lmSig !== this.lastMapJournalSig) {
      this.lastMapJournalSig = lmSig;
      this.els.landmarksList.innerHTML = landmarks.map((lm) => this.renderLandmarkCard(lm, snapshot)).join('');
    }
  }

  private renderLandmarkCard(lm: LandmarkInfo, snapshot: GameSnapshot): string {
    const dist = Math.hypot(
      lm.position.x - snapshot.player.position.x,
      lm.position.z - snapshot.player.position.z
    );
    if (lm.discovered) {
      return `
        <article class="mw-landmark-card discovered">
          <div class="mw-lm-header">
            <div class="mw-lm-crest discovered">${ICONS.sparkles}</div>
            <div class="mw-lm-titles">
              <div class="mw-lm-name">${escapeHtml(lm.name)}</div>
              <div class="mw-lm-en">${escapeHtml(lm.englishName)}</div>
            </div>
            <span class="mw-lm-badge discovered">已勘察 · ${formatDistance(dist)}</span>
          </div>
          <p class="mw-lm-desc">${escapeHtml(lm.description)}</p>
          <blockquote class="mw-lm-lore">“${escapeHtml(lm.storyNote)}”</blockquote>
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

  private updatePaused(snapshot: GameSnapshot, screenChanged: boolean): void {
    const { atmosphere, settings } = snapshot;

    // Weather active button
    const wBtns = this.els.pauseWeatherBtns.querySelectorAll<HTMLButtonElement>('[data-weather]');
    wBtns.forEach((b) => this.toggleClass(b, 'active', b.dataset.weather === atmosphere.weather));

    // Time preset active button
    const tBtns = this.els.pauseTimePresets.querySelectorAll<HTMLButtonElement>('[data-time-preset]');
    tBtns.forEach((b) => {
      const key = b.dataset.timePreset as keyof typeof TIME_PRESET_HOURS | undefined;
      const h = key ? TIME_PRESET_HOURS[key] : -99;
      this.toggleClass(b, 'active', Math.abs(atmosphere.timeOfDay - h) < 1.1);
    });

    // Quality active button
    const qBtns = this.els.pauseQualityBtns.querySelectorAll<HTMLButtonElement>('[data-quality]');
    qBtns.forEach((b) => this.toggleClass(b, 'active', b.dataset.quality === settings.quality));

    // Toggles active state
    for (const key of [
      'shadowsEnabled',
      'godRaysEnabled',
      'ssaoEnabled',
      'waterReflections',
      'cameraBob',
      'showFps',
    ] as const) {
      this.toggleClass(this.els[`tog_${key}`], 'on', settings[key]);
    }

    // Sync sliders cleanly WITHOUT fighting user drag!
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
  // LIGHTWEIGHT DOM DIFFING UTILITIES
  // =========================================================================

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
  // North is -Z (0 deg), East is +X (90 deg), South is +Z (180 deg), West is -X (270 deg)
  const rad = Math.atan2(dx, -dz);
  return ((rad * 180) / Math.PI + 360) % 360;
}
