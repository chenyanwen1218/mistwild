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
  TreeInstance,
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
  private hasInteracted = false;
  private hudHidden = false;
  private damageFlash = 0;
  private photoColorGrade = 0;
  private placementYawOffset = 0;
  private adaptiveScale = 1.0;
  private lowFpsTimer = 0;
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

  private timeOfDay = 6.85; // Rose-gold dawn breaking through alpine mist overlooking Mirrorwater Tarn!
  private dayCount = 1;
  private weather: WeatherType = 'clear';
  private weatherIntensity = 0.12;
  private targetWeatherIntensity = 0.12;
  private manualWeatherTimer = 0;
  private wetness = 0.0;
  private windSpeed = 0.25;
  private atmosphere: AtmosphereState;
  private hasSaveData = false;
  private lastAutoSaveTime = 0;
  private summitSkyBreakTimer = 0;

  private landmarks: LandmarkInfo[] = DEFAULT_LANDMARKS.map((l) => ({
    ...l,
    position: { ...l.position },
  }));
  private interaction: GameSnapshot['interaction'] = null;
  private shelterPreviewValid = false;
  private lastActionPulse: GameSnapshot['lastActionPulse'] = null;

  // Structure placement ghost + shared pooled arrow resources + contact shadow
  private placementGhost: THREE.Group;
  private ghostRingMat: THREE.MeshBasicMaterial;
  private ghostBoxMat: THREE.MeshBasicMaterial;
  private arrowMeshes = new Map<string, THREE.Mesh>();
  private sharedArrowGeo: THREE.CylinderGeometry;
  private sharedArrowMat: THREE.MeshStandardMaterial;
  private dynamicPropMeshes: Array<{ kind: 'log' | 'branch' | 'stone'; scale: number; mesh: THREE.Mesh }> = [];
  private playerContactShadow: THREE.Mesh;
  private shelterStructureMeshes = new Map<string, THREE.Group>();
  private rustCacheOpened = false;
  private debugDirectOnly = false;
  private debugFpForce: boolean | null = null;
  private debugWaterForce: boolean | null = null;
  private debugLockBow = false;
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
    pixelRatio: Math.min(window.devicePixelRatio || 1, 1.15),
    quality: DEFAULT_SETTINGS.quality,
  };

  constructor(root: HTMLElement) {
    this.root = root;

    const width = Math.max(window.innerWidth, 1280);
    const height = Math.max(window.innerHeight, 720);
    const dpr = Math.min(window.devicePixelRatio || 1, 1.15);

    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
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
    this.camera.layers.enable(1);
    this.scene.add(this.camera);

    this.sharedArrowGeo = new THREE.CylinderGeometry(0.012, 0.012, 0.78, 5);
    this.sharedArrowMat = new THREE.MeshStandardMaterial({ color: 0xc2a378, roughness: 0.7 });
    this.hasSaveData = this.checkHasSaveData();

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
      onContinueSave: () => this.continueFromSave(),
      onResumeGame: () => this.resumeGame(),
      onPauseGame: () => this.setScreen('paused'),
      onReturnToTitle: () => this.returnToTitle(),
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
        (this.survival as unknown as { cancelPlacement?: () => void }).cancelPlacement?.();
        this.survival.inventory.activePlacement = null;
        this.placementYawOffset = 0;
        this.placementGhost.visible = false;
        this.audio.playAction('ui_close', 0.35);
      },
      onSetWeather: (w) => this.setWeather(w),
      onSetTimeOfDay: (h) => this.setTimeOfDay(h),
      onApplySettings: (patch) => this.applySettings(patch),
      onUpdatePhotoMode: (patch) => this.updatePhotoMode(patch),
      onSetColorGrade: (grade) => {
        this.photoColorGrade = grade;
        (this.postProcess as unknown as { setColorGrade?: (g: number) => void }).setColorGrade?.(grade);
      },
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
    this.lastLoadedAssets = assets;

    this.updateLoading(0.58, '雕刻冰川湖泊、山溪与花岗岩雪脊...');
    this.terrain.init(assets);
    this.scene.add(this.terrain.group);

    this.updateLoading(0.66, '构建物理大气散射、动态天穹与 HDRI 环境光照...');
    (this.skyWeather as unknown as { initEnvironment?: (r: THREE.WebGLRenderer, s: THREE.Scene, a: typeof assets) => void }).initEnvironment?.(this.renderer, this.scene, assets);
    this.skyWeather.applyAtmosphere(this.scene, this.atmosphere);
    (this.skyWeather as unknown as { registerFogTarget?: (t: unknown) => void }).registerFogTarget?.(this.terrain.sharedFogUniforms);
    this.scene.add(this.skyWeather.group);

    this.updateLoading(0.72, '生成镜水冰湖折射、实时反射与山溪水流...');
    this.water.init(assets, this.terrain, this.renderer);
    this.water.setQuality(this.settings.quality, this.settings.waterReflections);
    (this.water as unknown as { setSkyWeather?: (s: SkyWeatherSystem) => void }).setSkyWeather?.(this.skyWeather);
    this.scene.add(this.water.group);

    this.updateLoading(0.78, '安置荒野地标与历史遗迹...');
    this.landmarkProps.init(this.terrain, assets);
    this.scene.add(this.landmarkProps.group);
    (this.vfxWildlife as unknown as { setSummitBeaconPos?: (p: Vec3) => void }).setSummitBeaconPos?.(this.landmarkProps.summitBeaconPos);

    this.updateLoading(0.84, '培育高山针叶林与林下生态...');
    this.forest.init(this.terrain, assets);
    this.scene.add(this.forest.group);

    this.vegetation.init(this.terrain, assets);
    this.scene.add(this.vegetation.group);
    // Register submerged drowned pines from LandmarkProps into WaterSystem submergedGroup for crystal-clear lakebed refraction!
    const lmSub = (this.landmarkProps as unknown as { getSubmergedObjects?: () => THREE.Object3D[] }).getSubmergedObjects?.() || [];
    const addSub = (this.water as unknown as { addSubmergedProp?: (o: THREE.Object3D) => void }).addSubmergedProp;
    if (addSub && lmSub.length > 0) {
      for (const obj of lmSub) addSub.call(this.water, obj);
    }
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
    const vfxExt = this.vfxWildlife as unknown as {
      setWildlifeSoundCallback?: (cb: (snd: 'deer_step' | 'bird_startle', x: number, y: number, z: number) => void) => void;
      onWildlifeSound?: (snd: 'deer_step' | 'bird_startle', x: number, y: number, z: number) => void;
    };
    const wildlifeSoundHandler = (snd: 'deer_step' | 'bird_startle', x: number, y: number, z: number) => {
      this.audio.playSpatialSound(snd, x, y, z, 0.7);
    };
    vfxExt.setWildlifeSoundCallback?.(wildlifeSoundHandler);
    vfxExt.onWildlifeSound = wildlifeSoundHandler;

    (this.fpTools as unknown as { init?: (a: typeof assets) => void }).init?.(assets);
    this.fpTools.group.visible = false;
    const createFpScene = (this.fpTools as unknown as { createFirstPersonScene?: () => THREE.Scene }).createFirstPersonScene;
    if (createFpScene) {
      const dedicatedFpScene = createFpScene.call(this.fpTools);
      (this.postProcess as unknown as { setFirstPersonScene?: (s: THREE.Scene, c?: THREE.PerspectiveCamera) => void }).setFirstPersonScene?.(dedicatedFpScene);
    } else {
      this.camera.add(this.fpTools.group);
    }

    this.updateLoading(0.95, '校准角色生物力学与生存物理...');
    const spawnX = WORLD_CONFIG.SPAWN_POS.x;
    const spawnZ = WORLD_CONFIG.SPAWN_POS.z;
    this.physics.init(this.terrain, this.forest.trees, this.survival.structures, this.landmarkProps.colliders);
    this.physics.setSpawn(spawnX, spawnZ, WORLD_CONFIG.SPAWN_YAW);
    const physExt = this.physics as unknown as {
      onFallDamage?: (dmg: number) => void;
      onArrowHitSound?: (kind: 'wood' | 'ground' | 'water', pos: Vec3) => void;
      onArrowHit?: (kind: 'wood' | 'flesh' | 'water', pos: Vec3) => void;
      onArrowRetrieved?: () => void;
      retrievableArrows?: unknown[];
    };
    physExt.onFallDamage = (dmg: number) => {
      if (!this.photoMode.active && dmg > 0) {
        this.damageFlash = Math.min(1, this.damageFlash + 0.85);
        (this.ui as unknown as { triggerDamageFlash?: (i?: number) => void }).triggerDamageFlash?.(0.85);
        this.audio.playAction('hurt', 0.8);
        this.lastActionPulse = { type: 'hit', t: this.elapsed };
      }
    };
    // Single arrow-hit callback (prevents double-playing arrow hit audio!)
    physExt.onArrowHit = (kind: 'wood' | 'flesh' | 'water', pos: Vec3) => {
      (this.audio as unknown as { playArrowHit?: (k: 'wood' | 'flesh' | 'water', p: Vec3) => void }).playArrowHit?.(kind, pos);
    };
    physExt.onArrowRetrieved = () => {
      this.survival.inventory.items.arrow = (this.survival.inventory.items.arrow || 0) + 1;
      this.audio.playAction('stone_pickup', 0.6);
    };

    const survExt = this.survival as unknown as {
      retrievableArrowsProvider?: () => unknown[];
      canteenCharges?: number;
      clothing?: Record<string, boolean>;
    };
    survExt.retrievableArrowsProvider = () => physExt.retrievableArrows || [];

    this.survival.init(this.terrain, this.landmarks);
    // SINGLE SOURCE OF TRUTH: share landmarks reference so HUD/Map/Journal update live!
    this.landmarks = this.survival.landmarks;

    // Align landmark Y with actual sculpted terrain heights & sync initial temperature for Title Screen
    for (const lm of this.landmarks) {
      lm.position.y = this.terrain.getHeight(lm.position.x, lm.position.z);
    }
    this.atmosphere = this.computeAtmosphere(0);
    const zeroAction = {
      interactPressed: false,
      primaryPressed: false,
      primaryHeld: false,
      bowDrawHeld: false,
      bowRelease: false,
      placePressed: false,
      cancelPressed: false,
    };
    this.survival.update(
      0,
      0,
      this.atmosphere,
      this.physics.state,
      zeroAction,
      this.forest.trees,
      this.vegetation.resources,
      this.vfxWildlife.wildlife,
      this.landmarkProps.rustCachePos,
      this.getLookDirection()
    );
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

  private static readonly SAVE_KEY = 'mistwild_expedition_save_v3';

  private checkHasSaveData(): boolean {
    try {
      return Boolean(window.localStorage.getItem(GameEngine.SAVE_KEY));
    } catch {
      return false;
    }
  }

  private saveExpedition(): void {
    try {
      const p = this.physics.state.position;
      const s = this.survival as unknown as { serializeSave?: () => unknown };
      const payload = {
        v: 3,
        timeOfDay: this.timeOfDay,
        dayCount: this.dayCount,
        weather: this.weather,
        rustCacheOpened: this.rustCacheOpened,
        summitFireCelebrated: this.summitFireCelebrated,
        player: { x: p.x, z: p.z, yaw: this.physics.state.yaw },
        landmarks: this.landmarks.map((l) => ({ id: l.id, discovered: l.discovered })),
        survival: s.serializeSave ? s.serializeSave() : null,
      };
      window.localStorage.setItem(GameEngine.SAVE_KEY, JSON.stringify(payload));
      this.hasSaveData = true;
    } catch {
      /* ignore storage quota errors */
    }
  }

  private continueFromSave(): void {
    if (!this.initialized) return;
    this.startGame();
    try {
      const raw = window.localStorage.getItem(GameEngine.SAVE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw) as {
        timeOfDay?: number;
        dayCount?: number;
        weather?: WeatherType;
        rustCacheOpened?: boolean;
        summitFireCelebrated?: boolean;
        player?: { x: number; z: number; yaw: number };
        landmarks?: Array<{ id: string; discovered: boolean }>;
        survival?: unknown;
      };
      if (typeof data.timeOfDay === 'number') this.timeOfDay = data.timeOfDay;
      if (typeof data.dayCount === 'number') this.dayCount = data.dayCount;
      if (data.weather) this.setWeather(data.weather);
      if (data.player && Number.isFinite(data.player.x) && Number.isFinite(data.player.z)) {
        this.physics.setSpawn(data.player.x, data.player.z, data.player.yaw ?? WORLD_CONFIG.SPAWN_YAW);
      }
      if (Array.isArray(data.landmarks)) {
        for (const slm of data.landmarks) {
          const lm = this.landmarks.find((l) => l.id === slm.id);
          if (lm) lm.discovered = Boolean(slm.discovered);
        }
      }
      this.rustCacheOpened = Boolean(data.rustCacheOpened);
      this.landmarkProps.setRustCacheOpened(this.rustCacheOpened);
      this.summitFireCelebrated = Boolean(data.summitFireCelebrated);
      this.landmarkProps.setSummitBeaconLit(this.summitFireCelebrated);
      (this.vfxWildlife as unknown as { setSummitBeaconLit?: (l: boolean) => void }).setSummitBeaconLit?.(this.summitFireCelebrated);
      if (data.survival) {
        (this.survival as unknown as { applySave?: (d: unknown) => void }).applySave?.(data.survival);
      }
      this.physics.syncStructureColliders(this.survival.structures);
      this.vfxWildlife.syncStructures(this.survival.structures);
      this.syncShelterVisuals();
      this.survival.notify('已载入上次远征记录', 'info', '欢迎回到雾岭荒野，继续你的高山求生之旅');
    } catch {
      /* ignore corrupted save */
    }
  }

  startGame(): void {
    if (!this.initialized) return;
    void this.audio.init().then(() => this.audio.resume());
    this.screen = 'playing';
    this.hasInteracted = false;
    this.hudHidden = false;
    this.fpTools.group.visible = !this.photoMode.active;
    this.input.setEnabled(true);
    this.input.requestPointerLock();
    this.audio.playAction('ui_open', 0.45);

    if (this.survival.notifications.length === 0) {
      this.survival.notify('欢迎来到雾岭荒野', 'info', '沿山坡下行探索镜水冰湖，拾取枯枝与石块制作石斧与营火');
    }
  }

  returnToTitle(): void {
    this.photoMode.active = false;
    this.input.exitPointerLock();
    this.input.setEnabled(false);
    this.fpTools.group.visible = false;
    this.placementGhost.visible = false;
    this.placementGhost.visible = false;
    this.camera.fov = this.settings.fov;
    this.camera.updateProjectionMatrix();
    this.screen = 'title';
    this.audio.playAction('ui_close', 0.45);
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
    this.manualWeatherTimer = 90; // Hold manual choice cleanly, then resume organic alpine weather fronts
    (this.survival as unknown as { setWeatherLocked?: (l: boolean) => void }).setWeatherLocked?.(true);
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

  private getSaveSummary(): string {
    try {
      const raw = window.localStorage.getItem(GameEngine.SAVE_KEY);
      if (!raw) return '';
      const d = JSON.parse(raw) as { dayCount?: number; landmarks?: Array<{ discovered?: boolean }> };
      const disc = Array.isArray(d.landmarks) ? d.landmarks.filter((l) => l.discovered).length : 0;
      const day = d.dayCount || 1;
      return `第${day}天 · 已勘察 ${disc}/5 处荒野印记`;
    } catch {
      return '';
    }
  }

  applySettings(patch: Partial<GameSettings>): void {
    this.settings = { ...this.settings, ...patch };
    this.renderer.shadowMap.enabled = this.settings.shadowsEnabled;
    (this.water as unknown as { setQuality: (q: string, r: boolean) => void }).setQuality(this.settings.quality, this.settings.waterReflections);
    this.postProcess.setQuality(this.settings.quality);
    (this.survival as unknown as { setDynamicWeatherEnabled?: (en: boolean) => void }).setDynamicWeatherEnabled?.(this.settings.dynamicWeather);
    const baseDpr = window.devicePixelRatio || 1;
    const cap =
      this.settings.quality === 'ultra'
        ? 1.35
        : this.settings.quality === 'high'
        ? 1.15
        : 1.0;
    const dpr = Math.min(baseDpr, cap) * this.adaptiveScale;
    this.renderer.setPixelRatio(Math.max(0.75, dpr));
    this.metrics.pixelRatio = Math.round(this.renderer.getPixelRatio() * 100) / 100;
    this.metrics.quality = this.settings.quality;
    this.handleResize();
    this.audio.setVolumes(
      this.settings.masterVolume,
      this.settings.ambientVolume,
      this.settings.sfxVolume
    );
  }

  updatePhotoMode(patch: Partial<PhotoModeState>): void {
    if (patch.active !== undefined && patch.active !== this.photoMode.active) {
      this.togglePhotoMode(patch.active);
    }
    this.photoMode = { ...this.photoMode, ...patch };
    if (typeof patch.fov === 'number') {
      this.camera.fov = Math.max(30, Math.min(95, patch.fov));
      this.camera.updateProjectionMatrix();
    }
  }

  togglePhotoMode(force?: boolean): void {
    const next = typeof force === 'boolean' ? force : !this.photoMode.active;
    this.photoMode.active = next;
    this.input.setPhotoMode(next);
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
    }
  }

  private capturePNGDataUrl(): string {
    const wasVisible = this.fpTools.group.visible;
    if (this.photoMode.active) this.fpTools.group.visible = false;
    this.renderer.info.reset();
    this.postProcess.render(
      this.scene,
      this.camera,
      this.atmosphere,
      this.settings,
      this.collectFirePositions(),
      this.survival.vitals.warmth,
      this.photoMode.active ? this.photoMode.exposureBias : 0
    );
    const url = this.renderer.domElement.toDataURL('image/png');
    this.fpTools.group.visible = wasVisible;
    return url;
  }

  capturePhotoDownload(): void {
    try {
      const dataUrl = this.capturePNGDataUrl();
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
        this.placementYawOffset = 0;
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
    this.photoMode = { active: false, fov: this.settings.fov, timeOverride: null, letterbox: false, hideHud: false, exposureBias: 0 };
    this.photoColorGrade = 0;
    (this.postProcess as unknown as { setColorGrade?: (g: number) => void }).setColorGrade?.(0);
    this.camera.fov = this.settings.fov;
    this.camera.updateProjectionMatrix();
    this.placementGhost.visible = false;
    this.placementYawOffset = 0;
    this.hudHidden = false;
    this.damageFlash = 0;
    this.hasInteracted = false;
    for (const m of this.arrowMeshes.values()) this.scene.remove(m);
    this.arrowMeshes.clear();

    const freshLandmarks = DEFAULT_LANDMARKS.map((l) => ({
      ...l,
      position: { ...l.position, y: this.terrain.getHeight(l.position.x, l.position.z) },
    }));
    this.forest.reset();
    this.vegetation.reset();
    this.vfxWildlife.reset();
    this.physics.setSpawn(WORLD_CONFIG.SPAWN_POS.x, WORLD_CONFIG.SPAWN_POS.z, WORLD_CONFIG.SPAWN_YAW);
    this.survival.reset(this.terrain, freshLandmarks);
    this.landmarks = this.survival.landmarks;
    this.rustCacheOpened = false;
    this.summitFireCelebrated = false;
    this.landmarkProps.setRustCacheOpened(false);
    this.landmarkProps.setSummitBeaconLit(false);
    (this.vfxWildlife as unknown as { setSummitBeaconLit?: (l: boolean) => void }).setSummitBeaconLit?.(false);
    this.timeOfDay = 6.85;
    this.dayCount = 1;
    this.weather = 'clear';
    this.manualWeatherTimer = 0;
    this.wetness = 0;
    this.summitSkyBreakTimer = 0;
    try {
      window.localStorage.removeItem(GameEngine.SAVE_KEY);
    } catch {
      /* ignore */
    }
    this.hasSaveData = false;
    this.survival.structures.length = 0;
    this.physics.syncStructureColliders(this.survival.structures);
    (this.physics as unknown as { clearFelledColliders?: () => void; clearArrows?: () => void }).clearFelledColliders?.();
    (this.physics as unknown as { clearArrows?: () => void }).clearArrows?.();
    (this.audio as unknown as { resetSessionState?: () => void }).resetSessionState?.();
    this.vfxWildlife.syncStructures(this.survival.structures);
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

    // Physically calibrated Alpine solar trajectory:
    // - Morning 06:00-09:30 rises in EAST-NORTHEAST (+X, +0.25Z) casting warm golden cross-light across Mirrorwater Tarn & Spawn Overlook (NEVER north-sun whiteout!)
    // - Noon 12:30 high in South-East
    // - Golden Hour 16:30-18:45 drops LOW (7°-13° elevation) in WEST-NORTHWEST (-X, -0.55Z) casting dramatic long shadows & Alpenglow across Mirrorwater Tarn!
    let sunElevation: number;
    let sunDirX: number;
    let sunDirY: number;
    let sunDirZ: number;

    if (h >= 5.2 && h <= 19.6) {
      const dayT = (h - 5.5) / 14.1; // 0 at 05:30, 0.5 at 12:30, 1.0 at 19:36
      // Low, dramatic golden-hour sine curve so 17:26 sits at ~10° elevation (0.175 rad) instead of 25°!
      const elevArc = Math.sin(Math.max(0, Math.min(1, dayT)) * Math.PI);
      sunElevation = Math.asin(Math.max(0.02, Math.min(0.95, Math.pow(elevArc, 1.35) * 0.88 + 0.04)));
      // Azimuth sweeps from East (+X) at dawn -> South-East at noon -> West-Northwest (-X, -Z) at Golden Hour!
      const azAngle = THREE.MathUtils.lerp(0.55, -2.35, Math.max(0, Math.min(1, dayT)));
      sunDirX = Math.cos(sunElevation) * Math.cos(azAngle);
      sunDirY = Math.sin(sunElevation);
      sunDirZ = Math.cos(sunElevation) * Math.sin(azAngle);
      // At 07:30 ensure crisp side-frontal golden morning light from East-Southeast (+X, +0.22Z)
      // At 17:26 ensure low dramatic golden sun in West-Northwest (-0.78X, +0.16Y, -0.60Z) shining across the lake & peaks!
      if (h >= 15.8 && h <= 19.2) {
        const gT = Math.max(0, Math.min(1, (h - 15.8) / 3.4));
        sunElevation = THREE.MathUtils.lerp(0.24, 0.08, gT);
        sunDirX = THREE.MathUtils.lerp(-0.76, -0.58, gT);
        sunDirY = Math.sin(sunElevation);
        sunDirZ = THREE.MathUtils.lerp(-0.42, -0.78, gT);
      }
    } else {
      // Night: handled cleanly via SkyWeatherSystem.getMoonDirection()
      sunElevation = -0.22;
      sunDirX = 0.18;
      sunDirY = 0.28;
      sunDirZ = -0.94;
    }
    const len = Math.hypot(sunDirX, sunDirY, sunDirZ) || 1;
    const sunDirection = { x: sunDirX / len, y: sunDirY / len, z: sunDirZ / len };
    const sunAzimuth = Math.atan2(sunDirection.x, -sunDirection.z);

    const isNight = h < 5.3 || h >= 19.6;
    const isDawn = h >= 5.3 && h < 8.0;
    const isGolden = h >= 16.0 && h < 19.4;

    let sunColor: [number, number, number];
    let ambientColor: [number, number, number];
    let fogColor: [number, number, number];
    let baseSunIntensity: number;

    if (isNight) {
      sunColor = [0.52, 0.68, 0.98];
      ambientColor = [0.06, 0.10, 0.20];
      fogColor = [0.03, 0.055, 0.12];
      baseSunIntensity = 0.22;
    } else if (isDawn) {
      const t = Math.min(1, (h - 5.3) / 2.7);
      sunColor = [1.0, 0.72 + t * 0.16, 0.48 + t * 0.3];
      ambientColor = [0.22 + t * 0.14, 0.28 + t * 0.15, 0.40 + t * 0.18];
      fogColor = [0.42 + t * 0.16, 0.46 + t * 0.18, 0.54 + t * 0.18];
      baseSunIntensity = 1.65 + t * 1.35;
    } else if (isGolden) {
      // Rich molten golden-hour Alpenglow sun & deep cool alpine sky fill!
      const t = Math.min(1, (h - 16.0) / 3.4);
      sunColor = [1.0, 0.76 - t * 0.22, 0.42 - t * 0.22];
      ambientColor = [0.22 - t * 0.06, 0.24 - t * 0.07, 0.34 - t * 0.08];
      fogColor = [0.46 - t * 0.22, 0.36 - t * 0.16, 0.34 - t * 0.10];
      baseSunIntensity = 2.95 - t * 1.1;
    } else {
      const noonFactor = Math.sin(Math.max(0.1, sunElevation));
      sunColor = [1.0, 0.95, 0.86];
      ambientColor = [0.28 + noonFactor * 0.08, 0.38 + noonFactor * 0.10, 0.52 + noonFactor * 0.12];
      fogColor = [0.54, 0.68, 0.82];
      baseSunIntensity = 3.1 + noonFactor * 0.55;
    }

    // Weather modulation (storm/rain suppresses pink-lavender dusk completely!)
    let rainIntensity = 0;
    let cloudCover = 0.24;
    let fogDensity = 0.0034;
    let targetWind = 0.28;

    if (this.weather === 'clear') {
      rainIntensity = 0;
      cloudCover = 0.24;
      fogDensity = isDawn ? 0.0068 : 0.0032;
      targetWind = 0.25 + 0.12 * Math.sin(this.elapsed * 0.23);
    } else if (this.weather === 'misty') {
      rainIntensity = 0;
      cloudCover = 0.50;
      fogDensity = isNight ? 0.011 : 0.0125;
      targetWind = 0.16;
      fogColor = isNight ? [0.07, 0.11, 0.18] : [0.54, 0.63, 0.69];
      baseSunIntensity *= 0.82;
    } else if (this.weather === 'overcast') {
      rainIntensity = 0;
      cloudCover = 0.78;
      fogDensity = 0.0075;
      targetWind = 0.40;
      baseSunIntensity *= 0.52;
      fogColor = isNight ? [0.05, 0.08, 0.13] : [0.44, 0.50, 0.56];
    } else if (this.weather === 'rain') {
      rainIntensity = 0.82;
      cloudCover = 0.92;
      fogDensity = 0.011;
      targetWind = 0.62;
      baseSunIntensity *= 0.28;
      fogColor = isNight ? [0.04, 0.06, 0.10] : [0.32, 0.39, 0.45];
    } else if (this.weather === 'storm') {
      rainIntensity = 1.0;
      cloudCover = 1.0;
      fogDensity = 0.014;
      targetWind = 0.94;
      baseSunIntensity *= 0.18;
      fogColor = isNight ? [0.03, 0.05, 0.09] : [0.24, 0.30, 0.36];
    } else if (this.weather === 'snow') {
      rainIntensity = 0.25;
      cloudCover = 0.85;
      fogDensity = 0.012;
      targetWind = 0.52;
      baseSunIntensity *= 0.45;
      fogColor = isNight ? [0.06, 0.10, 0.18] : [0.62, 0.69, 0.77];
    }

    // Frostspire Summit Beacon sky-break miracle: clouds part & golden light floods the valley!
    if (this.summitSkyBreakTimer > 0) {
      this.summitSkyBreakTimer = Math.max(0, this.summitSkyBreakTimer - dt);
      cloudCover = Math.min(cloudCover, 0.16);
      rainIntensity = 0;
      fogDensity = Math.min(fogDensity, 0.0045);
      baseSunIntensity = Math.max(baseSunIntensity, isNight ? 0.35 : 3.3);
      if (!isNight) {
        sunColor = [1.0, 0.84, 0.56];
      }
    }

    this.windSpeed += (targetWind - this.windSpeed) * Math.min(1, dt * 0.8);

    if (rainIntensity > 0.1) {
      this.wetness = Math.min(1, this.wetness + dt * 0.11 * rainIntensity);
    } else {
      const dryRate = (isNight ? 0.014 : 0.032) * (1 + Math.max(0, sunDirY) * 1.5 + this.windSpeed * 0.45);
      this.wetness = Math.max(0, this.wetness - dt * dryRate);
    }

    const cp = this.camera?.position ?? this.physics?.state?.position;
    const isUnderwater =
      cp && this.terrain
        ? this.terrain.getWaterDepth(cp.x, cp.z) > 0.55 && cp.y < WORLD_CONFIG.LAKE_LEVEL - 0.15
        : false;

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
    this.titleCamAngle += dt * 0.042;
    // Clean, cinematic postcard overlook of Mirrorwater Tarn framed by slender dark alpine pines (signpost moved to right edge!)
    const cx = -11.8 + Math.sin(this.titleCamAngle) * 1.8;
    const cz = 41.2 + Math.cos(this.titleCamAngle * 0.6) * 1.2;
    const cy = this.terrain.getHeight(cx, cz) + 2.25 + Math.sin(this.elapsed * 0.4) * 0.1;
    this.camera.position.set(cx, cy, cz);
    this.camera.lookAt(18 + Math.sin(this.titleCamAngle * 0.4) * 3.5, this.terrain.getHeight(18, -18) + 3.6, -20);
  }

  private updateStructurePreview(): void {
    const placing = this.survival.inventory.activePlacement;
    if (!placing || this.screen !== 'playing' || this.photoMode.active) {
      this.placementGhost.visible = false;
      return;
    }
    const lookDir = this.getLookDirection();
    const survPreview = this.survival as unknown as {
      getStructurePreviewPos: (
        p: Vec3,
        d: Vec3,
        t: TerrainSystem,
        trees?: TreeInstance[]
      ) => { pos: Vec3; valid: boolean; rotationY: number };
    };
    const preview = survPreview.getStructurePreviewPos(this.physics.state.position, lookDir, this.terrain, this.forest.trees);
    this.shelterPreviewValid = preview.valid;
    this.placementGhost.visible = true;
    this.placementGhost.position.set(preview.pos.x, preview.pos.y, preview.pos.z);
    this.placementGhost.rotation.y = preview.rotationY + this.placementYawOffset;
    const col = preview.valid ? 0x8fe3a8 : 0xe05a4f;
    this.ghostRingMat.color.setHex(col);
    this.ghostBoxMat.color.setHex(col);
    const pulse = 0.92 + Math.sin(this.elapsed * 6) * 0.06;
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

    const woodPbr = this.lastLoadedAssets?.wood;
    const rockPbr = this.lastLoadedAssets?.terrain.rock;
    const grassPbr = this.lastLoadedAssets?.terrain.grass;
    const cloneTex = (t: THREE.Texture | undefined) => {
      if (!t) return null;
      const c = t.clone();
      c.needsUpdate = true;
      return c;
    };
    const woodMat = new THREE.MeshStandardMaterial({
      map: cloneTex(woodPbr?.albedo),
      normalMap: cloneTex(woodPbr?.normal),
      roughnessMap: cloneTex(woodPbr?.roughness),
      color: 0xa88b70,
      roughness: 0.88,
    });
    const darkWoodMat = new THREE.MeshStandardMaterial({
      map: cloneTex(woodPbr?.albedo),
      normalMap: cloneTex(woodPbr?.normal),
      color: 0x735b46,
      roughness: 0.92,
    });
    const stoneMat = new THREE.MeshStandardMaterial({
      map: cloneTex(rockPbr?.albedo),
      normalMap: cloneTex(rockPbr?.normal),
      color: 0x9aa1a4,
      roughness: 0.88,
    });
    const mossMat = new THREE.MeshStandardMaterial({
      map: cloneTex(grassPbr?.albedo),
      color: 0x5a6d4a,
      roughness: 0.94,
    });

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

  private lastLoadedAssets: import('../assets/TextureLibrary').LoadedAssets | null = null;

  private syncDynamicPropMeshes(): void {
    // Clear existing
    for (const item of this.dynamicPropMeshes) {
      this.scene.remove(item.mesh);
    }
    this.dynamicPropMeshes = [];

    const woodPbr = this.lastLoadedAssets?.wood;
    const rockPbr = this.lastLoadedAssets?.terrain.rock;
    const cloneTex = (t: THREE.Texture | undefined) => {
      if (!t) return null;
      const c = t.clone();
      c.needsUpdate = true;
      return c;
    };
    const logMat = new THREE.MeshStandardMaterial({
      map: cloneTex(woodPbr?.albedo),
      normalMap: cloneTex(woodPbr?.normal),
      color: 0x8a6b54,
      roughness: 0.9,
    });
    const branchMat = new THREE.MeshStandardMaterial({
      map: cloneTex(woodPbr?.albedo),
      color: 0xa6896f,
      roughness: 0.92,
    });
    const stoneMat = new THREE.MeshStandardMaterial({
      map: cloneTex(rockPbr?.albedo),
      normalMap: cloneTex(rockPbr?.normal),
      color: 0x959b9e,
      roughness: 0.88,
    });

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
    // Sync flying / stuck arrows (ZERO per-frame geometry/material allocations + honors stuckDir!)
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
        m = new THREE.Mesh(this.sharedArrowGeo, this.sharedArrowMat);
        this.scene.add(m);
        this.arrowMeshes.set(a.id, m);
      }
      m.position.set(a.pos.x, a.pos.y, a.pos.z);
      m.visible = true;
      const stuckDir = (a as unknown as { stuckDir?: Vec3 }).stuckDir;
      const rawDir = stuckDir && (stuckDir.x || stuckDir.y || stuckDir.z) ? stuckDir : a.vel;
      const dir = new THREE.Vector3(rawDir.x, rawDir.y, rawDir.z);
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
      if (this.input.consumeJustPressed('KeyH')) {
        this.hudHidden = !this.hudHidden;
        (this.ui as unknown as { setImmersiveHud?: (v: boolean) => void }).setImmersiveHud?.(this.hudHidden);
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
      // FIXED mouse wheel bidirectional tool cycle (single consumption per wheel tick!)
      const wheelDown = this.input.consumeJustPressed('WheelDown');
      const wheelUp = this.input.consumeJustPressed('WheelUp');
      if (wheelDown || wheelUp) {
        const dir = wheelDown ? 1 : -1;
        const order: ToolSlot[] = ['hands', 'axe', 'bow', 'torch', 'canteen'];
        const avail = order.filter(
          (slot) => slot === 'hands' || (this.survival.inventory.items[slot as ItemId] || 0) > 0
        );
        const idx = avail.indexOf(this.survival.inventory.equippedTool);
        if (avail.length > 1) {
          const nextIdx = (idx + dir + avail.length) % avail.length;
          this.survival.equipTool(avail[nextIdx]);
          this.audio.playAction('ui_click', 0.35);
        }
      }
    } else if (this.screen === 'crafting' || this.screen === 'map' || this.screen === 'paused') {
      if (
        this.input.consumeJustPressed('Escape') ||
        (this.screen === 'crafting' && this.input.consumeJustPressed('Tab')) ||
        (this.screen === 'map' && this.input.consumeJustPressed('KeyM'))
      ) {
        this.resumeGame(false);
      }
    }
  }

  private triggerSummitBeaconClimax(): void {
    this.summitFireCelebrated = true;
    this.summitSkyBreakTimer = 45;
    this.survival.vitals.warmth = 100;
    this.survival.vitals.health = 100;
    this.survival.vitals.freezing = false;
    (this.survival as unknown as { igniteSummitBeacon?: () => void; discoverLandmark?: (id: string) => boolean }).igniteSummitBeacon?.();
    (this.survival as unknown as { discoverLandmark?: (id: string) => boolean }).discoverLandmark?.('frostspire_summit');
    this.landmarkProps.setSummitBeaconLit(true);
    (this.vfxWildlife as unknown as { setSummitBeaconLit?: (l: boolean) => void }).setSummitBeaconLit?.(true);
    (this.vfxWildlife as unknown as { launchAllBirdsAcrossLake?: () => void }).launchAllBirdsAcrossLake?.();
    (this.ui as unknown as { triggerSummitVictory?: () => void }).triggerSummitVictory?.();
    (this.audio as unknown as { setSummitBeaconLit?: (b: boolean) => void }).setSummitBeaconLit?.(true);
    (this.audio as unknown as { playSummitBeaconChord?: () => void }).playSummitBeaconChord?.();
    const summit = this.landmarkProps.summitBeaconPos;
    this.vfxWildlife.spawnDiscoveryGlow(summit);
    this.saveExpedition();
  }

  private collectFirePositions(): Array<{ pos: Vec3; intensity: number }> {
    const firePositions: Array<{ pos: Vec3; intensity: number }> = [];
    for (const s of this.survival.structures) {
      if (s.type === 'campfire' && s.lit && s.fuel > 0) {
        firePositions.push({ pos: { x: s.x, y: s.y + 0.55, z: s.z }, intensity: 0.95 + s.fuel * 0.45 });
      }
    }
    if (this.summitFireCelebrated) {
      const bp = this.landmarkProps.summitBeaconPos;
      firePositions.push({ pos: { x: bp.x, y: bp.y + 1.1, z: bp.z }, intensity: 2.2 });
    }
    return firePositions;
  }

  private loop = (now: number): void => {
    this.animFrameId = requestAnimationFrame(this.loop);
    // Reset renderer telemetry at the VERY TOP so planar reflection + shadow + main + post passes are ALL counted!
    this.renderer.info.reset();

    const rawDt = this.lastTime === 0 ? 0.016 : Math.max(0.001, (now - this.lastTime) / 1000);
    this.lastTime = now;
    const dt = Math.min(0.05, rawDt);
    this.elapsed += dt;

    // Rolling FPS measurement + gentle adaptive resolution guard
    const frameMs = Math.min(250, rawDt * 1000);
    this.fpsSamples.push(frameMs);
    if (this.fpsSamples.length > 45) this.fpsSamples.shift();
    const avgMs = this.fpsSamples.reduce((a, b) => a + b, 0) / this.fpsSamples.length;
    this.metrics.frameTimeMs = Math.round(avgMs * 10) / 10;
    this.metrics.fps = Math.max(1, Math.round(1000 / Math.max(1, avgMs)));

    if (this.metrics.fps < 30 && this.elapsed > 4) {
      this.lowFpsTimer += dt;
      if (this.lowFpsTimer > 2.5 && this.adaptiveScale > 0.8) {
        this.adaptiveScale = Math.max(0.8, this.adaptiveScale - 0.1);
        this.lowFpsTimer = 0;
        this.applySettings({});
      }
    } else {
      this.lowFpsTimer = Math.max(0, this.lowFpsTimer - dt * 0.5);
    }

    this.damageFlash = Math.max(0, this.damageFlash - dt * 2.2);

    this.handleGlobalHotkeys();

    // Advance time-of-day gently during playing & periodic auto-save (NO duplicate weather engine!)
    if (this.screen === 'playing' && !this.photoMode.active) {
      this.timeOfDay += (dt * 24) / 900 * this.settings.timeSpeed;
      if (this.timeOfDay >= 24) {
        this.timeOfDay -= 24;
        this.dayCount += 1;
      }
      this.lastAutoSaveTime += dt;
      if (this.lastAutoSaveTime >= 20) {
        this.lastAutoSaveTime = 0;
        this.saveExpedition();
      }
    }

    this.atmosphere = this.computeAtmosphere(dt);

    if (this.screen === 'title' || this.screen === 'loading') {
      this.updateTitleCamera(dt);
    } else if (this.screen === 'playing') {
      const { dx, dy } = this.input.getLookDelta();
      if (dx !== 0 || dy !== 0) {
        this.physics.updateLook(dx, dy, this.settings.mouseSensitivity);
        if (Math.abs(dx) + Math.abs(dy) > 2) this.hasInteracted = true;
      }

      const moveInput = this.input.getMovementInput();
      if (moveInput.forward !== 0 || moveInput.right !== 0 || moveInput.jump) {
        this.hasInteracted = true;
      }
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
        // In free-fly Photo Mode, keep natural eye height on land, allow diving cleanly underwater!
        const p = this.physics.state.position;
        const groundY = this.terrain.getHeight(p.x, p.z);
        const waterY = this.terrain.getWaterLevelAt(p.x, p.z);
        const inWaterZone = waterY > -50 && waterY > groundY + 0.25;
        const eyeOff = inWaterZone && p.y < waterY - 0.1 ? 0.0 : 1.68;
        if (moveInput.jump) this.physics.state.position.y += dt * (moveInput.sprint ? 12 : 6);
        if (moveInput.crouch) this.physics.state.position.y -= dt * (moveInput.sprint ? 12 : 6);
        const minY = inWaterZone ? Math.max(groundY + 0.25, waterY - 2.6) : groundY + 0.5;
        this.physics.state.position.y = Math.max(minY, Math.min(95, this.physics.state.position.y));
        this.camera.position.set(p.x, this.physics.state.position.y + eyeOff, p.z);
        this.camera.rotation.order = 'YXZ';
        this.camera.rotation.y = this.physics.state.yaw;
        this.camera.rotation.x = this.physics.state.pitch;
        this.camera.rotation.z = 0;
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
        const bowEquipped = this.survival.inventory.equippedTool === 'bow';
        const placing = this.survival.inventory.activePlacement !== null;
        const actionInput = this.input.getActionInput(bowEquipped, placing);
        if (
          actionInput.interactPressed ||
          actionInput.toggleFirePressed ||
          actionInput.primaryPressed ||
          actionInput.placePressed
        ) {
          this.hasInteracted = true;
        }

        // Rotate structure preview with R, CANCEL & REFUND placement with Q or Right-Click!
        if (placing) {
          if (actionInput.rotatePressed) {
            this.placementYawOffset += Math.PI / 4;
            this.audio.playAction('ui_click', 0.3);
          }
          if (actionInput.cancelPressed) {
            (this.survival as unknown as { cancelPlacement?: () => void }).cancelPlacement?.();
            this.survival.inventory.activePlacement = null;
            this.placementYawOffset = 0;
            this.placementGhost.visible = false;
            this.audio.playAction('ui_close', 0.4);
          }
        }

        // Empty-hand / Axe air-swing tactile response!
        if (
          (this.survival.inventory.equippedTool === 'axe' || this.survival.inventory.equippedTool === 'hands') &&
          actionInput.primaryPressed
        ) {
          this.fpTools.triggerSwing();
          if (this.survival.inventory.equippedTool === 'axe') {
            this.audio.playAction('chop_wood', 0.25);
          }
        }

        const prevDraw = this.survival.inventory.bowDrawAmount;
        if (bowEquipped) {
          const arrowsLeft = this.survival.inventory.items.arrow || 0;
          if (this.debugLockBow) {
            this.survival.inventory.bowDrawAmount = 1.0;
          } else if (arrowsLeft > 0 && actionInput.bowDrawHeld) {
            this.survival.inventory.bowDrawAmount = Math.min(1, this.survival.inventory.bowDrawAmount + dt * 1.45);
            if (prevDraw < 0.05 && this.survival.inventory.bowDrawAmount >= 0.05) {
              this.audio.playAction('bow_draw', 0.55);
            }
          } else if (arrowsLeft > 0 && actionInput.bowRelease && this.survival.inventory.bowDrawAmount > 0.12) {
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
            (this.fpTools as unknown as { triggerImpact?: () => void }).triggerImpact?.();
            this.fpTools.triggerSwing();
            const hitPos: Vec3 = {
              x: this.physics.state.position.x + dir.x * 1.4,
              y: this.physics.state.position.y + 1.1,
              z: this.physics.state.position.z + dir.z * 1.4,
            };
            this.vfxWildlife.spawnWoodChips(hitPos, dir, 14);
            this.vfxWildlife.startleWildlife?.(hitPos, 26);
            if (chopRes.felled && chopRes.fallPos) {
              this.lastActionPulse = { type: 'chop', t: this.elapsed };
              this.audio.playSpatialSound('tree_fall', chopRes.fallPos.x, chopRes.fallPos.y, chopRes.fallPos.z, 1.0);
              this.vfxWildlife.spawnTreeFallBurst(chopRes.fallPos);
              const stumpTree = this.forest.trees.find((t) => t.id === res.chopTreeId);
              if (stumpTree) {
                this.physics.removeTreeCollider(stumpTree.x, stumpTree.z);
                (this.physics as unknown as { addFelledTreeCollider?: (x: number, y: number, z: number, r?: number, h?: number) => void }).addFelledTreeCollider?.(
                  stumpTree.x,
                  stumpTree.y,
                  stumpTree.z,
                  stumpTree.radius * 1.15,
                  0.55
                );
              }
              const fallEnd: Vec3 = {
                x: chopRes.fallPos.x + dir.x * 3.8,
                y: chopRes.fallPos.y,
                z: chopRes.fallPos.z + dir.z * 3.8,
              };
              (this.physics as unknown as { addLogCollider?: (x: number, y: number, z: number, r?: number, len?: number, ay?: number, endPos?: Vec3) => void }).addLogCollider?.(
                chopRes.fallPos.x,
                chopRes.fallPos.y + 0.3,
                chopRes.fallPos.z,
                0.28,
                4.6,
                Math.atan2(dir.x, dir.z),
                fallEnd
              );
              this.physics.addDynamicBody(
                { x: chopRes.fallPos.x, y: chopRes.fallPos.y + 0.8, z: chopRes.fallPos.z },
                { x: dir.x * 1.5, y: 1.2, z: dir.z * 1.5 },
                'log',
                1.25
              );
              // Emergent "卧槽" moment: felling a tree near/into Mirrorwater Tarn triggers huge water splash waves!
              const lakeDistFall = this.terrain.getLakeDistance(fallEnd.x, fallEnd.z);
              if (lakeDistFall < 12 && this.terrain.getWaterDepth(fallEnd.x, fallEnd.z) > 0.05) {
                (this.water as unknown as { splashRipple?: (x: number, z: number, s?: number) => void }).splashRipple?.(fallEnd.x, fallEnd.z, 3.4);
                this.water.addRipple(fallEnd.x, fallEnd.z, 3.2);
                this.audio.playAction('splash', 1.0);
                this.vfxWildlife.spawnTreeFallBurst({ x: fallEnd.x, y: WORLD_CONFIG.LAKE_LEVEL + 0.2, z: fallEnd.z });
                this.vfxWildlife.startleWildlife?.(fallEnd, 34);
              }
              this.vegetation.spawnBranchAt(
                chopRes.fallPos.x + dir.x * 1.8,
                this.terrain.getHeight(chopRes.fallPos.x + dir.x * 1.8, chopRes.fallPos.z + dir.z * 1.8),
                chopRes.fallPos.z + dir.z * 1.8
              );
            } else {
              (this.audio as unknown as { playTreeCreak?: (p: Vec3, i: number) => void }).playTreeCreak?.(hitPos, 0.65);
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
          if (res.placedStructure || (res as unknown as { type?: string }).type === 'dismantle_structure') {
            this.placementYawOffset = 0;
            this.physics.syncStructureColliders(this.survival.structures);
            this.vfxWildlife.syncStructures(this.survival.structures);
            this.syncShelterVisuals();
            if (res.placedStructure) {
              this.fpTools.triggerPlace();
              this.lastActionPulse = { type: 'ignite', t: this.elapsed };
              const summit = this.landmarkProps.summitBeaconPos;
              const placed = res.placedStructure;
              if (
                placed.type === 'campfire' &&
                !this.summitFireCelebrated &&
                Math.hypot(placed.x - summit.x, placed.z - summit.z) < 12
              ) {
                this.triggerSummitBeaconClimax();
              }
              this.saveExpedition();
            }
          }
          const pendingAdv = (this.survival as unknown as { consumePendingTimeAdvance?: () => number | null }).consumePendingTimeAdvance?.();
          if (typeof pendingAdv === 'number' && Number.isFinite(pendingAdv)) {
            this.timeOfDay = ((pendingAdv % 24) + 24) % 24;
            this.damageFlash = 0;
          }
          if (res.discoveryPos) {
            this.vfxWildlife.spawnDiscoveryGlow(res.discoveryPos);
            (this.audio as unknown as { playDiscoveryChord?: (p?: Vec3) => void }).playDiscoveryChord?.(res.discoveryPos);
            this.lastActionPulse = { type: 'craft', t: this.elapsed };
            this.saveExpedition();
          }
          const resExt = res as unknown as {
            retrievedArrow?: boolean;
            retrievedArrowId?: string;
            summitVictory?: boolean;
            nextWeather?: WeatherType;
          };
          if (resExt.nextWeather) {
            this.weather = resExt.nextWeather;
          }
          if (resExt.retrievedArrow || resExt.retrievedArrowId) {
            if (resExt.retrievedArrowId) {
              const mesh = this.arrowMeshes.get(resExt.retrievedArrowId);
              if (mesh) {
                this.scene.remove(mesh);
                this.arrowMeshes.delete(resExt.retrievedArrowId);
              }
            }
            this.fpTools.triggerUse();
            this.audio.playAction('stone_pickup', 0.6);
            this.lastActionPulse = { type: 'gather', t: this.elapsed };
          }
          if (resExt.summitVictory && !this.summitFireCelebrated) {
            this.triggerSummitBeaconClimax();
          }
          if (res.rustCacheOpened) {
            this.rustCacheOpened = true;
            this.landmarkProps.setRustCacheOpened(true);
            this.lastActionPulse = { type: 'gather', t: this.elapsed };
            this.saveExpedition();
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

    // Sync GPU 3D Bokeh UI Blur behind Crafting / Map / Pause modals!
    const targetUiBlur =
      this.screen === 'crafting' || this.screen === 'map' || this.screen === 'paused' ? 1.0 : 0.0;
    (this.postProcess as unknown as { setUiBlurAmount?: (a: number) => void }).setUiBlurAmount?.(targetUiBlur);

    const pp = this.physics.state.position;
    this.physics.state.inShelter = this.survival.vitals.isSheltered;

    if (this.debugFpForce !== null) this.fpTools.group.visible = this.debugFpForce;
    if (this.debugWaterForce !== null) this.water.group.visible = this.debugWaterForce;
    const firePositions = this.collectFirePositions();
    (this.water as unknown as { setFireSources?: (f: Array<{ pos: Vec3; intensity: number }>) => void }).setFireSources?.(firePositions);
    const wildlifeCols = (this.vfxWildlife as unknown as { getWildlifeColliders?: () => Array<{ x: number; y: number; z: number; radius: number }> }).getWildlifeColliders?.() || [];
    (this.physics as unknown as { setWildlifeColliders?: (c: Array<{ x: number; y: number; z: number; radius: number }>) => void }).setWildlifeColliders?.(wildlifeCols);

    // Align WaterSystem moonlight path strictly with SkyWeatherSystem visible moon!
    const skyExt = this.skyWeather as unknown as {
      getEffectiveSunDirection?: (out?: THREE.Vector3) => THREE.Vector3;
      getMoonDirection?: (out?: THREE.Vector3) => THREE.Vector3;
      lastLightningEvent?: { dirX: number; dirZ: number; distance: number; timestamp: number } | null;
    };
    const sunVec = skyExt.getEffectiveSunDirection?.() ?? new THREE.Vector3(this.atmosphere.sunDirection.x, this.atmosphere.sunDirection.y, this.atmosphere.sunDirection.z);
    const moonVec = skyExt.getMoonDirection?.() ?? new THREE.Vector3(0.18, 0.28, -0.94);
    (this.water as unknown as { setSunMoonDirections?: (s: THREE.Vector3, m: THREE.Vector3) => void }).setSunMoonDirections?.(sunVec, moonVec);
    (this.water as unknown as { filterGroupsForWaterPass?: (g: THREE.Object3D[]) => void }).filterGroupsForWaterPass?.([
      this.vegetation.group,
      this.forest.group,
      this.vfxWildlife.group,
    ]);

    // Forward lightning flashes to AudioEngine for synchronized directional delayed thunder!
    const lightning = skyExt.lastLightningEvent;
    if (lightning && this.elapsed - lightning.timestamp < 0.25) {
      (this.audio as unknown as { notifyLightningFlash?: (dx: number, dz: number, dist: number) => void }).notifyLightningFlash?.(
        lightning.dirX,
        lightning.dirZ,
        lightning.distance
      );
    }

    const playerPos = this.physics.state.position;
    this.skyWeather.update(dt, this.elapsed, this.atmosphere, playerPos, this.settings.quality);
    (this.landmarkProps as unknown as { update: (dt: number, e: number, a: AtmosphereState, p?: Vec3) => void }).update(
      dt,
      this.elapsed,
      this.atmosphere,
      playerPos
    );
    this.terrain.update(dt, this.elapsed, this.atmosphere, playerPos);
    this.forest.update(dt, this.elapsed, this.atmosphere);
    (this.vegetation as unknown as { update: (dt: number, e: number, a: AtmosphereState, p?: Vec3, fires?: Vec3[]) => void }).update(
      dt,
      this.elapsed,
      this.atmosphere,
      playerPos,
      firePositions.map((f) => f.pos)
    );
    const reflectionHidden = [
      this.fpTools.group,
      this.vfxWildlife.group,
      this.playerContactShadow,
      this.placementGhost,
    ];
    const waterUpdateExt = this.water as unknown as {
      update: (
        dt: number,
        elapsed: number,
        atmo: AtmosphereState,
        camera: THREE.Camera,
        playerPos: Vec3,
        playerSpeed: number,
        swimming: boolean,
        hidden?: THREE.Object3D[]
      ) => void;
    };
    waterUpdateExt.update(
      dt,
      this.elapsed,
      this.atmosphere,
      this.camera,
      playerPos,
      this.physics.state.speed,
      this.physics.state.swimming || this.physics.state.wading,
      reflectionHidden
    );

    // Campfire warmth proximity for first-person hand glow & wet-clothing steam!
    const nearestFire = this.getNearestCampfireInfo();
    const fireProx = nearestFire.lit ? Math.max(0, 1 - nearestFire.distance / 9.5) : 0;
    const firePulse = this.survival.vitals.isWarmingByFire ? 0.55 + 0.45 * Math.sin(this.elapsed * 4.5) : 0;
    (this.fpTools as unknown as { setFireProximity?: (p: number, pulse?: number) => void }).setFireProximity?.(fireProx, firePulse);
    const nearestFirePos = firePositions.length > 0 ? firePositions[0].pos : undefined;
    (this.vfxWildlife as unknown as { setDryingSteam?: (active: boolean, pos?: Vec3) => void }).setDryingSteam?.(
      this.survival.vitals.isWet && fireProx > 0.25 && !this.survival.vitals.isSheltered,
      nearestFirePos
    );
    (this.vfxWildlife as unknown as { setTorchLit?: (lit: boolean) => void }).setTorchLit?.(this.survival.inventory.equippedTool === 'torch');
    const vfxUpdateExt = this.vfxWildlife as unknown as {
      update: (
        dt: number,
        elapsed: number,
        atmo: AtmosphereState,
        playerPos: Vec3,
        structures: PlacedStructure[],
        quality: string,
        opts?: { torchLit?: boolean; ambientTempC?: number; inShelter?: boolean; summitBeaconPos?: Vec3 }
      ) => void;
    };
    vfxUpdateExt.update(dt, this.elapsed, this.atmosphere, playerPos, this.survival.structures, this.settings.quality, {
      torchLit: this.survival.inventory.equippedTool === 'torch',
      ambientTempC: this.survival.vitals.ambientTempC,
      inShelter: this.survival.vitals.isSheltered,
      summitBeaconPos: this.landmarkProps.summitBeaconPos,
    });

    this.fpTools.setEquipped(this.survival.inventory.equippedTool);
    this.fpTools.setBowDraw(this.survival.inventory.bowDrawAmount);
    (this.fpTools as unknown as { setArrowCount?: (n: number) => void }).setArrowCount?.(this.survival.inventory.items.arrow || 0);
    (this.fpTools as unknown as { setClothingVisuals?: (c: Record<string, boolean>) => void }).setClothingVisuals?.(
      (this.survival as unknown as { clothing?: Record<string, boolean> }).clothing || {}
    );
    this.fpTools.update(
      dt,
      this.elapsed,
      this.physics.state,
      this.atmosphere,
      this.survival.inventory.equippedTool === 'torch'
    );

    this.updateProjectilesAndProps();

    // Update 3D spatial audio (with exact curved creek distance + Summit Beacon fire!)
    const lakeDist = this.terrain.getLakeDistance(pp.x, pp.z);
    const terrainExt = this.terrain as unknown as { getCreekDistance?: (x: number, z: number) => number };
    const creekDist = terrainExt.getCreekDistance
      ? terrainExt.getCreekDistance(pp.x, pp.z)
      : Math.min(
          Math.hypot(pp.x - WORLD_CONFIG.CREEK_START.x, pp.z - WORLD_CONFIG.CREEK_START.z),
          Math.hypot(pp.x - WORLD_CONFIG.CREEK_END.x, pp.z - WORLD_CONFIG.CREEK_END.z)
        );
    const audioCampfires = this.survival.structures
      .filter((s) => s.type === 'campfire')
      .map((s) => ({ x: s.x, y: s.y, z: s.z, lit: s.lit, fuel: s.fuel }));
    if (this.summitFireCelebrated) {
      const bp = this.landmarkProps.summitBeaconPos;
      audioCampfires.push({ x: bp.x, y: bp.y + 0.5, z: bp.z, lit: true, fuel: 1.0 });
    }
    this.audio.update(dt, {
      playerPos: pp,
      forward: this.getLookDirection(),
      atmosphere: this.atmosphere,
      isMoving: this.physics.state.speed > 0.25,
      isSprinting: this.physics.state.sprinting,
      isSwimming: this.physics.state.swimming || this.physics.state.wading,
      isSheltered: this.survival.vitals.isSheltered,
      lakeDistance: lakeDist,
      creekDistance: creekDist,
      campfires: audioCampfires,
      warmth: this.survival.vitals.warmth,
      stamina: this.survival.vitals.stamina,
      health: this.survival.vitals.health,
      underwater: this.atmosphere.isUnderwater,
    });

    // Render scene via custom HDR multi-pass PostProcessPipeline (or direct debug)
    if (this.debugDirectOnly) {
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.scene, this.camera);
    } else {
      this.postProcess.render(
        this.scene,
        this.camera,
        this.atmosphere,
        this.settings,
        firePositions,
        this.survival.vitals.warmth,
        this.photoMode.active ? this.photoMode.exposureBias : 0
      );
    }

    // Update renderer telemetry metrics
    this.metrics.drawCalls = this.renderer.info.render.calls;
    this.metrics.triangles = this.renderer.info.render.triangles;
    this.metrics.geometries = this.renderer.info.memory.geometries;
    this.metrics.textures = this.renderer.info.memory.textures;

    this.input.clearFrameEdges();
    (this.ui as unknown as { setSaveAvailable?: (has: boolean) => void }).setSaveAvailable?.(this.hasSaveData);
    this.ui.update(this.buildSnapshot());
  };

  private buildSnapshot(): GameSnapshot {
    const nearestFire = this.getNearestCampfireInfo();
    const lookDir = this.getLookDirection();
    let shelterPreviewValid = true;
    if (this.survival.inventory.activePlacement) {
      shelterPreviewValid = (
        this.survival as unknown as {
          getStructurePreviewPos: (
            p: Vec3,
            d: Vec3,
            t: TerrainSystem,
            trees?: TreeInstance[]
          ) => { pos: Vec3; valid: boolean; rotationY: number };
        }
      ).getStructurePreviewPos(this.physics.state.position, lookDir, this.terrain, this.forest.trees).valid;
    }

    return {
      screen: this.screen,
      loadingProgress: this.loadingProgress,
      loadingStatus: this.loadingStatus,
      pointerLocked: this.pointerLocked,
      hasInteracted: this.hasInteracted,
      hudHidden: this.hudHidden,
      damageFlash: this.damageFlash,
      canteenCharges: (this.survival as unknown as { canteenCharges?: number }).canteenCharges,
      canteenRawCharges: (this.survival as unknown as { canteenRawCharges?: number }).canteenRawCharges,
      warmthGear: Object.entries((this.survival as unknown as { clothing?: Record<string, boolean> }).clothing || {})
        .filter(([, eq]) => Boolean(eq))
        .map(([k]) => k),
      clothing: (this.survival as unknown as { clothing?: Record<string, boolean> }).clothing,
      colorGrade: this.photoColorGrade,
      hasSaveData: this.hasSaveData,
      saveSummary: this.getSaveSummary(),
      summitBeaconLit: this.summitFireCelebrated || Boolean((this.survival as unknown as { summitBeaconLit?: boolean }).summitBeaconLit),
      vitals: this.survival.vitals,
      inventory: this.survival.inventory,
      player: this.physics.state,
      atmosphere: this.atmosphere,
      interaction: this.screen === 'playing' && !this.photoMode.active && this.elapsed > 2.2 ? this.interaction : null,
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
      returnToTitle: () => this.returnToTitle(),
      setWeather: (w: WeatherType) => this.setWeather(w),
      setTimeOfDay: (h: number) => this.setTimeOfDay(h),
      setScreen: (s: GameSnapshot['screen']) => {
        this.screen = s;
        this.input.setEnabled(s === 'playing');
      },
      setSettings: (patch: Partial<GameSettings>) => this.applySettings(patch),
      setColorGrade: (grade: number) => {
        this.photoColorGrade = grade;
        (this.postProcess as unknown as { setColorGrade?: (g: number) => void }).setColorGrade?.(grade);
      },
      discoverAllLandmarks: () => {
        for (const lm of this.landmarks) lm.discovered = true;
      },
      setPhotoMode: (patch: Partial<PhotoModeState>) => this.updatePhotoMode(patch),
      resetGame: () => this.resetExpedition(),
      teleport: (x: number, z: number, yaw?: number, pitch?: number) => {
        this.physics.setSpawn(x, z, yaw ?? this.physics.state.yaw);
        if (typeof pitch === 'number') this.physics.state.pitch = pitch;
        this.survival.vitals.health = this.survival.vitals.maxHealth;
      },
      giveStarterCampfire: () => {
        const p = this.physics.state.position;
        const yaw = this.physics.state.yaw;
        // Place campfire cleanly 4.4m ahead & angle gently down so full stone firepit + roaring flame sits in lower golden third!
        const fx = p.x - Math.sin(yaw) * 4.4;
        const fz = p.z - Math.cos(yaw) * 4.4;
        const fy = this.terrain.getHeight(fx, fz);
        this.physics.state.pitch = -0.22;
        this.survival.inventory.items.wood = (this.survival.inventory.items.wood || 0) + 4;
        this.survival.inventory.items.stone = (this.survival.inventory.items.stone || 0) + 4;
        this.survival.inventory.items.stick = (this.survival.inventory.items.stick || 0) + 4;
        this.survival.inventory.activePlacement = 'campfire';
        this.survival.placeActiveStructure({ x: fx, y: fy, z: fz }, yaw);
        const arr = this.survival.structures;
        if (arr.length > 0) {
          arr[arr.length - 1].lit = true;
          arr[arr.length - 1].fuel = 1.0;
          this.survival.craftedStructuresCount = Math.max(this.survival.craftedStructuresCount, arr.length);
        }
        this.physics.syncStructureColliders(this.survival.structures);
        this.vfxWildlife.syncStructures(this.survival.structures);
      },
      lightSummitBeacon: () => {
        this.triggerSummitBeaconClimax();
      },
      demoAction: (kind: 'axe_chop' | 'bow_draw' | 'underwater' | 'summit_beacon') => {
        this.debugLockBow = false;
        this.survival.inventory.items.wood = Math.max(this.survival.inventory.items.wood || 0, 10);
        this.survival.inventory.items.stone = Math.max(this.survival.inventory.items.stone || 0, 10);
        this.survival.inventory.items.stick = Math.max(this.survival.inventory.items.stick || 0, 10);
        this.survival.inventory.items.flint = Math.max(this.survival.inventory.items.flint || 0, 10);
        if (kind === 'axe_chop') {
          this.setTimeOfDay(9.4);
          this.setWeather('clear');
          this.survival.tryCraft('axe', this.physics.state.position, 999, false);
          this.survival.equipTool('axe');
          // Stand 2.3m in front of a scenic spruce trunk on the sunlit meadow edge, poised mid-chop with flying wood chips!
          const tree = this.forest.trees.find((t) => t.isChoppable && t.state === 'standing');
          if (tree) {
            // Position 2.4m south-southeast of tree looking slightly right of trunk so trunk frames left & sunlit valley shines right!
            const tx = tree.x + 1.4;
            const tz = tree.z + 1.8;
            const yaw = Math.atan2(-(tree.x - tx), -(tree.z - tz)) + 0.28;
            const ty = this.terrain.getHeight(tx, tz);
            this.physics.setSpawn(tx, tz, yaw);
            this.physics.state.position.y = ty;
            this.physics.state.pitch = -0.05;
            this.fpTools.setEquipped('axe');
            this.fpTools.triggerSwing();
            this.vfxWildlife.spawnWoodChips({ x: tree.x, y: tree.y + 1.25, z: tree.z }, { x: -Math.sin(yaw), y: 0, z: -Math.cos(yaw) }, 20);
          }
        } else if (kind === 'bow_draw') {
          this.debugLockBow = true;
          this.survival.tryCraft('bow', this.physics.state.position, 999, false);
          this.survival.tryCraft('arrows', this.physics.state.position, 999, false);
          this.survival.inventory.items.arrow = Math.max(this.survival.inventory.items.arrow || 0, 8);
          this.survival.equipTool('bow');
          this.survival.inventory.bowDrawAmount = 1.0;
          this.fpTools.setEquipped('bow');
          this.fpTools.setArrowCount(8);
          this.fpTools.setBowDraw(1.0);
          this.hasInteracted = true;
          this.interaction = null;
          this.setTimeOfDay(16.2);
          this.setWeather('clear');
          this.physics.setSpawn(-11, 26, -0.45);
          this.physics.state.pitch = -0.04;
        } else if (kind === 'underwater') {
          this.setTimeOfDay(12.2);
          this.setWeather('clear');
          this.togglePhotoMode(true);
          this.photoMode.fov = 70;
          this.physics.setSpawn(14, 10, 2.35);
          this.physics.state.position.y = WORLD_CONFIG.LAKE_LEVEL - 0.92;
          this.physics.state.swimming = false;
          this.physics.state.wading = false;
          this.physics.state.pitch = 0.16;
          this.fpTools.group.visible = false;
        } else if (kind === 'summit_beacon') {
          this.setTimeOfDay(21.0);
          this.setWeather('clear');
          // Stand SW of the repositioned Summit Beacon brazier (-58.0, -74.0) & banner (-58.4, -72.8) so both sit prominently on the left while the moonlit valley & lake shine across the right!
          this.physics.setSpawn(-61.6, -74.2, -1.62);
          this.physics.state.pitch = -0.04;
          this.survival.vitals.health = 100;
          this.survival.vitals.warmth = 100;
          this.survival.vitals.freezing = false;
          for (const lm of this.landmarks) lm.discovered = true;
          this.triggerSummitBeaconClimax();
        }
      },
      getSnapshot: () => this.buildSnapshot(),
      getMetrics: () => ({ ...this.metrics }),
      capturePNG: () => this.capturePNGDataUrl(),
      getWorldObjects: () => ({
        trees: this.forest.trees.length,
        choppableTrees: this.forest.trees.filter((t) => t.isChoppable).length,
        resources: this.vegetation.resources.length,
        wildlife: this.vfxWildlife.wildlife.length,
        structures: this.survival.structures.length,
        discoveredCount: this.landmarks.filter((l) => l.discovered).length,
        usingPhotoscanned: true,
      }),
      debugDirect: (direct: boolean, fpForce: boolean | null = null, waterForce: boolean | null = null) => {
        this.debugDirectOnly = direct;
        this.debugFpForce = fpForce;
        this.debugWaterForce = waterForce;
      },
      debugToggle: (what: string, val: boolean) => {
        if (what === 'fp') this.fpTools.group.visible = val;
        if (what === 'water') this.water.group.visible = val;
        if (what === 'terrain') this.terrain.group.visible = val;
        if (what === 'veg') this.vegetation.group.visible = val;
        if (what === 'forest') this.forest.group.visible = val;
        if (what === 'vfx') this.vfxWildlife.group.visible = val;
        if (what === 'landmark') this.landmarkProps.group.visible = val;
        if (what === 'sky') this.skyWeather.group.visible = val;
        if (what === 'postMist') (this.postProcess as unknown as { setValleyMistEnabled?: (b: boolean) => void }).setValleyMistEnabled?.(val);
        return { ok: what, val };
      },
      debugRenderDirect: () => {
        this.renderer.setRenderTarget(null);
        this.renderer.render(this.scene, this.camera);
        return 'rendered direct';
      },
      debugProfile: () => {
        const t = () => performance.now();
        const p: Record<string, number> = {};
        const pp = this.physics.state.position;
        let s = t(); this.physics.applyCameraTo(this.camera, this.settings); p.phys = +(t() - s).toFixed(2);
        s = t(); this.skyWeather.update(0.016, this.elapsed, this.atmosphere, pp, this.settings.quality); p.sky = +(t() - s).toFixed(2);
        s = t(); this.landmarkProps.update(0.016, this.elapsed, this.atmosphere, pp); p.landmark = +(t() - s).toFixed(2);
        s = t(); this.terrain.update(0.016, this.elapsed, this.atmosphere, pp); p.terrain = +(t() - s).toFixed(2);
        s = t(); this.forest.update(0.016, this.elapsed, this.atmosphere); p.forest = +(t() - s).toFixed(2);
        s = t(); this.vegetation.update(0.016, this.elapsed, this.atmosphere, pp); p.veg = +(t() - s).toFixed(2);
        s = t(); this.water.update(0.016, this.elapsed, this.atmosphere, this.camera, pp, 0, false, []); p.water = +(t() - s).toFixed(2);
        s = t(); this.vfxWildlife.update(0.016, this.elapsed, this.atmosphere, pp, this.survival.structures, this.settings.quality, {}); p.vfx = +(t() - s).toFixed(2);
        s = t(); this.fpTools.update(0.016, this.elapsed, this.physics.state, this.atmosphere, false); p.fp = +(t() - s).toFixed(2);
        s = t(); this.audio.update(0.016, { playerPos: pp, forward: this.getLookDirection(), atmosphere: this.atmosphere, isMoving: false, isSprinting: false, isSwimming: false, isSheltered: false, lakeDistance: 20, creekDistance: 40, campfires: [], warmth: 90, stamina: 100, health: 100, underwater: false }); p.audio = +(t() - s).toFixed(2);
        return p;
      },
      debugInspect: () => {
        let terrainVis: unknown[] = [];
        this.terrain.group.traverse((o) => {
          const g = (o as THREE.Mesh).geometry;
          if (g && !g.boundingSphere) g.computeBoundingSphere();
          terrainVis.push({ name: o.name, type: o.type, vis: o.visible, pos: o.position.toArray(), scale: o.scale.toArray(), layers: o.layers.mask, bs: g?.boundingSphere ? { c: g.boundingSphere.center.toArray(), r: g.boundingSphere.radius } : null });
        });
        let vegInfo: unknown[] = [];
        this.vegetation.group.traverse((o) => {
          vegInfo.push({ name: o.name, type: o.type, vis: o.visible, count: (o as THREE.InstancedMesh).count, pos: o.position.toArray(), bs: (o as THREE.InstancedMesh).boundingSphere ? { c: (o as THREE.InstancedMesh).boundingSphere!.center.toArray(), r: (o as THREE.InstancedMesh).boundingSphere!.radius } : null });
        });
        let forestInfo: unknown[] = [];
        this.forest.group.traverse((o) => {
          forestInfo.push({ name: o.name, type: o.type, vis: o.visible, count: (o as THREE.InstancedMesh).count, pos: o.position.toArray() });
        });
        return {
          camPos: this.camera.position.toArray(),
          camRot: [this.camera.rotation.x, this.camera.rotation.y, this.camera.rotation.z, this.camera.rotation.order],
          camLayers: this.camera.layers.mask,
          fpVisible: this.fpTools.group.visible,
          terrainVis,
          vegInfo: vegInfo.slice(0, 15),
          forestInfo: forestInfo.slice(0, 15),
        };
      },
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
