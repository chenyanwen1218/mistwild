import * as THREE from 'three';
import {
  AtmosphereState,
  DEFAULT_LANDMARKS,
  DEFAULT_SETTINGS,
  GameSettings,
  GameSnapshot,
  ItemId,
  LandmarkInfo,
  PerformanceMetrics,
  PhotoModeState,
  PlacedStructure,
  PlayerTransform,
  RecipeId,
  TIME_PRESET_HOURS,
  ToolSlot,
  Vec3,
  WeatherType,
  WORLD_CONFIG,
} from '../types/game';
import { TextureLibrary } from '../assets/TextureLibrary';
import { TerrainSystem } from '../world/TerrainSystem';
import { WaterSystem } from '../world/WaterSystem';
import { SkyWeatherSystem } from '../world/SkyWeatherSystem';
import { LandmarkProps } from '../world/LandmarkProps';
import { PostProcessPipeline } from '../rendering/PostProcessPipeline';
import { ForestSystem } from '../rendering/ForestSystem';
import { VegetationSystem } from '../rendering/VegetationSystem';
import { FirstPersonTools } from '../rendering/FirstPersonTools';
import { VfxAndWildlifeSystem } from '../vfx/VfxAndWildlifeSystem';
import { PhysicsController } from '../physics/PhysicsController';
import { SurvivalSystem } from '../survival/SurvivalSystem';
import { AudioEngine } from '../audio/AudioEngine';
import { UIManager } from '../ui/UIManager';
import { InputManager } from './InputManager';

export class GameEngine {
  private root: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private input: InputManager;
  private ui: UIManager;
  private audio: AudioEngine;

  private textureLib: TextureLibrary;
  private terrain: TerrainSystem;
  private water: WaterSystem;
  private skyWeather: SkyWeatherSystem;
  private landmarkProps: LandmarkProps;
  private postProcess: PostProcessPipeline;
  private forest: ForestSystem;
  private vegetation: VegetationSystem;
  private fpTools: FirstPersonTools;
  private vfxWildlife: VfxAndWildlifeSystem;
  private physics: PhysicsController;
  private survival: SurvivalSystem;

  private screen: GameSnapshot['screen'] = 'loading';
  private loadingProgress = 0;
  private loadingStatus = '正在唤醒雾岭山谷...';
  private pointerLocked = false;
  private elapsed = 0;
  private lastTime = 0;
  private animFrameId = 0;
  private initialized = false;

  private settings: GameSettings = { ...DEFAULT_SETTINGS };
  private photoMode: PhotoModeState = {
    active: false,
    fov: 62,
    timeOverride: null,
    letterbox: false,
    hideHud: false,
    exposureBias: 0,
  };

  private timeOfDay = 7.45; // Crisp golden-morning alpine light overlooking Mirrorwater Tarn!
  private dayCount = 1;
  private weather: WeatherType = 'clear';
  private weatherIntensity = 0.15;
  private targetWeatherIntensity = 0.15;
  private wetness = 0.0;
  private windSpeed = 0.25;
  private atmosphere: AtmosphereState;

  private landmarks: LandmarkInfo[] = DEFAULT_LANDMARKS.map((l) => ({ ...l }));
  private interaction: GameSnapshot['interaction'] = null;
  private shelterPreviewValid = false;
  private lastActionPulse: GameSnapshot['lastActionPulse'] = null;

  // Structure placement ghost + dynamic arrows/props/contact shadow visuals
  private placementGhost: THREE.Group;
  private ghostRingMat: THREE.MeshBasicMaterial;
  private ghostBoxMat: THREE.MeshBasicMaterial;
  private arrowMeshes = new Map<string, THREE.Mesh>();
  private dynamicPropMeshes: Array<{ kind: 'log' | 'branch' | 'stone'; scale: number; mesh: THREE.Mesh }> = [];
  private playerContactShadow: THREE.Mesh;
  private shelterStructureMeshes = new Map<string, THREE.Group>();
  private rustCacheOpened = false;
  private summitFireCelebrated = false;

  // Title vista subtle slow cinematic camera sway
  private titleCamAngle = 0;
  private fpsSamples: number[] = [];
  private metrics: PerformanceMetrics = {
    fps: 60,
    frameTimeMs: 16.6,
    drawCalls: 0,
    triangles: 0,
    geometries: 0,
    textures: 0,
    pixelRatio: Math.min(window.devicePixelRatio || 1, 1.5),
    quality: DEFAULT_SETTINGS.quality,
  };

  constructor(root: HTMLElement) {
    this.root = root;

    const width = Math.max(window.innerWidth, 1280);
    const height = Math.max(window.innerHeight, 720);
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);

    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping; // Handled in HDR PostProcessPipeline
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.info.autoReset = false;

    this.renderer.domElement.style.position = 'absolute';
    this.renderer.domElement.style.inset = '0';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.display = 'block';
    this.root.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(this.settings.fov, width / height, 0.1, 900);
    this.scene.add(this.camera);

    this.input = new InputManager();
    this.input.attach(this.renderer.domElement);

    this.audio = new AudioEngine();

    this.atmosphere = this.computeAtmosphere(0);

    // Instantiate subsystems
    this.textureLib = new TextureLibrary();
    this.terrain = new TerrainSystem();
    this.skyWeather = new SkyWeatherSystem();
    this.water = new WaterSystem();
    this.landmarkProps = new LandmarkProps();
    this.forest = new ForestSystem();
    this.vegetation = new VegetationSystem();
    this.fpTools = new FirstPersonTools();
    this.vfxWildlife = new VfxAndWildlifeSystem();
    this.physics = new PhysicsController();
    this.survival = new SurvivalSystem();
    this.postProcess = new PostProcessPipeline(this.renderer, width, height);
    this.postProcess.setQuality(this.settings.quality);

    // Placement holographic ghost
    this.placementGhost = new THREE.Group();
    this.ghostRingMat = new THREE.MeshBasicMaterial({
      color: 0x8fe3a8,
      transparent: true,
      opacity: 0.55,
      wireframe: false,
      depthWrite: false,
    });
    this.ghostBoxMat = new THREE.MeshBasicMaterial({
      color: 0x8fe3a8,
      transparent: true,
      opacity: 0.35,
      wireframe: true,
    });
    const ghostBase = new THREE.Mesh(new THREE.RingGeometry(0.45, 0.72, 24), this.ghostRingMat);
    ghostBase.rotation.x = -Math.PI / 2;
    ghostBase.position.y = 0.08;
    const ghostCabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.1, 1.6), this.ghostBoxMat);
    ghostCabin.position.y = 0.55;
    this.placementGhost.add(ghostBase, ghostCabin);
    this.placementGhost.visible = false;
    this.scene.add(this.placementGhost);

    // Player grounded contact shadow disc
    const shadowCanvas = document.createElement('canvas');
    shadowCanvas.width = 128;
    shadowCanvas.height = 128;
    const sctx = shadowCanvas.getContext('2d')!;
    const grad = sctx.createRadialGradient(64, 64, 4, 64, 64, 60);
    grad.addColorStop(0, 'rgba(0,0,0,0.58)');
    grad.addColorStop(0.55, 'rgba(0,0,0,0.24)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    sctx.fillStyle = grad;
    sctx.fillRect(0, 0, 128, 128);
    const shadowTex = new THREE.CanvasTexture(shadowCanvas);
    this.playerContactShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1.1, 1.1),
      new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false })
    );
    this.playerContactShadow.rotation.x = -Math.PI / 2;
    this.scene.add(this.playerContactShadow);

    this.ui = new UIManager(this.root, {
      onStartGame: () => this.startGame(),
      onResumeGame: () => this.resumeGame(),
      onOpenCrafting: () => this.setScreen('crafting'),
      onCloseCrafting: () => this.resumeGame(true),
      onToggleMap: () => {
        if (this.screen === 'map') this.resumeGame(true);
        else this.setScreen('map');
      },
      onCraftRecipe: (id) => this.handleCraftRecipe(id),
      onEquipTool: (slot) => {
        this.survival.equipTool(slot);
        this.audio.playAction('ui_click', 0.5);
      },
      onConsumeItem: (id) => this.handleConsumeItem(id),
      onCancelPlacement: () => {
        this.survival.inventory.activePlacement = null;
        this.placementGhost.visible = false;
      },
      onSetWeather: (w) => this.setWeather(w),
      onSetTimeOfDay: (h) => this.setTimeOfDay(h),
      onApplySettings: (patch) => this.applySettings(patch),
      onUpdatePhotoMode: (patch) => this.updatePhotoMode(patch),
      onCapturePhoto: () => this.capturePhotoDownload(),
      onClosePhotoMode: () => this.togglePhotoMode(false),
      onResetGame: () => this.resetExpedition(),
    });

    window.addEventListener('resize', this.handleResize);
    window.addEventListener('pointerlockchange', () => {
      this.pointerLocked = this.input.isPointerLocked();
    });
  }

  async init(): Promise<void> {
    this.updateLoading(0.08, '加载摄影测量 PBR 材质与高山环境光...');
    const assets = await this.textureLib.load(this.renderer, (p, status) => {
      this.updateLoading(0.08 + p * 0.45, status);
    });

    this.updateLoading(0.58, '雕刻冰川湖泊、山溪与花岗岩雪脊...');
    this.terrain.init(assets);
    this.scene.add(this.terrain.group);

    this.updateLoading(0.66, '构建物理大气散射与动态天穹...');
    this.skyWeather.applyAtmosphere(this.scene, this.atmosphere);
    this.scene.add(this.skyWeather.group);

    this.updateLoading(0.72, '生成镜水冰湖反射与山溪水流...');
    this.water.init(assets, this.terrain, this.renderer);
    this.water.setQuality(this.settings.quality, this.settings.waterReflections);
    this.scene.add(this.water.group);

    this.updateLoading(0.78, '安置荒野地标与历史遗迹...');
    this.landmarkProps.init(this.terrain, assets);
    this.scene.add(this.landmarkProps.group);

    this.updateLoading(0.84, '培育高山针叶林与林下生态...');
    this.forest.init(this.terrain, assets);
    this.scene.add(this.forest.group);

    this.vegetation.init(this.terrain, assets);
    this.scene.add(this.vegetation.group);
    if (typeof (this.ui as unknown as { setHeightSampler?: (fn: (x: number, z: number) => number) => void }).setHeightSampler === 'function') {
      (this.ui as unknown as { setHeightSampler: (fn: (x: number, z: number) => number) => void }).setHeightSampler((x, z) =>
        this.terrain.getHeight(x, z)
      );
    }
    if (typeof (this.ui as unknown as { setStructuresProvider?: (fn: () => PlacedStructure[]) => void }).setStructuresProvider === 'function') {
      (this.ui as unknown as { setStructuresProvider: (fn: () => PlacedStructure[]) => void }).setStructuresProvider(
        () => this.survival.structures
      );
    }

    this.updateLoading(0.9, '唤醒鹿群、飞鸟、游鱼与火焰粒子...');
    this.vfxWildlife.init(this.terrain, assets);
    this.scene.add(this.vfxWildlife.group);

    this.fpTools.group.visible = false;
    this.camera.add(this.fpTools.group);

    this.updateLoading(0.95, '校准角色生物力学与生存物理...');
    const spawnX = WORLD_CONFIG.SPAWN_POS.x;
    const spawnZ = WORLD_CONFIG.SPAWN_POS.z;
    this.physics.init(this.terrain, this.forest.trees, this.survival.structures, this.landmarkProps.colliders);
    this.physics.setSpawn(spawnX, spawnZ, WORLD_CONFIG.SPAWN_YAW);
    this.survival.init(this.terrain, this.landmarks);

    // Align landmark Y with actual sculpted terrain heights
    for (const lm of this.landmarks) {
      lm.position.y = this.terrain.getHeight(lm.position.x, lm.position.z);
    }
    this.syncDynamicPropMeshes();

    this.updateLoading(1.0, '雾岭荒野已就绪');
    this.initialized = true;
    this.screen = 'title';
    this.input.setEnabled(false);
    this.exposeDebugApi();

    this.lastTime = 0;
    this.loop(performance.now());
  }

  private updateLoading(p: number, status: string): void {
    this.loadingProgress = p;
    this.loadingStatus = status;
    this.ui.update(this.buildSnapshot());
  }

  startGame(): void {
    if (!this.initialized) return;
    void this.audio.init().then(() => this.audio.resume());
    this.screen = 'playing';
    this.fpTools.group.visible = !this.photoMode.active;
    this.input.setEnabled(true);
    this.input.requestPointerLock();
    this.audio.playAction('ui_open', 0.45);

    // Friendly first-step expedition hint
    if (this.survival.notifications.length === 0) {
      this.survival.notify('欢迎来到雾岭荒野', 'info', '沿山坡下行探索镜水冰湖，拾取枯枝与石块制作石斧与营火');
    }
  }

  resumeGame(restoreLock = true): void {
    this.screen = 'playing';
    this.input.setEnabled(true);
    if (restoreLock) {
      this.input.requestPointerLock();
    }
    this.audio.playAction('ui_close', 0.35);
  }

  private setScreen(next: GameSnapshot['screen']): void {
    this.screen = next;
    if (next !== 'playing') {
      this.input.setEnabled(false);
      this.input.exitPointerLock();
    } else {
      this.input.setEnabled(true);
    }
    this.audio.playAction('ui_open', 0.35);
  }

  setWeather(w: WeatherType): void {
    this.weather = w;
    if (w === 'clear') this.targetWeatherIntensity = 0.1;
    else if (w === 'misty') this.targetWeatherIntensity = 0.45;
    else if (w === 'overcast') this.targetWeatherIntensity = 0.5;
    else if (w === 'rain') this.targetWeatherIntensity = 0.78;
    else if (w === 'storm') this.targetWeatherIntensity = 1.0;
    this.audio.playAction('ui_click', 0.45);
  }

  setTimeOfDay(hours: number): void {
    this.timeOfDay = ((hours % 24) + 24) % 24;
    this.audio.playAction('ui_click', 0.35);
  }

  applySettings(patch: Partial<GameSettings>): void {
    this.settings = { ...this.settings, ...patch };
    this.renderer.shadowMap.enabled = this.settings.shadowsEnabled;
    this.water.setQuality(this.settings.quality, this.settings.waterReflections);
    this.postProcess.setQuality(this.settings.quality);
    const dpr =
      this.settings.quality === 'ultra'
        ? Math.min(window.devicePixelRatio || 1, 2.0)
        : this.settings.quality === 'high'
        ? Math.min(window.devicePixelRatio || 1, 1.5)
        : Math.min(window.devicePixelRatio || 1, 1.15);
    this.renderer.setPixelRatio(dpr);
    this.metrics.pixelRatio = dpr;
    this.metrics.quality = this.settings.quality;
    this.handleResize();
    this.audio.setVolumes(
      this.settings.masterVolume,
      this.settings.ambientVolume,
      this.settings.sfxVolume
    );
  }

  updatePhotoMode(patch: Partial<PhotoModeState>): void {
    this.photoMode = { ...this.photoMode, ...patch };
    if (typeof patch.fov === 'number') {
      this.camera.fov = Math.max(30, Math.min(95, patch.fov));
      this.camera.updateProjectionMatrix();
    }
  }

  togglePhotoMode(force?: boolean): void {
    const next = typeof force === 'boolean' ? force : !this.photoMode.active;
    this.photoMode.active = next;
    if (next) {
      if (this.screen !== 'playing') this.screen = 'playing';
      this.input.exitPointerLock();
      this.input.setEnabled(true);
      this.photoMode.fov = this.camera.fov;
      this.fpTools.group.visible = false;
      this.placementGhost.visible = false;
    } else {
      this.camera.fov = this.settings.fov;
      this.camera.updateProjectionMatrix();
      this.fpTools.group.visible = this.screen === 'playing';
      if (this.screen === 'playing') {
        this.input.requestPointerLock();
      }
    }
  }

  capturePhotoDownload(): void {
    try {
      const dataUrl = this.renderer.domElement.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `mistwild-photo-day${this.dayCount}-${Math.floor(this.timeOfDay)}h.png`;
      a.click();
      this.audio.playAction('discovery', 0.5);
    } catch {
      /* ignore */
    }
  }

  private handleCraftRecipe(recipeId: RecipeId): void {
    const nearest = this.getNearestCampfireInfo();
    const res = this.survival.tryCraft(
      recipeId,
      this.physics.state.position,
      nearest.distance,
      nearest.lit
    );
    if (res.success) {
      this.audio.playAction('craft', 0.65);
      this.lastActionPulse = { type: 'craft', t: this.elapsed };
      if (res.structureToPlace) {
        this.survival.inventory.activePlacement = res.structureToPlace;
        this.resumeGame(true);
      }
    } else {
      this.audio.playAction('ui_close', 0.25);
    }
  }

  private handleConsumeItem(itemId: ItemId): void {
    const ok = this.survival.consumeItem(itemId);
    if (ok) {
      this.audio.playAction(itemId === 'berry' || itemId === 'mushroom' || itemId.includes('meat') || itemId.includes('fish') ? 'eat' : 'drink', 0.65);
      this.lastActionPulse = { type: 'eat', t: this.elapsed };
    }
  }

  private getNearestCampfireInfo(): { distance: number; lit: boolean } {
    const p = this.physics.state.position;
    let bestDist = 999;
    let bestLit = false;
    for (const s of this.survival.structures) {
      if (s.type !== 'campfire') continue;
      const dx = s.x - p.x;
      const dy = s.y - p.y;
      const dz = s.z - p.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < bestDist) {
        bestDist = d;
        bestLit = s.lit;
      }
    }
    // Also consider Frostspire Summit Beacon if lit
    if (this.summitFireCelebrated) {
      const bp = this.landmarkProps.summitBeaconPos;
      const dx = bp.x - p.x;
      const dy = bp.y - p.y;
      const dz = bp.z - p.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < bestDist) {
        bestDist = d;
        bestLit = true;
      }
    }
    return { distance: bestDist, lit: bestLit };
  }

  private resetExpedition(): void {
    this.landmarks = DEFAULT_LANDMARKS.map((l) => ({
      ...l,
      position: { ...l.position, y: this.terrain.getHeight(l.position.x, l.position.z) },
    }));
    this.forest.reset();
    this.vegetation.reset();
    this.vfxWildlife.reset();
    this.physics.setSpawn(WORLD_CONFIG.SPAWN_POS.x, WORLD_CONFIG.SPAWN_POS.z, WORLD_CONFIG.SPAWN_YAW);
    this.survival.reset(this.terrain, this.landmarks);
    this.rustCacheOpened = false;
    this.summitFireCelebrated = false;
    this.landmarkProps.setRustCacheOpened(false);
    this.landmarkProps.setSummitBeaconLit(false);
    this.timeOfDay = 7.45;
    this.dayCount = 1;
    this.weather = 'clear';
    this.wetness = 0;
    for (const g of this.shelterStructureMeshes.values()) {
      this.scene.remove(g);
    }
    this.shelterStructureMeshes.clear();
    this.syncDynamicPropMeshes();
    this.resumeGame(true);
  }

  private handleResize = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.postProcess.setSize(w, h, this.renderer.getPixelRatio());
  };

  private computeAtmosphere(dt: number): AtmosphereState {
    // Smoothly interpolate weather intensity
    this.weatherIntensity += (this.targetWeatherIntensity - this.weatherIntensity) * Math.min(1, dt * 0.6);

    const effectiveHour =
      this.photoMode.active && this.photoMode.timeOverride !== null
        ? this.photoMode.timeOverride
        : this.timeOfDay;
    const h = ((effectiveHour % 24) + 24) % 24;

    // Solar elevation & azimuth across 24h day (sun rises ~5:45, peaks 12:30, sets ~19:00)
    const solarPhase = ((h - 6.0) / 13.2) * Math.PI;
    const rawElev = Math.sin(solarPhase);
    const sunElevation = rawElev > -0.18 ? Math.asin(Math.max(-0.18, Math.min(0.98, rawElev * 0.85 + 0.05))) : -0.25;
    const sunAzimuth = ((h - 6.0) / 24.0) * Math.PI * 2.0 - Math.PI * 0.15;
    const sunDirX = Math.cos(sunElevation) * Math.sin(sunAzimuth);
    const sunDirY = Math.sin(sunElevation);
    const sunDirZ = -Math.cos(sunElevation) * Math.cos(sunAzimuth);
    const len = Math.hypot(sunDirX, sunDirY, sunDirZ) || 1;
    const sunDirection = { x: sunDirX / len, y: sunDirY / len, z: sunDirZ / len };

    const isNight = h < 5.4 || h >= 19.7;
    const isDawn = h >= 5.4 && h < 7.8;
    const isGolden = h >= 16.2 && h < 19.4;

    let sunColor: [number, number, number];
    let ambientColor: [number, number, number];
    let fogColor: [number, number, number];
    let baseSunIntensity: number;

    if (isNight) {
      sunColor = [0.48, 0.62, 0.92];
      ambientColor = [0.08, 0.13, 0.22];
      fogColor = [0.04, 0.07, 0.13];
      baseSunIntensity = 0.28;
    } else if (isDawn) {
      const t = Math.min(1, (h - 5.4) / 2.4);
      sunColor = [1.0, 0.64 + t * 0.2, 0.42 + t * 0.34];
      ambientColor = [0.24 + t * 0.14, 0.28 + t * 0.16, 0.38 + t * 0.18];
      fogColor = [0.46 + t * 0.14, 0.44 + t * 0.18, 0.50 + t * 0.18];
      baseSunIntensity = 1.45 + t * 1.4;
    } else if (isGolden) {
      const t = Math.min(1, (h - 16.2) / 3.2);
      sunColor = [1.0, 0.86 - t * 0.26, 0.62 - t * 0.28];
      ambientColor = [0.28 - t * 0.1, 0.25 - t * 0.1, 0.32 - t * 0.1];
      fogColor = [0.52 - t * 0.25, 0.36 - t * 0.18, 0.28 - t * 0.1];
      baseSunIntensity = 2.4 - t * 1.4;
    } else {
      // Crisp Alpine Day
      const noonFactor = Math.sin(Math.max(0.1, sunElevation));
      sunColor = [1.0, 0.96, 0.89];
      ambientColor = [0.34 + noonFactor * 0.1, 0.44 + noonFactor * 0.1, 0.56 + noonFactor * 0.12];
      fogColor = [0.62, 0.74, 0.84];
      baseSunIntensity = 2.85 + noonFactor * 0.5;
    }

    // Weather modulation
    let rainIntensity = 0;
    let cloudCover = 0.24;
    let fogDensity = 0.0042;
    let targetWind = 0.28;

    if (this.weather === 'clear') {
      rainIntensity = 0;
      cloudCover = 0.22;
      fogDensity = isDawn ? 0.009 : 0.0036;
      targetWind = 0.26 + 0.12 * Math.sin(this.elapsed * 0.23);
    } else if (this.weather === 'misty') {
      rainIntensity = 0;
      cloudCover = 0.55;
      fogDensity = isNight ? 0.014 : 0.0175;
      targetWind = 0.18;
      fogColor = isNight ? [0.09, 0.13, 0.19] : [0.64, 0.71, 0.74];
      baseSunIntensity *= 0.72;
    } else if (this.weather === 'overcast') {
      rainIntensity = 0;
      cloudCover = 0.78;
      fogDensity = 0.009;
      targetWind = 0.42;
      baseSunIntensity *= 0.52;
      fogColor = isNight ? [0.06, 0.09, 0.13] : [0.5, 0.55, 0.6];
    } else if (this.weather === 'rain') {
      rainIntensity = 0.78;
      cloudCover = 0.9;
      fogDensity = 0.0125;
      targetWind = 0.6;
      baseSunIntensity *= 0.36;
      fogColor = isNight ? [0.05, 0.07, 0.11] : [0.38, 0.44, 0.49];
    } else if (this.weather === 'storm') {
      rainIntensity = 1.0;
      cloudCover = 1.0;
      fogDensity = 0.016;
      targetWind = 0.92;
      baseSunIntensity *= 0.22;
      fogColor = isNight ? [0.04, 0.06, 0.09] : [0.28, 0.33, 0.38];
    }

    this.windSpeed += (targetWind - this.windSpeed) * Math.min(1, dt * 0.8);

    // Wetness builds up when raining, dries gradually in sun/wind
    if (rainIntensity > 0.1) {
      this.wetness = Math.min(1, this.wetness + dt * 0.08 * rainIntensity);
    } else {
      const dryRate = (isNight ? 0.008 : 0.018) * (1 + Math.max(0, sunDirY) * 1.4 + this.windSpeed * 0.4);
      this.wetness = Math.max(0, this.wetness - dt * dryRate);
    }

    // Check underwater state
    const p = this.physics?.state?.position;
    const isUnderwater = p ? this.terrain.getWaterDepth(p.x, p.z) > 0.72 && p.y < WORLD_CONFIG.LAKE_LEVEL - 0.35 : false;

    return {
      timeOfDay: h,
      dayCount: this.dayCount,
      weather: this.weather,
      weatherIntensity: this.weatherIntensity,
      wetness: this.wetness,
      windSpeed: this.windSpeed,
      windDirX: 0.82,
      windDirZ: 0.57,
      sunElevation,
      sunAzimuth,
      sunDirection,
      sunColor,
      sunIntensity: baseSunIntensity,
      ambientColor,
      fogColor,
      fogDensity,
      rainIntensity,
      cloudCover,
      isNight,
      isUnderwater,
    };
  }

  private updateTitleCamera(dt: number): void {
    this.titleCamAngle += dt * 0.055;
    const baseX = WORLD_CONFIG.SPAWN_POS.x;
    const baseZ = WORLD_CONFIG.SPAWN_POS.z;
    const cx = baseX + Math.sin(this.titleCamAngle) * 4.5;
    const cz = baseZ + Math.cos(this.titleCamAngle * 0.7) * 3.2;
    const cy = this.terrain.getHeight(cx, cz) + 2.15 + Math.sin(this.elapsed * 0.45) * 0.15;
    this.camera.position.set(cx, cy, cz);
    // Look out across Mirrorwater Tarn toward the towering northern ridge
    const targetY = this.terrain.getHeight(14, -18) + 5.0;
    this.camera.lookAt(14 + Math.sin(this.titleCamAngle * 0.5) * 6, targetY, -22);
  }

  private updateStructurePreview(): void {
    const placing = this.survival.inventory.activePlacement;
    if (!placing || this.screen !== 'playing' || this.photoMode.active) {
      this.placementGhost.visible = false;
      return;
    }
    const lookDir = this.getLookDirection();
    const preview = this.survival.getStructurePreviewPos(
      this.physics.state.position,
      lookDir,
      this.terrain
    );
    this.shelterPreviewValid = preview.valid;
    this.placementGhost.visible = true;
    this.placementGhost.position.set(preview.pos.x, preview.pos.y, preview.pos.z);
    this.placementGhost.rotation.y = preview.rotationY;
    const col = preview.valid ? 0x8fe3a8 : 0xe05a4f;
    this.ghostRingMat.color.setHex(col);
    this.ghostBoxMat.color.setHex(col);
    const pulse = 0.9 + Math.sin(this.elapsed * 6) * 0.08;
    this.placementGhost.scale.setScalar(pulse);
  }

  private syncShelterVisuals(): void {
    for (const s of this.survival.structures) {
      if (s.type === 'campfire') continue;
      if (!this.shelterStructureMeshes.has(s.id)) {
        const g = this.buildStructureMesh(s);
        this.scene.add(g);
        this.shelterStructureMeshes.set(s.id, g);
      }
    }
    for (const [id, mesh] of this.shelterStructureMeshes.entries()) {
      if (!this.survival.structures.some((s) => s.id === id)) {
        this.scene.remove(mesh);
        this.shelterStructureMeshes.delete(id);
      }
    }
  }

  private buildStructureMesh(s: PlacedStructure): THREE.Group {
    const g = new THREE.Group();
    g.position.set(s.x, s.y, s.z);
    g.rotation.y = s.rotationY;

    const woodMat = new THREE.MeshStandardMaterial({ color: 0x6b4f37, roughness: 0.88 });
    const darkWoodMat = new THREE.MeshStandardMaterial({ color: 0x473425, roughness: 0.92 });
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x767b7c, roughness: 0.9 });
    const mossMat = new THREE.MeshStandardMaterial({ color: 0x465938, roughness: 0.95 });

    if (s.type === 'shelter') {
      // Handcrafted timber A-frame lean-to shelter
      const ridgeLen = 2.6;
      const leftPost = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 2.0, 7), woodMat);
      leftPost.position.set(-1.05, 1.0, -0.9);
      leftPost.rotation.z = 0.25;
      const rightPost = leftPost.clone();
      rightPost.position.set(1.05, 1.0, -0.9);
      rightPost.rotation.z = -0.25;

      const frontPostL = leftPost.clone();
      frontPostL.position.set(-1.05, 1.0, 0.9);
      const frontPostR = rightPost.clone();
      frontPostR.position.set(1.05, 1.0, 0.9);

      const ridge = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.09, ridgeLen, 7), darkWoodMat);
      ridge.rotation.x = Math.PI / 2;
      ridge.position.set(0, 1.95, 0);

      // Sloped log-bough roof slats
      const roofGroup = new THREE.Group();
      for (let i = -4; i <= 4; i++) {
        const slatL = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 2.25, 6), i % 2 === 0 ? woodMat : darkWoodMat);
        slatL.position.set(-0.62, 1.1, i * 0.28);
        slatL.rotation.z = 1.02;
        roofGroup.add(slatL);

        const slatR = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 2.25, 6), i % 2 === 0 ? darkWoodMat : woodMat);
        slatR.position.set(0.62, 1.1, i * 0.28);
        slatR.rotation.z = -1.02;
        roofGroup.add(slatR);
      }
      // Pine bough thatch cover
      const roofCover = new THREE.Mesh(
        new THREE.ConeGeometry(1.72, 2.05, 4, 1, true),
        new THREE.MeshStandardMaterial({ color: 0x3c4f33, roughness: 0.94, side: THREE.DoubleSide })
      );
      roofCover.rotation.y = Math.PI / 4;
      roofCover.scale.set(1.0, 1.0, 0.95);
      roofCover.position.y = 1.02;

      // Bedroll / pine-needle floor mat
      const mat = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.12, 1.8), mossMat);
      mat.position.set(0, 0.06, 0.05);

      g.add(leftPost, rightPost, frontPostL, frontPostR, ridge, roofGroup, roofCover, mat);
    } else if (s.type === 'cairn') {
      // Stacked trail cairn stones with moss accent
      const sizes = [
        { r: 0.44, h: 0.26, y: 0.13, rot: 0.2 },
        { r: 0.35, h: 0.22, y: 0.34, rot: 1.1 },
        { r: 0.27, h: 0.19, y: 0.53, rot: 2.3 },
        { r: 0.2, h: 0.16, y: 0.69, rot: 0.7 },
        { r: 0.13, h: 0.15, y: 0.82, rot: 1.8 },
      ];
      sizes.forEach((st, idx) => {
        const rock = new THREE.Mesh(
          new THREE.DodecahedronGeometry(st.r, 1),
          idx % 2 === 0 ? stoneMat : mossMat
        );
        rock.scale.set(1.18, st.h / (st.r * 1.4), 0.95);
        rock.position.y = st.y;
        rock.rotation.y = st.rot;
        rock.castShadow = true;
        rock.receiveShadow = true;
        g.add(rock);
      });
    }
    g.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
    return g;
  }

  private syncDynamicPropMeshes(): void {
    // Clear existing
    for (const item of this.dynamicPropMeshes) {
      this.scene.remove(item.mesh);
    }
    this.dynamicPropMeshes = [];

    const logMat = new THREE.MeshStandardMaterial({ color: 0x5c4230, roughness: 0.9 });
    const branchMat = new THREE.MeshStandardMaterial({ color: 0x7a5a3e, roughness: 0.92 });
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x7d8284, roughness: 0.88 });

    this.dynamicPropMeshes = this.physics.dynamicProps.map((prop) => {
      let geo: THREE.BufferGeometry;
      let mat: THREE.Material;
      if (prop.kind === 'log') {
        geo = new THREE.CylinderGeometry(0.16, 0.21, 1.85 * prop.scale, 8);
        geo.rotateZ(Math.PI / 2);
        mat = logMat;
      } else if (prop.kind === 'branch') {
        geo = new THREE.CylinderGeometry(0.03, 0.05, 0.9, 5);
        geo.rotateZ(Math.PI / 2);
        mat = branchMat;
      } else {
        geo = new THREE.DodecahedronGeometry(0.24 * prop.scale, 0);
        mat = stoneMat;
      }
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(prop.pos.x, prop.pos.y, prop.pos.z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
      return { kind: prop.kind, scale: prop.scale, mesh };
    });
  }

  private updateProjectilesAndProps(): void {
    // Sync flying arrows
    const arrowGeo = new THREE.CylinderGeometry(0.012, 0.012, 0.78, 5);
    const arrowMat = new THREE.MeshStandardMaterial({ color: 0xc2a378, roughness: 0.7 });
    for (const a of this.physics.arrows) {
      let m = this.arrowMeshes.get(a.id);
      if (!a.active) {
        if (m) {
          this.scene.remove(m);
          this.arrowMeshes.delete(a.id);
        }
        continue;
      }
      if (!m) {
        m = new THREE.Mesh(arrowGeo, arrowMat);
        this.scene.add(m);
        this.arrowMeshes.set(a.id, m);
      }
      m.position.set(a.pos.x, a.pos.y, a.pos.z);
      m.visible = true;
      const dir = new THREE.Vector3(a.vel.x, a.vel.y, a.vel.z);
      if (dir.lengthSq() > 0.001) {
        dir.normalize();
        m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      }
    }

    // Sync dynamic rigid-body logs/branches/stones
    if (this.dynamicPropMeshes.length !== this.physics.dynamicProps.length) {
      this.syncDynamicPropMeshes();
    }
    for (let i = 0; i < this.dynamicPropMeshes.length; i++) {
      const prop = this.physics.dynamicProps[i];
      const item = this.dynamicPropMeshes[i];
      if (!prop || !item) continue;
      item.mesh.position.set(prop.pos.x, prop.pos.y, prop.pos.z);
      item.mesh.rotation.x = prop.rotX;
      item.mesh.rotation.z = prop.rotZ;
    }

    // Update grounded player contact shadow
    const p = this.physics.state.position;
    const groundY = this.terrain.getHeight(p.x, p.z);
    const rawWaterY = this.terrain.getWaterLevelAt(p.x, p.z) as number | null;
    const waterY = rawWaterY !== null && rawWaterY > -50 ? rawWaterY : null;
    const shadowY = waterY !== null && waterY > groundY ? waterY + 0.03 : groundY + 0.04;
    this.playerContactShadow.position.set(p.x, shadowY, p.z);
    const heightAbove = Math.max(0, p.y - groundY);
    const scale = 1.0 + heightAbove * 0.35;
    this.playerContactShadow.scale.set(scale, scale, 1);
    (this.playerContactShadow.material as THREE.MeshBasicMaterial).opacity = Math.max(
      0,
      0.62 - heightAbove * 0.25
    );
  }

  private getLookDirection(): Vec3 {
    const yaw = this.physics.state.yaw;
    const pitch = this.physics.state.pitch;
    const cosP = Math.cos(pitch);
    return {
      x: -Math.sin(yaw) * cosP,
      y: Math.sin(pitch),
      z: -Math.cos(yaw) * cosP,
    };
  }

  private handleGlobalHotkeys(): void {
    if (this.screen === 'playing' || this.photoMode.active) {
      if (this.input.consumeJustPressed('KeyP')) {
        this.togglePhotoMode();
        return;
      }
      if (this.photoMode.active) {
        if (this.input.consumeJustPressed('KeyH')) {
          this.photoMode.hideHud = !this.photoMode.hideHud;
        }
        if (this.input.consumeJustPressed('KeyL')) {
          this.photoMode.letterbox = !this.photoMode.letterbox;
        }
        if (this.input.consumeJustPressed('Escape')) {
          this.togglePhotoMode(false);
        }
        return;
      }

      if (this.input.consumeJustPressed('Tab') || this.input.consumeJustPressed('KeyB')) {
        this.setScreen('crafting');
        return;
      }
      if (this.input.consumeJustPressed('KeyM') || this.input.consumeJustPressed('KeyJ')) {
        this.setScreen('map');
        return;
      }
      if (this.input.consumeJustPressed('Escape')) {
        if (this.survival.inventory.activePlacement) {
          this.survival.inventory.activePlacement = null;
          this.placementGhost.visible = false;
        } else {
          this.setScreen('paused');
        }
        return;
      }
      if (this.input.consumeJustPressed('Digit1')) this.survival.equipTool('hands');
      if (this.input.consumeJustPressed('Digit2')) {
        if ((this.survival.inventory.items.axe || 0) > 0) this.survival.equipTool('axe');
      }
      if (this.input.consumeJustPressed('Digit3')) {
        if ((this.survival.inventory.items.bow || 0) > 0) this.survival.equipTool('bow');
      }
      if (this.input.consumeJustPressed('Digit4')) {
        if ((this.survival.inventory.items.torch || 0) > 0) this.survival.equipTool('torch');
      }
      if (this.input.consumeJustPressed('Digit5')) {
        if ((this.survival.inventory.items.canteen || 0) > 0) this.survival.equipTool('canteen');
      }
    } else if (this.screen === 'crafting' || this.screen === 'map' || this.screen === 'paused') {
      if (
        this.input.consumeJustPressed('Escape') ||
        (this.screen === 'crafting' && this.input.consumeJustPressed('Tab')) ||
        (this.screen === 'map' && this.input.consumeJustPressed('KeyM'))
      ) {
        this.resumeGame(true);
      }
    }
  }

  private loop = (now: number): void => {
    this.animFrameId = requestAnimationFrame(this.loop);
    const rawDt = this.lastTime === 0 ? 0.016 : Math.max(0.001, (now - this.lastTime) / 1000);
    this.lastTime = now;
    const dt = Math.min(0.05, rawDt);
    this.elapsed += dt;

    // Rolling FPS measurement
    const frameMs = Math.min(250, rawDt * 1000);
    this.fpsSamples.push(frameMs);
    if (this.fpsSamples.length > 45) this.fpsSamples.shift();
    const avgMs = this.fpsSamples.reduce((a, b) => a + b, 0) / this.fpsSamples.length;
    this.metrics.frameTimeMs = Math.round(avgMs * 10) / 10;
    this.metrics.fps = Math.max(1, Math.round(1000 / Math.max(1, avgMs)));

    this.handleGlobalHotkeys();

    // Advance time-of-day gently during title & playing
    if (this.screen === 'playing' && !this.photoMode.active) {
      this.timeOfDay += (dt * 24) / 900 * this.settings.timeSpeed; // 15 real minutes = 1 full day
      if (this.timeOfDay >= 24) {
        this.timeOfDay -= 24;
        this.dayCount += 1;
      }
    }

    this.atmosphere = this.computeAtmosphere(dt);

    if (this.screen === 'title' || this.screen === 'loading') {
      this.updateTitleCamera(dt);
    } else if (this.screen === 'playing') {
      // Look input (works for both first-person and Photo Mode!)
      const { dx, dy } = this.input.getLookDelta();
      if (dx !== 0 || dy !== 0) {
        this.physics.updateLook(dx, dy, this.settings.mouseSensitivity);
      }

      const moveInput = this.input.getMovementInput();
      const physEvents = this.physics.update(
        dt,
        moveInput,
        this.survival.vitals,
        this.settings,
        this.photoMode.active
      );
      if (!this.photoMode.active) {
        this.physics.applyCameraTo(this.camera, this.settings);
      } else {
        // In free-fly Photo Mode, apply smooth free camera position & orientation directly
        const p = this.physics.state.position;
        this.camera.position.set(p.x, p.y, p.z);
        this.camera.rotation.order = 'YXZ';
        this.camera.rotation.y = this.physics.state.yaw;
        this.camera.rotation.x = this.physics.state.pitch;
      }

      if (this.photoMode.active) {
        if (Math.abs(this.camera.fov - this.photoMode.fov) > 0.05) {
          this.camera.fov += (this.photoMode.fov - this.camera.fov) * Math.min(1, dt * 8);
          this.camera.updateProjectionMatrix();
        }
      }

      // Footstep & movement audio
      if (physEvents.stepped && !this.photoMode.active) {
        const p = this.physics.state.position;
        const surface = this.physics.state.wading || this.physics.state.swimming
          ? 'water'
          : this.terrain.getSurfaceType(p.x, p.z);
        const intensity = this.physics.state.sprinting ? 0.95 : this.physics.state.crouching ? 0.35 : 0.65;
        this.audio.playFootstep(surface, intensity);
      }
      if (physEvents.landed && !this.photoMode.active) {
        this.audio.playAction('jump_land', 0.55);
        if (this.physics.state.swimming || this.physics.state.wading) {
          this.audio.playAction('splash', 0.65);
          this.vfxWildlife.spawnRipple(this.physics.state.position);
          this.water.addRipple(this.physics.state.position.x, this.physics.state.position.z, 1.5);
        }
      }
      if (physEvents.swimSplash && !this.photoMode.active) {
        this.audio.playAction('splash', 0.7);
        this.vfxWildlife.spawnRipple(this.physics.state.position);
        this.water.addRipple(this.physics.state.position.x, this.physics.state.position.z, 1.4);
      }

      if (!this.photoMode.active) {
        const lookDir = this.getLookDirection();
        const nearestFire = this.getNearestCampfireInfo();

        // Bow draw visual & sound
        const bowEquipped = this.survival.inventory.equippedTool === 'bow';
        const placing = this.survival.inventory.activePlacement !== null;
        const actionInput = this.input.getActionInput(bowEquipped, placing);

        const prevDraw = this.survival.inventory.bowDrawAmount;
        if (bowEquipped) {
          if (actionInput.bowDrawHeld) {
            this.survival.inventory.bowDrawAmount = Math.min(1, this.survival.inventory.bowDrawAmount + dt * 1.45);
            if (prevDraw < 0.05 && this.survival.inventory.bowDrawAmount >= 0.05) {
              this.audio.playAction('bow_draw', 0.55);
            }
          } else if (actionInput.bowRelease && this.survival.inventory.bowDrawAmount > 0.12) {
            const eyePos: Vec3 = {
              x: this.physics.state.position.x,
              y: this.camera.position.y - 0.08,
              z: this.physics.state.position.z,
            };
            this.physics.shootArrow(eyePos, lookDir, this.survival.inventory.bowDrawAmount);
            this.audio.playAction('bow_shoot', 0.7);
            this.fpTools.triggerSwing();
            this.lastActionPulse = { type: 'shoot', t: this.elapsed };
            this.survival.inventory.bowDrawAmount = 0;
          } else {
            this.survival.inventory.bowDrawAmount = Math.max(0, this.survival.inventory.bowDrawAmount - dt * 4);
          }
        }

        // Water ripples when wading/swimming
        if ((this.physics.state.wading || this.physics.state.swimming) && this.physics.state.speed > 0.4 && Math.random() < dt * 4) {
          this.vfxWildlife.spawnRipple({
            x: this.physics.state.position.x,
            y: WORLD_CONFIG.LAKE_LEVEL + 0.03,
            z: this.physics.state.position.z,
          });
          this.water.addRipple(this.physics.state.position.x, this.physics.state.position.z, 0.8);
        }

        // Update interaction target
        this.interaction = this.survival.updateInteractionTarget(
          this.physics.state.position,
          lookDir,
          this.forest.trees,
          this.vegetation.resources,
          this.vfxWildlife.wildlife,
          this.landmarkProps.rustCachePos,
          this.terrain
        );

        // Update survival simulation & world actions
        const results = this.survival.update(
          dt,
          this.elapsed,
          this.atmosphere,
          this.physics.state,
          actionInput,
          this.forest.trees,
          this.vegetation.resources,
          this.vfxWildlife.wildlife,
          this.landmarkProps.rustCachePos,
          lookDir
        );

        // Check arrow hits against wildlife & terrain
        const arrowHits = this.survival.applyArrowHits(this.physics.arrows, this.vfxWildlife.wildlife);
        results.push(...arrowHits);

        for (const res of results) {
          if (res.sound) this.audio.playAction(res.sound, 0.7);
          if (res.spatialSound && res.fellPos) {
            this.audio.playSpatialSound(res.spatialSound, res.fellPos.x, res.fellPos.y, res.fellPos.z, 0.9);
          }
          if (res.chopTreeId) {
            const dir = res.chopDir || lookDir;
            const chopRes = this.forest.chopTree(res.chopTreeId, dir.x, dir.z);
            this.fpTools.triggerSwing();
            const hitPos: Vec3 = {
              x: this.physics.state.position.x + dir.x * 1.4,
              y: this.physics.state.position.y + 1.1,
              z: this.physics.state.position.z + dir.z * 1.4,
            };
            this.vfxWildlife.spawnWoodChips(hitPos, dir, 14);
            if (chopRes.felled && chopRes.fallPos) {
              this.lastActionPulse = { type: 'chop', t: this.elapsed };
              this.audio.playSpatialSound('tree_fall', chopRes.fallPos.x, chopRes.fallPos.y, chopRes.fallPos.z, 1.0);
              this.vfxWildlife.spawnTreeFallBurst(chopRes.fallPos);
              const stumpTree = this.forest.trees.find((t) => t.id === res.chopTreeId);
              if (stumpTree) {
                this.physics.removeTreeCollider(stumpTree.x, stumpTree.z);
              }
              this.physics.addDynamicBody(
                { x: chopRes.fallPos.x, y: chopRes.fallPos.y + 0.8, z: chopRes.fallPos.z },
                { x: dir.x * 1.5, y: 1.2, z: dir.z * 1.5 },
                'log',
                1.1
              );
              this.vegetation.spawnBranchAt(
                chopRes.fallPos.x + dir.x * 1.8,
                this.terrain.getHeight(chopRes.fallPos.x + dir.x * 1.8, chopRes.fallPos.z + dir.z * 1.8),
                chopRes.fallPos.z + dir.z * 1.8
              );
            } else {
              this.lastActionPulse = { type: 'chop', t: this.elapsed };
            }
          }
          if (res.collectResourceId) {
            this.vegetation.collectResource(res.collectResourceId);
            this.fpTools.triggerUse();
            this.lastActionPulse = { type: 'gather', t: this.elapsed };
          }
          if (res.harvestWildlifeId) {
            this.vfxWildlife.harvestWildlife(res.harvestWildlifeId);
            this.lastActionPulse = { type: 'gather', t: this.elapsed };
          }
          if (res.placedStructure) {
            this.physics.syncStructureColliders(this.survival.structures);
            this.vfxWildlife.syncStructures(this.survival.structures);
            this.syncShelterVisuals();
            this.fpTools.triggerPlace();
            this.lastActionPulse = { type: 'ignite', t: this.elapsed };

            // Track Frostspire Summit signal-fire state (notification emitted by SurvivalSystem)
            const summit = this.landmarkProps.summitBeaconPos;
            const placed = res.placedStructure;
            if (
              placed.type === 'campfire' &&
              !this.summitFireCelebrated &&
              Math.hypot(placed.x - summit.x, placed.z - summit.z) < 12
            ) {
              this.summitFireCelebrated = true;
              this.landmarkProps.setSummitBeaconLit(true);
            }
          }
          if (res.discoveryPos) {
            this.vfxWildlife.spawnDiscoveryGlow(res.discoveryPos);
            this.lastActionPulse = { type: 'craft', t: this.elapsed };
          }
          if (res.rustCacheOpened) {
            this.rustCacheOpened = true;
            this.landmarkProps.setRustCacheOpened(true);
            this.lastActionPulse = { type: 'gather', t: this.elapsed };
          }
        }

        if (this.survival.vitals.health <= 0 && this.screen === 'playing') {
          this.screen = 'dead';
          this.input.setEnabled(false);
          this.input.exitPointerLock();
        }
      }
      this.updateStructurePreview();
    }

    // Sync shelter flag on player when inside a built lean-to shelter
    const pp = this.physics.state.position;
    this.physics.state.inShelter = this.survival.vitals.isSheltered;

    // Update world & visuals
    const playerPos = this.physics.state.position;
    this.skyWeather.update(dt, this.elapsed, this.atmosphere, playerPos, this.settings.quality);
    this.landmarkProps.update(dt, this.elapsed, this.atmosphere);
    this.terrain.update(dt, this.elapsed, this.atmosphere, playerPos);
    this.forest.update(dt, this.elapsed, this.atmosphere);
    this.vegetation.update(dt, this.elapsed, this.atmosphere);
    this.water.update(
      dt,
      this.elapsed,
      this.atmosphere,
      this.camera,
      playerPos,
      this.physics.state.speed,
      this.physics.state.swimming || this.physics.state.wading
    );
    this.vfxWildlife.update(
      dt,
      this.elapsed,
      this.atmosphere,
      playerPos,
      this.survival.structures,
      this.settings.quality
    );

    this.fpTools.setEquipped(this.survival.inventory.equippedTool);
    this.fpTools.setBowDraw(this.survival.inventory.bowDrawAmount);
    this.fpTools.update(
      dt,
      this.elapsed,
      this.physics.state,
      this.atmosphere,
      this.survival.inventory.equippedTool === 'torch'
    );

    this.updateProjectilesAndProps();

    // Update 3D spatial audio
    const lakeDist = this.terrain.getLakeDistance(pp.x, pp.z);
    const creekDist = Math.hypot(pp.x - WORLD_CONFIG.CREEK_START.x, pp.z - WORLD_CONFIG.CREEK_START.z);
    this.audio.update(dt, {
      playerPos: pp,
      forward: this.getLookDirection(),
      atmosphere: this.atmosphere,
      isMoving: this.physics.state.speed > 0.25,
      isSprinting: this.physics.state.sprinting,
      isSwimming: this.physics.state.swimming || this.physics.state.wading,
      isSheltered: this.survival.vitals.isSheltered,
      lakeDistance: lakeDist,
      creekDistance: Math.min(creekDist, Math.hypot(pp.x - WORLD_CONFIG.CREEK_END.x, pp.z - WORLD_CONFIG.CREEK_END.z)),
      campfires: this.survival.structures
        .filter((s) => s.type === 'campfire')
        .map((s) => ({ x: s.x, y: s.y, z: s.z, lit: s.lit, fuel: s.fuel })),
      warmth: this.survival.vitals.warmth,
      stamina: this.survival.vitals.stamina,
      health: this.survival.vitals.health,
      underwater: this.atmosphere.isUnderwater,
    });

    // Collect lit campfire screen positions for localized heat shimmer & reflections
    const firePositions: Array<{ pos: Vec3; intensity: number }> = [];
    for (const s of this.survival.structures) {
      if (s.type === 'campfire' && s.lit && s.fuel > 0) {
        firePositions.push({ pos: { x: s.x, y: s.y + 0.55, z: s.z }, intensity: 0.85 + s.fuel * 0.35 });
      }
    }
    if (this.summitFireCelebrated) {
      const bp = this.landmarkProps.summitBeaconPos;
      firePositions.push({ pos: { x: bp.x, y: bp.y + 0.8, z: bp.z }, intensity: 1.2 });
    }

    // Render scene via custom HDR multi-pass PostProcessPipeline
    this.renderer.info.reset();
    this.postProcess.render(
      this.scene,
      this.camera,
      this.atmosphere,
      this.settings,
      firePositions,
      this.survival.vitals.warmth,
      this.photoMode.active ? this.photoMode.exposureBias : 0
    );

    // Update renderer telemetry metrics
    this.metrics.drawCalls = this.renderer.info.render.calls;
    this.metrics.triangles = this.renderer.info.render.triangles;
    this.metrics.geometries = this.renderer.info.memory.geometries;
    this.metrics.textures = this.renderer.info.memory.textures;

    this.input.clearFrameEdges();
    this.ui.update(this.buildSnapshot());
  };

  private buildSnapshot(): GameSnapshot {
    const nearestFire = this.getNearestCampfireInfo();
    const lookDir = this.getLookDirection();
    let shelterPreviewValid = true;
    if (this.survival.inventory.activePlacement) {
      shelterPreviewValid = this.survival.getStructurePreviewPos(
        this.physics.state.position,
        lookDir,
        this.terrain
      ).valid;
    }

    return {
      screen: this.screen,
      loadingProgress: this.loadingProgress,
      loadingStatus: this.loadingStatus,
      pointerLocked: this.pointerLocked,
      vitals: this.survival.vitals,
      inventory: this.survival.inventory,
      player: this.physics.state,
      atmosphere: this.atmosphere,
      interaction: this.screen === 'playing' && !this.photoMode.active ? this.interaction : null,
      landmarks: this.landmarks,
      notifications: this.survival.notifications,
      discoveredCount: this.landmarks.filter((l) => l.discovered).length,
      craftedStructuresCount: this.survival.craftedStructuresCount,
      daysSurvived: this.survival.daysSurvived,
      recipes: this.survival.recipes ?? [],
      itemDefs: this.survival.itemDefs ?? ({} as GameSnapshot['itemDefs']),
      settings: this.settings,
      photoMode: this.photoMode,
      metrics: this.metrics,
      shelterPreviewValid,
      nearestFireDistance: nearestFire.distance,
      nearestFireLit: nearestFire.lit,
      lastActionPulse: this.lastActionPulse,
    };
  }

  private exposeDebugApi(): void {
    (window as unknown as Record<string, unknown>).__MISTWILD__ = {
      startGame: () => this.startGame(),
      resumeGame: () => this.resumeGame(false),
      setWeather: (w: WeatherType) => this.setWeather(w),
      setTimeOfDay: (h: number) => this.setTimeOfDay(h),
      setScreen: (s: GameSnapshot['screen']) => {
        this.screen = s;
        this.input.setEnabled(s === 'playing');
      },
      setSettings: (patch: Partial<GameSettings>) => this.applySettings(patch),
      setPhotoMode: (patch: Partial<PhotoModeState>) => {
        if (patch.active !== undefined && patch.active !== this.photoMode.active) {
          this.togglePhotoMode(patch.active);
        }
        this.updatePhotoMode(patch);
      },
      teleport: (x: number, z: number, yaw?: number, pitch?: number) => {
        this.physics.setSpawn(x, z, yaw ?? this.physics.state.yaw);
        if (typeof pitch === 'number') this.physics.state.pitch = pitch;
      },
      giveStarterCampfire: () => {
        const p = this.physics.state.position;
        const yaw = this.physics.state.yaw;
        const fx = p.x - Math.sin(yaw) * 3.0;
        const fz = p.z - Math.cos(yaw) * 3.0;
        const fy = this.terrain.getHeight(fx, fz);
        const placed = this.survival.placeActiveStructure({ x: fx, y: fy, z: fz }, yaw);
        if (!placed) {
          this.survival.inventory.items.wood = (this.survival.inventory.items.wood || 0) + 4;
          this.survival.inventory.items.stone = (this.survival.inventory.items.stone || 0) + 4;
          this.survival.inventory.items.stick = (this.survival.inventory.items.stick || 0) + 4;
          this.survival.inventory.activePlacement = 'campfire';
          this.survival.placeActiveStructure({ x: fx, y: fy, z: fz }, yaw);
        }
        const arr = this.survival.structures;
        if (arr.length > 0) {
          arr[arr.length - 1].lit = true;
          arr[arr.length - 1].fuel = 1.0;
        }
        this.vfxWildlife.syncStructures(this.survival.structures);
      },
      getSnapshot: () => this.buildSnapshot(),
      getMetrics: () => ({ ...this.metrics }),
      capturePNG: () => this.renderer.domElement.toDataURL('image/png'),
      getWorldObjects: () => ({
        trees: this.forest.trees.length,
        choppableTrees: this.forest.trees.filter((t) => t.isChoppable).length,
        resources: this.vegetation.resources.length,
        wildlife: this.vfxWildlife.wildlife.length,
        structures: this.survival.structures.length,
        usingPhotoscanned: this.textureLib ? true : false,
      }),
    };
  }

  dispose(): void {
    cancelAnimationFrame(this.animFrameId);
    window.removeEventListener('resize', this.handleResize);
    this.input.dispose();
    this.ui.dispose();
    this.postProcess.dispose();
    this.audio.dispose();
    this.renderer.dispose();
  }
}
