import type {
  ActionSoundId,
  AtmosphereState,
  InteractionTarget,
  InventoryState,
  ItemDefinition,
  ItemId,
  LandmarkInfo,
  NotificationMessage,
  PlacedStructure,
  PlayerTransform,
  RecipeDefinition,
  RecipeId,
  ResourceNode,
  StructureType,
  SurvivalVitals,
  ToolSlot,
  TreeInstance,
  Vec3,
  WildlifeEntity,
} from '../types/game';
import { DEFAULT_LANDMARKS, WORLD_CONFIG } from '../types/game';
import type { ITerrainSystem } from '../world/TerrainSystem';
import { ITEM_DEFINITIONS, RECIPE_BY_ID, RECIPE_DEFINITIONS } from './catalog';

export interface PlayerActionInput {
  interactPressed?: boolean;
  primaryPressed?: boolean;
  primaryHeld?: boolean;
  bowDrawHeld?: boolean;
  bowRelease?: boolean;
  placePressed?: boolean;
  cancelPressed?: boolean;
  // Optional aliases
  interact?: boolean;
  primaryAction?: boolean;
}

export interface ActionResult {
  type:
    | 'chop_tree'
    | 'fell_tree'
    | 'collect_resource'
    | 'drink_water'
    | 'open_rust_cache'
    | 'place_structure'
    | 'stoke_fire'
    | 'toggle_fire'
    | 'harvest_wildlife'
    | 'shoot_arrow'
    | 'hit_wildlife'
    | 'eat_item'
    | 'craft'
    | 'landmark_discovered'
    | 'summit_beacon_lit'
    | 'hurt';
  sound?: ActionSoundId;
  volume?: number;
  spatialSound?: ActionSoundId;
  fellPos?: Vec3;
  chopTreeId?: string;
  chopDir?: Vec3;
  collectResourceId?: string;
  harvestWildlifeId?: string;
  rustCacheOpened?: boolean;
  placedStructure?: PlacedStructure;
  discoveryPos?: Vec3;
  // General metadata
  position?: Vec3;
  direction?: Vec3;
  targetId?: string;
  itemId?: ItemId;
  charge?: number;
  damage?: number;
  text?: string;
  subtext?: string;
}

export interface CraftResult {
  success: boolean;
  structureToPlace?: StructureType;
  reason?: string;
}

export interface StructurePreview {
  pos: Vec3;
  rotationY: number;
  valid: boolean;
}

interface PendingTimberDrop {
  treeId: string;
  x: number;
  y: number;
  z: number;
  species: TreeInstance['species'];
  timer: number;
  granted: boolean;
}

interface HeatSource {
  x: number;
  y: number;
  z: number;
  radius: number;
  output: number;
  isFire: boolean;
}

const COOKING_FIRE_RANGE = 5.4;
const CAMPFIRE_BASE_FUEL_SECONDS = 165; // ~2.75 min full burn
const ALTITUDE_LAPSE_C_PER_M = 0.36; // Realistic alpine lapse rate up to Frostspire Summit (y=34)

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function treeSpeciesName(species: TreeInstance['species']): string {
  switch (species) {
    case 'spruce':
      return '高山云杉';
    case 'pine':
      return '欧洲赤松';
    case 'fir':
      return '冷杉';
    case 'snag':
      return '风化枯木';
  }
}

export class SurvivalSystem {
  public vitals: SurvivalVitals;
  public inventory: InventoryState;
  public structures: PlacedStructure[] = [];
  public landmarks: LandmarkInfo[] = [];
  public notifications: NotificationMessage[] = [];
  public daysSurvived = 1;
  public craftedStructuresCount = 0;
  public lastActionPulse: {
    type: 'chop' | 'gather' | 'craft' | 'hit' | 'shoot' | 'ignite' | 'eat';
    t: number;
  } | null = null;
  public rustCacheOpened = false;
  public summitBeaconLit = false;
  public nearestFireDistance = 999;
  public nearestFireLit = false;
  public torchLit = false;

  public readonly recipes: RecipeDefinition[] = RECIPE_DEFINITIONS;
  public readonly itemDefs: Record<ItemId, ItemDefinition> = ITEM_DEFINITIONS;

  private terrain: ITerrainSystem | null = null;
  private notificationSeq = 1;
  private structureSeq = 1;
  private actionCooldown = 0;
  private arrowWarnCooldown = 0;
  private wetnessLevel = 0;
  private simTime = 0;
  private pendingTimberDrops: PendingTimberDrop[] = [];
  private pendingPlacementCosts: Partial<Record<ItemId, number>> | null = null;
  private lastActivePlacement: StructureType | null = null;
  private treeChopHits = new Map<string, number>();
  private lastSummitPos: Vec3 = { x: -64, y: 34, z: -78 };
  private pendingSummitGlowPos: Vec3 | null = null;

  constructor() {
    this.vitals = this.createInitialVitals();
    this.inventory = this.createInitialInventory();
    this.landmarks = DEFAULT_LANDMARKS.map((l) => ({
      ...l,
      position: { ...l.position },
    }));
  }

  public init(terrain: ITerrainSystem, landmarks: LandmarkInfo[]): void {
    this.terrain = terrain;
    this.reset(terrain, landmarks);
  }

  public reset(terrain: ITerrainSystem, landmarks: LandmarkInfo[]): void {
    this.terrain = terrain;
    this.vitals = this.createInitialVitals();
    this.inventory = this.createInitialInventory();
    this.structures = [];
    this.landmarks = landmarks.map((l) => ({
      ...l,
      position: { ...l.position },
      discovered: false,
    }));
    this.notifications = [];
    this.daysSurvived = 1;
    this.craftedStructuresCount = 0;
    this.lastActionPulse = null;
    this.rustCacheOpened = false;
    this.summitBeaconLit = false;
    this.nearestFireDistance = 999;
    this.nearestFireLit = false;
    this.torchLit = false;

    this.actionCooldown = 0;
    this.arrowWarnCooldown = 0;
    this.wetnessLevel = 0;
    this.simTime = 0;
    this.pendingTimberDrops = [];
    this.pendingPlacementCosts = null;
    this.lastActivePlacement = null;
    this.treeChopHits.clear();
    this.pendingSummitGlowPos = null;

    const summit = this.landmarks.find((l) => l.id === 'frostspire_summit');
    if (summit) {
      this.lastSummitPos = { ...summit.position };
    }
  }

  public notify(
    text: string,
    kind: 'info' | 'success' | 'warning' | 'discovery' = 'info',
    subtext?: string
  ): void {
    const msg: NotificationMessage = {
      id: this.notificationSeq++,
      text,
      subtext,
      kind,
      timestamp: this.simTime,
    };
    this.notifications.push(msg);
    if (this.notifications.length > 5) {
      this.notifications.shift();
    }
  }

  public equipTool(slot: ToolSlot): boolean {
    if (slot !== 'hands') {
      const itemId = slot as ItemId;
      if ((this.inventory.items[itemId] || 0) <= 0) {
        const def = ITEM_DEFINITIONS[itemId];
        this.notify(`尚未持有${def ? def.name : '该工具'}`, 'warning', '打开制作界面 [Tab] 进行制作');
        return false;
      }
    }
    this.inventory.equippedTool = slot;
    this.torchLit = slot === 'torch' && (this.inventory.items.torch || 0) > 0;
    this.inventory.bowDrawAmount = 0;
    return true;
  }

  public canCraft(
    recipeId: RecipeId,
    nearestFireDist: number,
    nearestFireLit: boolean
  ): boolean {
    return this.getCraftBlockReason(recipeId, nearestFireDist, nearestFireLit) === null;
  }

  public getCraftBlockReason(
    recipeId: RecipeId,
    nearestFireDist: number,
    nearestFireLit: boolean
  ): string | null {
    const recipe = RECIPE_BY_ID[recipeId];
    if (!recipe) return '未知配方';

    if (recipeId === 'boiled_water' && (this.inventory.items.canteen || 0) <= 0) {
      return '需要先制作水壶';
    }

    if (recipe.requiresNearbyFire) {
      const nearFire =
        nearestFireLit && nearestFireDist <= COOKING_FIRE_RANGE
          ? true
          : this.nearestFireLit && this.nearestFireDistance <= COOKING_FIRE_RANGE;
      if (!nearFire) {
        return '需在燃烧的营火附近';
      }
    }

    for (const [itemKey, needed] of Object.entries(recipe.costs) as Array<[ItemId, number]>) {
      if ((this.inventory.items[itemKey] || 0) < needed) {
        const def = ITEM_DEFINITIONS[itemKey];
        return `缺少${def ? def.name : itemKey} (${needed})`;
      }
    }

    return null;
  }

  public tryCraft(
    recipeId: RecipeId,
    playerPos: Vec3,
    nearestFireDist: number,
    nearestFireLit: boolean
  ): CraftResult {
    const recipe = RECIPE_BY_ID[recipeId];
    if (!recipe) {
      return { success: false, reason: '未知配方' };
    }

    const blockReason = this.getCraftBlockReason(recipeId, nearestFireDist, nearestFireLit);
    if (blockReason) {
      this.notify(`无法制作「${recipe.name}」`, 'warning', blockReason);
      return { success: false, reason: blockReason };
    }

    // Deduct costs
    const paidCosts: Partial<Record<ItemId, number>> = {};
    for (const [itemKey, needed] of Object.entries(recipe.costs) as Array<[ItemId, number]>) {
      this.inventory.items[itemKey] = Math.max(0, (this.inventory.items[itemKey] || 0) - needed);
      paidCosts[itemKey] = needed;
    }

    this.lastActionPulse = { type: 'craft', t: 1 };

    if (recipe.createsStructure) {
      // Refund any previously queued unplaced structure before switching
      if (this.pendingPlacementCosts) {
        this.refundCosts(this.pendingPlacementCosts);
      }
      this.pendingPlacementCosts = paidCosts;
      this.inventory.activePlacement = recipe.createsStructure;
      this.lastActivePlacement = recipe.createsStructure;
      this.notify(
        `已备妥「${recipe.name}」`,
        'success',
        '返回世界后左键放置于平坦地面 · [Q] 取消并退还材料'
      );
      return { success: true, structureToPlace: recipe.createsStructure };
    }

    if (recipe.outputItem) {
      const qty = recipe.outputCount ?? 1;
      this.inventory.items[recipe.outputItem] = (this.inventory.items[recipe.outputItem] || 0) + qty;

      if (recipeId === 'axe' && this.inventory.equippedTool === 'hands') {
        this.inventory.equippedTool = 'axe';
      } else if (recipeId === 'herb_poultice') {
        // Immediate restorative poultice effect
        this.vitals.health = clamp(this.vitals.health + 30, 0, this.vitals.maxHealth);
        this.vitals.warmth = clamp(this.vitals.warmth + 14, 0, this.vitals.maxWarmth);
        this.vitals.stamina = clamp(this.vitals.stamina + 15, 0, this.vitals.maxStamina);
        this.wetnessLevel = Math.max(0, this.wetnessLevel - 0.25);
        this.vitals.isWet = this.wetnessLevel > 0.22;
        this.notify('已调制并敷用「草药敷剂」', 'success', '生命 +30 · 体温 +14 · 寒意渐退');
        return { success: true };
      } else {
        const outDef = ITEM_DEFINITIONS[recipe.outputItem];
        const outName = outDef ? outDef.name : recipe.outputItem;
        const firePosHint = playerPos ? undefined : undefined;
        void firePosHint;
        this.notify(
          `制作完成：${recipe.name}`,
          'success',
          `获得 ${outName} ×${qty}`
        );
      }
    }

    return { success: true };
  }

  public cancelPlacement(): void {
    if (this.pendingPlacementCosts) {
      this.refundCosts(this.pendingPlacementCosts);
      this.pendingPlacementCosts = null;
    }
    this.inventory.activePlacement = null;
    this.lastActivePlacement = null;
    this.notify('已取消建造', 'info', '材料已退回背包');
  }

  public getStructurePreviewPos(
    playerPos: Vec3,
    lookDir: Vec3,
    terrain: ITerrainSystem
  ): StructurePreview {
    const placing = this.inventory.activePlacement ?? 'campfire';
    const hLen = Math.hypot(lookDir.x, lookDir.z);
    const fx = hLen > 1e-4 ? lookDir.x / hLen : -Math.sin(0);
    const fz = hLen > 1e-4 ? lookDir.z / hLen : -Math.cos(0);
    const placeDist = placing === 'shelter' ? 3.4 : 2.6;

    let px = playerPos.x + fx * placeDist;
    let pz = playerPos.z + fz * placeDist;
    const groundY = terrain.getHeight(px, pz);
    px = clamp(px, -(WORLD_CONFIG.HALF_SIZE - 6), WORLD_CONFIG.HALF_SIZE - 6);
    pz = clamp(pz, -(WORLD_CONFIG.HALF_SIZE - 6), WORLD_CONFIG.HALF_SIZE - 6);
    const py = terrain.getHeight(px, pz);

    let rotationY: number;
    if (placing === 'shelter') {
      // Face open front of A-frame shelter toward player
      rotationY = Math.atan2(playerPos.x - px, playerPos.z - pz);
    } else {
      rotationY = Math.atan2(fx, fz);
    }

    const valid = this.isValidStructurePlacement(
      { x: px, y: Number.isFinite(py) ? py : groundY, z: pz },
      placing,
      playerPos,
      terrain
    );

    return {
      pos: { x: px, y: Number.isFinite(py) ? py : groundY, z: pz },
      rotationY,
      valid,
    };
  }

  public isValidStructurePlacement(
    pos: Vec3,
    type: StructureType,
    playerPos: Vec3,
    terrain: ITerrainSystem
  ): boolean {
    if (!terrain.isInsideBounds(pos.x, pos.z)) return false;

    const groundY = terrain.getHeight(pos.x, pos.z);
    const waterLevel = terrain.getWaterLevelAt(pos.x, pos.z);
    const waterDepth = terrain.getWaterDepth(pos.x, pos.z);
    if (waterDepth > 0.14 || (Number.isFinite(waterLevel) && waterLevel > -50 && groundY < waterLevel + 0.12)) {
      return false;
    }

    const norm = terrain.getNormal(pos.x, pos.z);
    const slopeAngle = Math.acos(clamp(norm.y, -1, 1));
    if (slopeAngle > 0.58) {
      return false;
    }

    // Keep safe distance from player
    const playerDist = Math.hypot(pos.x - playerPos.x, pos.z - playerPos.z);
    if (playerDist < 1.3) return false;

    // Avoid overlapping existing structures
    const minSep = type === 'shelter' ? 2.8 : type === 'campfire' ? 1.8 : 1.5;
    for (const s of this.structures) {
      const d = Math.hypot(pos.x - s.x, pos.z - s.z);
      const req = s.type === 'shelter' || type === 'shelter' ? Math.max(minSep, 2.4) : minSep;
      if (d < req) return false;
    }

    return true;
  }

  public placeActiveStructure(pos: Vec3, rotY: number): PlacedStructure | null {
    const type = this.inventory.activePlacement;
    if (!type) return null;

    const snappedY = this.terrain ? this.terrain.getHeight(pos.x, pos.z) : pos.y;
    const id = `struct_${type}_${this.structureSeq++}`;

    let fuel = 0;
    let lit = false;
    let warmthRadius = 0;
    let heatOutput = 0;

    if (type === 'campfire') {
      fuel = 0.9;
      lit = true;
      warmthRadius = 7.2;
      heatOutput = 0.92;
      this.lastActionPulse = { type: 'ignite', t: 1 };
    } else if (type === 'shelter') {
      fuel = 0;
      lit = false;
      warmthRadius = 3.4;
      heatOutput = 0.4;
      this.lastActionPulse = { type: 'craft', t: 1 };
    } else if (type === 'cairn') {
      fuel = 0;
      lit = false;
      warmthRadius = 0;
      heatOutput = 0;
      this.lastActionPulse = { type: 'craft', t: 1 };
    }

    const structure: PlacedStructure = {
      id,
      type,
      x: pos.x,
      y: Number.isFinite(snappedY) ? snappedY : pos.y,
      z: pos.z,
      rotationY: rotY,
      fuel,
      lit,
      warmthRadius,
      heatOutput,
    };

    this.structures.push(structure);
    this.craftedStructuresCount += 1;
    this.inventory.activePlacement = null;
    this.lastActivePlacement = null;
    this.pendingPlacementCosts = null;

    if (type === 'campfire') {
      this.notify('营火已点燃', 'success', '靠近可取暖烘干、烤肉与煮沸净水 · [E] 添柴');
      this.checkSummitSignalFire(structure.x, structure.y, structure.z);
    } else if (type === 'shelter') {
      this.notify('木棚庇护所已建成', 'success', '步入棚内可挡风遮雨并反射营火热量');
    } else if (type === 'cairn') {
      this.notify('石垒路标已筑立', 'success', '雾岭山谷又多了一处归途印记');
    }

    return structure;
  }

  public stokeCampfire(id: string): boolean {
    const s = this.structures.find((st) => st.id === id && st.type === 'campfire');
    if (!s) return false;

    let addedFuel = 0;
    if ((this.inventory.items.wood || 0) >= 1) {
      this.inventory.items.wood -= 1;
      addedFuel = 0.38;
    } else if ((this.inventory.items.stick || 0) >= 2) {
      this.inventory.items.stick -= 2;
      addedFuel = 0.26;
    } else if ((this.inventory.items.stick || 0) >= 1) {
      this.inventory.items.stick -= 1;
      addedFuel = 0.14;
    } else {
      this.notify('缺少燃料', 'warning', '砍伐树木获取原木，或拾取枯枝');
      return false;
    }

    s.fuel = clamp(s.fuel + addedFuel, 0, 1);
    s.lit = true;
    s.heatOutput = Math.min(1, s.fuel * 1.45);
    this.lastActionPulse = { type: 'ignite', t: 1 };
    this.notify('已为营火添柴', 'success', `燃料充足度 ${Math.round(s.fuel * 100)}%`);
    this.checkSummitSignalFire(s.x, s.y, s.z);
    return true;
  }

  public toggleCampfire(id: string): boolean {
    const s = this.structures.find((st) => st.id === id && st.type === 'campfire');
    if (!s) return false;

    if (s.lit) {
      s.lit = false;
      s.heatOutput = 0;
      this.notify('已压灭营火', 'info', '再次按 [E] 可击石复燃');
      return true;
    } else {
      if (s.fuel <= 0.04) {
        this.notify('营火已无余薪', 'warning', '添加原木或枯枝后方可重新点燃');
        return false;
      }
      s.lit = true;
      s.heatOutput = Math.min(1, s.fuel * 1.45);
      this.lastActionPulse = { type: 'ignite', t: 1 };
      this.notify('燧石迸发火星 · 营火重新燃起', 'success', '温暖扑面而来');
      this.checkSummitSignalFire(s.x, s.y, s.z);
      return true;
    }
  }

  public consumeItem(itemId: ItemId): boolean {
    const count = this.inventory.items[itemId] || 0;
    if (count <= 0) return false;

    const def = ITEM_DEFINITIONS[itemId];
    if (!def || !def.edible) return false;

    if (itemId === 'canteen') {
      // Drinking from canteen sips water without destroying the canteen
      const canteenThirst = def.edible.thirst ?? 32;
      this.vitals.thirst = clamp(this.vitals.thirst + canteenThirst, 0, 100);
      this.lastActionPulse = { type: 'eat', t: 1 };
      this.notify('用水壶饮水', 'success', `水分 +${Math.round(canteenThirst)}`);
      return true;
    }

    this.inventory.items[itemId] = count - 1;
    const e = def.edible;
    if (e.hunger) this.vitals.hunger = clamp(this.vitals.hunger + e.hunger, 0, 100);
    if (e.thirst) this.vitals.thirst = clamp(this.vitals.thirst + e.thirst, 0, 100);
    if (e.health) this.vitals.health = clamp(this.vitals.health + e.health, 0, this.vitals.maxHealth);
    if (e.warmth) this.vitals.warmth = clamp(this.vitals.warmth + e.warmth, 0, this.vitals.maxWarmth);

    this.lastActionPulse = { type: 'eat', t: 1 };

    if (itemId === 'raw_meat' || itemId === 'raw_fish') {
      this.notify(`生食了${def.name}`, 'warning', '生冷未熟导致轻微不适 · 建议在营火旁烤制');
    } else if (itemId === 'boiled_water') {
      this.notify('饮下煮沸净水', 'success', '水分 +48 · 生命 +6 · 体温 +6');
    } else if (itemId === 'cooked_meat' || itemId === 'cooked_fish') {
      this.notify(`享用了${def.name}`, 'success', `饱食 +${e.hunger} · 生命 +${e.health} · 体温 +${e.warmth}`);
    } else if (itemId === 'herb') {
      this.notify('敷用了雾岭草药', 'success', `生命 +${e.health} · 体温 +${e.warmth}`);
    } else {
      this.notify(`食用了${def.name}`, 'success', '饥渴与状态得到恢复');
    }
    return true;
  }

  public drinkFromWater(): boolean {
    const hasCanteen =
      this.inventory.equippedTool === 'canteen' && (this.inventory.items.canteen || 0) > 0;

    if (hasCanteen) {
      this.vitals.thirst = clamp(this.vitals.thirst + 38, 0, 100);
      this.vitals.perceivedTempC -= 1.5;
      this.notify('掬饮镜水冰湖', 'success', '水分 +38 · 湖水清冽甘甜');
    } else {
      this.vitals.thirst = clamp(this.vitals.thirst + 28, 0, 100);
      this.vitals.warmth = clamp(this.vitals.warmth - 2.5, 0, 100);
      this.notify('饮下冰冷湖水', 'info', '水分 +28 · 湖水冰冷，煮沸后更温润安全');
    }

    this.lastActionPulse = { type: 'eat', t: 1 };
    return true;
  }

  public openRustCache(rustCachePos: Vec3): boolean {
    if (this.rustCacheOpened) return false;
    this.rustCacheOpened = true;

    this.inventory.items.arrow = (this.inventory.items.arrow || 0) + 6;
    this.inventory.items.flint = (this.inventory.items.flint || 0) + 3;
    this.inventory.items.boiled_water = (this.inventory.items.boiled_water || 0) + 2;
    this.inventory.items.cooked_fish = (this.inventory.items.cooked_fish || 0) + 1;
    this.inventory.items.wood = (this.inventory.items.wood || 0) + 2;
    this.inventory.items.stick = (this.inventory.items.stick || 0) + 3;
    this.inventory.items.stone = (this.inventory.items.stone || 0) + 2;
    this.inventory.items.herb = (this.inventory.items.herb || 0) + 2;
    if ((this.inventory.items.axe || 0) === 0) {
      this.inventory.items.axe = 1;
    }

    this.lastActionPulse = { type: 'gather', t: 1 };
    this.notify(
      '已撬开测绘营地锈蚀补给箱',
      'discovery',
      '搜获：燧石×3 · 箭矢×6 · 煮沸净水×2 · 烤湖鱼×1 · 原木×2 · 草药×2'
    );
    void rustCachePos;
    return true;
  }

  public updateInteractionTarget(
    playerPos: Vec3,
    lookDir: Vec3,
    trees: TreeInstance[],
    resources: ResourceNode[],
    wildlife: WildlifeEntity[],
    rustCachePos: Vec3,
    terrain: ITerrainSystem
  ): InteractionTarget | null {
    const look = this.normalize(lookDir);
    let bestTarget: InteractionTarget | null = null;
    let bestScore = -Infinity;

    const consider = (target: InteractionTarget, coneDot: number, maxReach: number, priorityBonus: number) => {
      if (target.distance > maxReach) return;
      const minDot = target.distance < 1.45 ? 0.18 : 0.56;
      if (coneDot < minDot) return;
      // Score favors close, centered, high-priority interactive targets
      const score = coneDot * 3.2 - target.distance * 0.42 + priorityBonus;
      if (score > bestScore) {
        bestScore = score;
        bestTarget = target;
      }
    };

    // 1. Surveyor Camp Rust Cache (high priority!)
    if (!this.rustCacheOpened) {
      const dx = rustCachePos.x - playerPos.x;
      const dy = rustCachePos.y + 0.45 - (playerPos.y + 1.45);
      const dz = rustCachePos.z - playerPos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist <= 3.6) {
        const dot = this.dotDir(dx, dy, dz, look);
        consider(
          {
            type: 'rust_cache',
            id: 'rust_cache',
            label: '测绘员锈蚀补给箱',
            sublabel: 'Abandoned Surveyor Supply Crate',
            actionHint: '[E] 撬开补给箱',
            distance: dist,
          },
          dot,
          3.6,
          0.9
        );
      }
    }

    // 2. Harvestable downed deer wildlife
    for (const w of wildlife) {
      if (w.species !== 'deer' || w.harvested) continue;
      if (w.state !== 'dead') continue;
      const dx = w.x - playerPos.x;
      const dy = w.y + 0.6 - (playerPos.y + 1.45);
      const dz = w.z - playerPos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist <= 3.4) {
        const dot = this.dotDir(dx, dy, dz, look);
        consider(
          {
            type: 'wildlife',
            id: w.id,
            label: '林鹿猎物',
            sublabel: '可剥取生鹿肉×3 与草药×1',
            actionHint: '[E] 处理猎物',
            distance: dist,
          },
          dot,
          3.4,
          0.8
        );
      }
    }

    // 3. Placed structures (campfires, shelters, cairns)
    for (const s of this.structures) {
      const dx = s.x - playerPos.x;
      const dy = s.y + 0.5 - (playerPos.y + 1.45);
      const dz = s.z - playerPos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > 3.5) continue;
      const dot = this.dotDir(dx, dy, dz, look);

      if (s.type === 'campfire') {
        const fuelPct = Math.round(s.fuel * 100);
        const label = s.lit ? '燃烧的营火' : '熄灭的营火堆';
        const sublabel = s.lit ? `燃料 ${fuelPct}% · 温暖宜人` : `余薪 ${fuelPct}% · 未点燃`;
        const actionHint = s.lit ? '[E] 添柴 (+燃料)' : '[E] 击石点燃营火';
        const secondaryHint = s.lit ? '[F] 熄灭营火' : undefined;
        consider(
          {
            type: 'structure',
            id: s.id,
            label,
            sublabel,
            actionHint,
            secondaryHint,
            progress: s.fuel,
            distance: dist,
          },
          dot,
          3.5,
          0.75
        );
      } else if (s.type === 'shelter') {
        const inside = this.isInsideShelterVolume(playerPos, s);
        consider(
          {
            type: 'structure',
            id: s.id,
            label: '木棚庇护所',
            sublabel: inside ? '正处庇护所内 · 已阻挡山风' : '步入棚内可避风遮雨与聚热',
            actionHint: inside ? '[E] 短暂歇息 (恢复体温)' : '从正面步入木棚避风',
            distance: dist,
          },
          dot,
          3.4,
          0.35
        );
      } else if (s.type === 'cairn') {
        consider(
          {
            type: 'structure',
            id: s.id,
            label: '石垒路标',
            sublabel: '你亲手垒砌的山径印记',
            actionHint: '[E] 铭记方位',
            distance: dist,
          },
          dot,
          3.2,
          0.3
        );
      }
    }

    // 4. Forageable wilderness resources (branches, stones, berry bushes, mushrooms, herbs, driftwood)
    for (const r of resources) {
      if (r.collected || r.kind === 'rust_cache') continue;
      const dx = r.x - playerPos.x;
      const dy = r.y + 0.32 - (playerPos.y + 1.45);
      const dz = r.z - playerPos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > 3.1) continue;
      const dot = this.dotDir(dx, dy, dz, look);
      const info = this.describeResourceNode(r);
      consider(
        {
          type: 'resource',
          id: r.id,
          label: info.label,
          sublabel: info.sublabel,
          actionHint: info.hint,
          distance: dist,
        },
        dot,
        3.1,
        0.55
      );
    }

    // 5. Choppable standing trees (show prompt when close & aiming at trunk)
    const hasAxe =
      this.inventory.equippedTool === 'axe' && (this.inventory.items.axe || 0) > 0;
    for (const t of trees) {
      if (t.state !== 'standing' || t.health <= 0.001 || !t.isChoppable) continue;
      const dx = t.x - playerPos.x;
      const dy = t.y + 1.35 - (playerPos.y + 1.45);
      const dz = t.z - playerPos.z;
      const dist = Math.hypot(dx, dz);
      if (dist > (hasAxe ? 3.5 : 2.4)) continue;
      const dot = this.dotDir(dx, dy, dz, look);
      const hitsDone = this.treeChopHits.get(t.id) || 0;
      const hitsLeft = Math.max(1, 3 - hitsDone);
      consider(
        {
          type: 'tree',
          id: t.id,
          label: treeSpeciesName(t.species),
          sublabel: hasAxe
            ? `坚韧树干 · 还需 ${hitsLeft} 斧放倒`
            : (this.inventory.items.axe || 0) > 0
              ? '可装备石斧砍伐'
              : '制作石斧后可砍伐取木',
          actionHint: hasAxe
            ? `[左键] 砍伐 (还需 ${hitsLeft}/3)`
            : (this.inventory.items.axe || 0) > 0
              ? '[按 2 装备石斧]'
              : '[Tab] 制作石斧',
          progress: clamp(t.health / Math.max(1, t.maxHealth), 0, 1),
          distance: dist,
        },
        dot,
        hasAxe ? 3.5 : 2.4,
        hasAxe ? 0.45 : 0.05
      );
    }

    const activeTerrain = terrain ?? this.terrain;
    if (!activeTerrain) return null;

    // 6. Drinking water from Mirrorwater Tarn / mountain creek
    const groundY = activeTerrain.getHeight(playerPos.x, playerPos.z);
    const waterLevel = activeTerrain.getWaterLevelAt(playerPos.x, playerPos.z);
    const waterDepth = activeTerrain.getWaterDepth(playerPos.x, playerPos.z);
    const nearWater =
      waterDepth > 0.06 ||
      (Number.isFinite(waterLevel) && waterLevel > -50 && playerPos.y - waterLevel < 1.85) ||
      activeTerrain.getLakeDistance(playerPos.x, playerPos.z) < 3.2;

    if (nearWater) {
      // Check point slightly ahead along shoreline/water
      const checkX = playerPos.x + look.x * 1.8;
      const checkZ = playerPos.z + look.z * 1.8;
      const aheadDepth = activeTerrain.getWaterDepth(checkX, checkZ);
      const aheadLvl = activeTerrain.getWaterLevelAt(checkX, checkZ);
      const aheadGround = activeTerrain.getHeight(checkX, checkZ);
      const facingWater =
        aheadDepth > 0.05 ||
        (Number.isFinite(aheadLvl) && aheadLvl > -50 && aheadGround < aheadLvl + 0.25) ||
        waterDepth > 0.12 ||
        look.y < -0.15;

      if (facingWater) {
        const hasCanteen =
          this.inventory.equippedTool === 'canteen' && (this.inventory.items.canteen || 0) > 0;
        const distToSurface = Math.max(
          1.0,
          Math.hypot(checkX - playerPos.x, Math.max(0, playerPos.y + 1.35 - WORLD_CONFIG.LAKE_LEVEL), checkZ - playerPos.z)
        );
        consider(
          {
            type: 'water',
            id: 'lake_water',
            label: '镜水冰湖',
            sublabel: '冰川融水 · 清澈冰冷',
            actionHint: hasCanteen ? '[E / 左键] 用水壶饮水' : '[E] 掬水饮用',
            distance: distToSurface,
          },
          Math.max(0.75, look.y < 0 ? 0.92 : 0.78),
          3.6,
          0.15
        );
      }
    }

    void groundY;
    return bestTarget;
  }

  public update(
    dt: number,
    elapsed: number,
    atmo: AtmosphereState,
    player: PlayerTransform,
    input: PlayerActionInput,
    trees: TreeInstance[],
    resources: ResourceNode[],
    wildlife: WildlifeEntity[],
    rustCachePos: Vec3,
    lookDir: Vec3
  ): ActionResult[] {
    const clampedDt = clamp(dt, 0.001, 0.05);
    this.simTime += clampedDt;
    const results: ActionResult[] = [];

    if (this.actionCooldown > 0) this.actionCooldown = Math.max(0, this.actionCooldown - clampedDt);
    if (this.arrowWarnCooldown > 0) this.arrowWarnCooldown = Math.max(0, this.arrowWarnCooldown - clampedDt);

    // Decay action pulse smoothly
    if (this.lastActionPulse) {
      this.lastActionPulse.t = Math.max(0, this.lastActionPulse.t - clampedDt * 2.1);
      if (this.lastActionPulse.t <= 0.001) {
        this.lastActionPulse = null;
      }
    }

    // Expire old notifications after 8s
    while (this.notifications.length > 0 && this.simTime - this.notifications[0].timestamp > 8.0) {
      this.notifications.shift();
    }

    // Refund placement costs if caller cleared inventory.activePlacement externally (e.g. Q / Esc)
    if (this.lastActivePlacement !== null && this.inventory.activePlacement === null) {
      if (this.pendingPlacementCosts) {
        this.refundCosts(this.pendingPlacementCosts);
        this.pendingPlacementCosts = null;
        this.notify('已取消建造，材料已退回背包', 'info');
      }
      this.lastActivePlacement = null;
    } else if (this.inventory.activePlacement !== this.lastActivePlacement) {
      this.lastActivePlacement = this.inventory.activePlacement;
    }

    // Day counter sync
    this.daysSurvived = Math.max(1, atmo.dayCount);

    // Torch state sync
    this.torchLit =
      this.inventory.equippedTool === 'torch' && (this.inventory.items.torch || 0) > 0;

    // Update campfire fuel & find nearest campfire
    this.updateCampfires(clampedDt, player.position);

    // Complete timber drops when felled trees settle or timer finishes
    this.updatePendingTimberDrops(clampedDt, trees, results);

    // Respawn gathered natural resources slowly across days
    for (const r of resources) {
      if (r.collected && r.kind !== 'rust_cache') {
        r.respawnTimer -= clampedDt;
        if (r.respawnTimer <= 0) {
          r.collected = false;
          r.respawnTimer = 0;
          r.amount = Math.max(1, r.amount);
        }
      }
    }

    // Emit pending Frostspire Summit discovery glow if beacon was just lit/stoked
    if (this.pendingSummitGlowPos) {
      const glowPos = this.pendingSummitGlowPos;
      this.pendingSummitGlowPos = null;
      results.push({
        type: 'summit_beacon_lit',
        discoveryPos: { ...glowPos },
        sound: 'discovery',
        position: { ...glowPos },
      });
    }

    // Realistic alpine wilderness thermodynamics & survival vitals
    this.updateThermodynamicsAndVitals(clampedDt, elapsed, atmo, player, input);

    // Landmark discovery check (all 5 landmarks!)
    this.checkLandmarkDiscoveries(elapsed, player.position, results);

    // Handle explicit player actions (placement, cancel, chop, forage, drink, harvest, stoke, bow ammo)
    this.handlePlayerActions(input, player, lookDir, trees, resources, wildlife, rustCachePos, results);

    return results;
  }

  public applyArrowHits(
    arrows: Array<{ id: string; pos: Vec3; vel: Vec3; life: number; active: boolean; prevPos?: Vec3; stuck?: boolean }>,
    wildlife: WildlifeEntity[]
  ): ActionResult[] {
    const results: ActionResult[] = [];

    for (const arrow of arrows) {
      if (!arrow.active || arrow.stuck) continue;
      const speed = Math.hypot(arrow.vel.x, arrow.vel.y, arrow.vel.z);
      if (speed < 3.5) continue;

      const x1 = arrow.pos.x;
      const y1 = arrow.pos.y;
      const z1 = arrow.pos.z;
      const x0 = arrow.prevPos ? arrow.prevPos.x : x1 - arrow.vel.x * 0.03;
      const y0 = arrow.prevPos ? arrow.prevPos.y : y1 - arrow.vel.y * 0.03;
      const z0 = arrow.prevPos ? arrow.prevPos.z : z1 - arrow.vel.z * 0.03;

      for (const w of wildlife) {
        if (w.state === 'dead' || w.state === 'harvested' || w.harvested) continue;
        if (w.species === 'bird') continue;

        const targetY = w.species === 'deer' ? w.y + 1.05 : w.y;
        const hitRadius = w.species === 'deer' ? 0.96 : 0.58;

        const distSq = this.segmentPointDistSq(x0, y0, z0, x1, y1, z1, w.x, targetY, w.z);
        if (distSq <= hitRadius * hitRadius) {
          const dmg = clamp(Math.round(speed * 2.15), 34, 96);
          w.health = Math.max(0, w.health - dmg);
          this.lastActionPulse = { type: 'hit', t: 1 };

          if (w.health <= 0) {
            w.state = 'dead';
            w.velocityX = 0;
            w.velocityZ = 0;
            if (w.species === 'fish') {
              w.harvested = true;
              w.state = 'harvested';
              this.inventory.items.raw_fish = (this.inventory.items.raw_fish || 0) + 1;
              this.notify('猎获冰湖游鱼', 'success', '获得鲜湖鱼×1 · 可在营火旁烤制烤湖鱼');
              results.push({
                type: 'harvest_wildlife',
                sound: 'splash',
                harvestWildlifeId: w.id,
                position: { x: w.x, y: w.y, z: w.z },
                damage: dmg,
              });
            } else {
              this.notify('成功猎获林鹿！', 'success', '靠近猎物按 [E] 可剥取新鲜生鹿肉');
              results.push({
                type: 'hit_wildlife',
                sound: 'arrow_hit',
                harvestWildlifeId: w.id,
                targetId: w.id,
                position: { x: w.x, y: targetY, z: w.z },
                damage: dmg,
              });
            }
          } else {
            w.state = 'fleeing';
            results.push({
              type: 'hit_wildlife',
              sound: 'arrow_hit',
              targetId: w.id,
              position: { x: w.x, y: targetY, z: w.z },
              damage: dmg,
            });
          }

          // Embed/deactivate arrow after impact
          arrow.vel.x = 0;
          arrow.vel.y = 0;
          arrow.vel.z = 0;
          arrow.life = Math.min(arrow.life, 0.1);
          break;
        }
      }
    }

    return results;
  }

  private createInitialVitals(): SurvivalVitals {
    return {
      health: 100,
      maxHealth: 100,
      stamina: 100,
      maxStamina: 100,
      warmth: 86,
      maxWarmth: 100,
      ambientTempC: 11.5,
      perceivedTempC: 11.5,
      isWarmingByFire: false,
      isSheltered: false,
      isWet: false,
      isUnderwater: false,
      breath: 100,
      hunger: 84,
      thirst: 86,
      heartRate: 66,
      exhausted: false,
      freezing: false,
    };
  }

  private createInitialInventory(): InventoryState {
    const items = {} as Record<ItemId, number>;
    for (const id of Object.keys(ITEM_DEFINITIONS) as ItemId[]) {
      items[id] = 0;
    }
    // Well-balanced wilderness expedition starter pack: immediate agency to craft stone axe & campfire!
    items.wood = 1;
    items.stick = 3;
    items.stone = 2;
    items.flint = 2;
    items.berry = 2;
    items.herb = 1;
    items.bow = 1;
    items.arrow = 4;
    items.canteen = 1;
    items.boiled_water = 1;

    return {
      items,
      equippedTool: 'hands',
      bowDrawAmount: 0,
      activePlacement: null,
    };
  }

  private refundCosts(costs: Partial<Record<ItemId, number>>): void {
    for (const [key, qty] of Object.entries(costs) as Array<[ItemId, number]>) {
      this.inventory.items[key] = (this.inventory.items[key] || 0) + qty;
    }
  }

  private updateCampfires(dt: number, playerPos: Vec3): void {
    let bestDist = 999;
    let bestLit = false;

    for (const s of this.structures) {
      if (s.type !== 'campfire') continue;
      if (s.lit) {
        s.fuel = Math.max(0, s.fuel - dt / CAMPFIRE_BASE_FUEL_SECONDS);
        if (s.fuel <= 0) {
          s.lit = false;
          s.heatOutput = 0;
          this.notify('一处营火已燃尽化为灰烬', 'warning', '靠近后按 [E] 添加原木或枯枝重燃');
        } else {
          const flicker = 0.9 + 0.1 * Math.sin(this.simTime * 12.3 + s.x * 0.7);
          s.heatOutput = clamp(s.fuel * 1.45, 0, 1) * flicker;
        }
      } else {
        s.heatOutput = 0;
      }

      const d = Math.hypot(s.x - playerPos.x, s.y - playerPos.y, s.z - playerPos.z);
      if (d < bestDist) {
        bestDist = d;
        bestLit = s.lit;
      }
    }

    // Also consider Frostspire Summit Beacon once lit
    if (this.summitBeaconLit) {
      const sp = this.lastSummitPos;
      const d = Math.hypot(sp.x - playerPos.x, sp.y - playerPos.y, sp.z - playerPos.z);
      if (d < bestDist) {
        bestDist = d;
        bestLit = true;
      }
    }

    this.nearestFireDistance = bestDist;
    this.nearestFireLit = bestLit;
  }

  private updatePendingTimberDrops(
    dt: number,
    trees: TreeInstance[],
    results: ActionResult[]
  ): void {
    for (let i = this.pendingTimberDrops.length - 1; i >= 0; i--) {
      const drop = this.pendingTimberDrops[i];
      if (drop.granted) {
        this.pendingTimberDrops.splice(i, 1);
        continue;
      }
      drop.timer -= dt;
      const tree = trees.find((t) => t.id === drop.treeId);
      // If no external ForestSystem transitioned the tree to 'falling' on the previous frame, transition it now
      if (tree && tree.state === 'standing' && tree.health <= 0.001) {
        tree.state = 'falling';
        tree.fallProgress = 0;
      }
      const finishedFalling = !tree || tree.state === 'felled';
      if (drop.timer <= 0 || finishedFalling) {
        drop.granted = true;
        const woodYield = drop.species === 'snag' ? 2 : 3;
        const stickYield = drop.species === 'snag' ? 3 : 2;
        this.inventory.items.wood = (this.inventory.items.wood || 0) + woodYield;
        this.inventory.items.stick = (this.inventory.items.stick || 0) + stickYield;
        this.notify(
          '伐木收获',
          'success',
          `获得原木×${woodYield} · 枯枝×${stickYield}`
        );
        results.push({
          type: 'fell_tree',
          targetId: drop.treeId,
          position: { x: drop.x, y: drop.y, z: drop.z },
          itemId: 'wood',
          text: `原木×${woodYield} 枯枝×${stickYield}`,
        });
        this.pendingTimberDrops.splice(i, 1);
      }
    }
  }

  private updateThermodynamicsAndVitals(
    dt: number,
    elapsed: number,
    atmo: AtmosphereState,
    player: PlayerTransform,
    input: PlayerActionInput
  ): void {
    const v = this.vitals;
    const pos = player.position;

    // 1. Ambient temperature: diurnal valley cycle + altitude lapse rate
    const dayCycle = Math.cos(((atmo.timeOfDay - 3.2) / 24) * Math.PI * 2);
    // Peaks around 15:12 (~+12.5C) and bottoms around 03:12 (~-6.5C) at lake level
    let ambientC = 3.0 + dayCycle * 9.5;
    if (atmo.isNight) {
      ambientC = Math.min(ambientC, -1.5 + (1 - atmo.rainIntensity) * 0.5);
    }

    const altY = Math.max(0, pos.y - WORLD_CONFIG.LAKE_LEVEL);
    ambientC -= altY * ALTITUDE_LAPSE_C_PER_M;

    // 2. Shelter detection (combines PhysicsController inShelter + built shelter proximity)
    const insideBuiltShelter =
      player.inShelter ||
      this.structures.some((s) => s.type === 'shelter' && this.isInsideShelterVolume(pos, s));
    v.isSheltered = insideBuiltShelter;

    // 3. Campfire radiant warmth & shelter heat reflection
    const heatSources = this.collectHeatSources();
    let fireWarmthFactor = 0;
    for (const hs of heatSources) {
      const d = Math.hypot(pos.x - hs.x, pos.y - hs.y, pos.z - hs.z);
      if (d < hs.radius) {
        const falloff = Math.pow(1 - d / hs.radius, 1.25) * hs.output;
        let bonus = 1.0;
        if (insideBuiltShelter) bonus = 1.38; // Shelter reflects campfire radiant heat!
        if (falloff * bonus > fireWarmthFactor) {
          fireWarmthFactor = falloff * bonus;
        }
      }
    }
    v.isWarmingByFire = fireWarmthFactor > 0.14;

    // 4. Wetness accumulation & drying
    const rain = atmo.rainIntensity;
    if (player.swimming || atmo.isUnderwater) {
      this.wetnessLevel = clamp(this.wetnessLevel + dt * 0.24, 0, 1);
    } else if (rain > 0.08) {
      const rainGain = insideBuiltShelter ? 0.018 : 0.105 * rain;
      this.wetnessLevel = clamp(this.wetnessLevel + dt * rainGain, 0, 1);
    } else {
      const sunDry = !atmo.isNight ? 0.022 + Math.max(0, atmo.sunElevation) * 0.02 : 0.007;
      const windDry = !insideBuiltShelter ? atmo.windSpeed * 0.01 : 0;
      this.wetnessLevel = clamp(this.wetnessLevel - dt * (sunDry + windDry), 0, 1);
    }
    if (fireWarmthFactor > 0.1) {
      this.wetnessLevel = clamp(this.wetnessLevel - dt * 0.22 * fireWarmthFactor, 0, 1);
    }
    v.isWet = this.wetnessLevel > 0.22;

    // 5. Weather & wind chill -> perceived temperature
    let weatherDelta = 0;
    if (atmo.weather === 'misty') weatherDelta = -2.0 * atmo.weatherIntensity;
    else if (atmo.weather === 'overcast') weatherDelta = -2.5 * atmo.weatherIntensity;
    else if (atmo.weather === 'rain') weatherDelta = -3.8 - 3.2 * rain;
    else if (atmo.weather === 'storm') weatherDelta = -6.5 - 3.5 * rain - 2.2 * atmo.windSpeed;

    const effectiveWind = insideBuiltShelter
      ? atmo.windSpeed * 0.65
      : atmo.windSpeed * (1 - clamp(fireWarmthFactor * 0.82, 0, 0.82));
    const windChill = effectiveWind * 4.2;
    const wetChill = this.wetnessLevel * 4.8 * (1 - clamp(fireWarmthFactor * 0.7, 0, 0.7));
    const shelterInsulation = insideBuiltShelter ? 4.2 : 0;
    const fireBonusC = fireWarmthFactor * 28.0;
    const torchWarmthC = this.torchLit ? 7.2 : 0;
    const exertionHeatC = player.sprinting ? 2.2 : 0;
    const waterChillC = player.swimming || atmo.isUnderwater ? -9.5 : player.wading ? -4.2 : 0;

    const perceivedC =
      ambientC + weatherDelta - windChill - wetChill + shelterInsulation + fireBonusC + torchWarmthC + exertionHeatC + waterChillC;

    v.ambientTempC = ambientC;
    v.perceivedTempC = perceivedC;

    // 6. Core warmth (0..100) change
    if (perceivedC >= 12) {
      const warmRate = v.isWarmingByFire
        ? 6.8 + fireWarmthFactor * 8.5
        : this.torchLit
          ? 2.6
          : insideBuiltShelter
            ? 1.8
            : 1.4;
      v.warmth = clamp(v.warmth + dt * warmRate, 0, v.maxWarmth);
    } else if (perceivedC >= 5) {
      // Mild cool equilibrium
      const drift = v.isWarmingByFire ? 3.5 : this.torchLit ? 0.6 : -0.22 * ((12 - perceivedC) / 7);
      v.warmth = clamp(v.warmth + dt * drift, 0, v.maxWarmth);
    } else {
      // Freezing exposure
      const coldSeverity = Math.min(2.8, (5 - perceivedC) / 10);
      let coolRate = 0.42 + coldSeverity * 1.15;
      if (atmo.isUnderwater) coolRate += 2.6;
      if (v.isWet) coolRate += 0.75 * this.wetnessLevel;
      if (insideBuiltShelter) coolRate *= 0.42;
      if (this.torchLit) coolRate *= 0.48;
      if (v.isWarmingByFire) {
        v.warmth = clamp(v.warmth + dt * (4.2 + fireWarmthFactor * 7.5), 0, v.maxWarmth);
      } else {
        v.warmth = clamp(v.warmth - dt * coolRate, 0, v.maxWarmth);
      }
    }

    const wasFreezing = v.freezing;
    v.freezing = v.warmth < 22;
    if (!wasFreezing && v.freezing) {
      this.notify('体温过低 · 正在失温！', 'warning', '尽快点燃营火、举起火把或进入木棚取暖');
    }

    // 7. Stamina, Hunger & Thirst
    const sprinting = player.sprinting || Boolean(input.primaryHeld && this.inventory.equippedTool === 'bow' && this.inventory.bowDrawAmount > 0.75);
    if (sprinting) {
      const drainMod = (v.freezing ? 1.32 : 1) * (v.hunger < 20 ? 1.25 : 1);
      v.stamina = clamp(v.stamina - dt * 14.5 * drainMod, 0, v.maxStamina);
    } else if (player.swimming) {
      const swimDrain = input.bowDrawHeld ? 2.5 : 3.2;
      v.stamina = clamp(v.stamina - dt * swimDrain, 0, v.maxStamina);
    } else {
      let regen = 17.5;
      if (v.freezing) regen *= 0.45;
      if (v.hunger < 18 || v.thirst < 18) regen *= 0.52;
      if (v.isWarmingByFire) regen *= 1.35;
      if (atmo.isUnderwater) regen = 0;
      v.stamina = clamp(v.stamina + dt * regen, 0, v.maxStamina);
    }

    if (input.bowRelease) {
      v.stamina = clamp(v.stamina - 4.5, 0, v.maxStamina);
    }

    if (!v.exhausted && v.stamina <= 3.5) {
      v.exhausted = true;
    } else if (v.exhausted && v.stamina >= 26) {
      v.exhausted = false;
    }

    // Hunger & Thirst depletion (calibrated for rewarding 20-45 min survival sessions)
    let hungerRate = 0.085;
    let thirstRate = 0.115;
    if (sprinting) {
      hungerRate += 0.14;
      thirstRate += 0.21;
    }
    if (v.freezing) {
      hungerRate += 0.09;
    }
    if (v.isWarmingByFire) {
      thirstRate += 0.04;
    }
    v.hunger = clamp(v.hunger - dt * hungerRate, 0, 100);
    v.thirst = clamp(v.thirst - dt * thirstRate, 0, 100);

    // 8. Underwater breath-holding
    v.isUnderwater = atmo.isUnderwater;
    if (v.isUnderwater) {
      v.breath = clamp(v.breath - dt * 3.85, 0, 100);
      if (v.breath <= 0) {
        v.health = clamp(v.health - dt * 10.5, 0, v.maxHealth);
        this.lastActionPulse = { type: 'hit', t: 0.8 };
      }
    } else {
      v.breath = clamp(v.breath + dt * 28.0, 0, 100);
    }

    // 9. Health regeneration & starvation/hypothermia/dehydration damage
    if (v.warmth <= 4) {
      v.health = clamp(v.health - dt * 2.6, 0, v.maxHealth);
    }
    if (v.hunger <= 0) {
      v.health = clamp(v.health - dt * 1.5, 0, v.maxHealth);
    }
    if (v.thirst <= 0) {
      v.health = clamp(v.health - dt * 2.1, 0, v.maxHealth);
    }

    const wellNourished = v.hunger > 42 && v.thirst > 38;
    const warmEnough = v.warmth > 35 || v.isWarmingByFire;
    if (wellNourished && warmEnough && !v.freezing && !v.isUnderwater && v.health < v.maxHealth) {
      const regenRate = v.isWarmingByFire && v.hunger > 65 ? 2.4 : 1.35;
      v.health = clamp(v.health + dt * regenRate, 0, v.maxHealth);
    }

    // 10. Dynamic heart rate (bpm)
    let targetBpm = 64;
    if (v.isWarmingByFire && !v.isUnderwater && !v.freezing) targetBpm -= 5;
    if (sprinting) targetBpm += 44;
    if (v.freezing) targetBpm += 26;
    if (v.health < 40) targetBpm += (40 - v.health) * 0.75;
    if (v.isUnderwater) targetBpm += 28 + Math.max(0, 30 - v.breath) * 1.1;
    v.heartRate = lerp(v.heartRate, clamp(targetBpm, 52, 168), clamp(dt * 2.5, 0, 1));

    void elapsed;
  }

  private checkLandmarkDiscoveries(
    elapsed: number,
    playerPos: Vec3,
    results: ActionResult[]
  ): void {
    if (elapsed < 1.4) return; // Brief intro grace after entering world

    for (const lm of this.landmarks) {
      if (lm.discovered) continue;
      const dist = Math.hypot(
        playerPos.x - lm.position.x,
        (playerPos.y - lm.position.y) * 0.6,
        playerPos.z - lm.position.z
      );
      if (dist <= lm.radius) {
        lm.discovered = true;
        this.vitals.stamina = clamp(this.vitals.stamina + 22, 0, this.vitals.maxStamina);
        this.vitals.warmth = clamp(this.vitals.warmth + 6, 0, this.vitals.maxWarmth);
        this.notify(`发现地标 · ${lm.name}`, 'discovery', lm.storyNote);
        results.push({
          type: 'landmark_discovered',
          targetId: lm.id,
          discoveryPos: { ...lm.position },
          position: { ...lm.position },
          sound: 'discovery',
          text: lm.name,
          subtext: lm.storyNote,
        });
      }
    }
  }

  private handlePlayerActions(
    input: PlayerActionInput,
    player: PlayerTransform,
    lookDir: Vec3,
    trees: TreeInstance[],
    resources: ResourceNode[],
    wildlife: WildlifeEntity[],
    rustCachePos: Vec3,
    results: ActionResult[]
  ): void {
    const cancel = Boolean(input.cancelPressed);
    const place = Boolean(input.placePressed);
    const interact = Boolean(input.interactPressed || input.interact);
    const primary = Boolean(input.primaryPressed || input.primaryAction);

    // 1. Cancel active build placement
    if (cancel && this.inventory.activePlacement) {
      this.cancelPlacement();
      return;
    }

    // 2. Place active structure
    if (this.inventory.activePlacement && place) {
      const terrain = this.terrain;
      if (!terrain) return;
      const preview = this.getStructurePreviewPos(player.position, lookDir, terrain);
      if (!preview.valid) {
        this.notify('此处无法建造', 'warning', '请寻找平坦干燥的空地，避开湖水、陡坡与现有建筑');
        return;
      }
      const placed = this.placeActiveStructure(preview.pos, preview.rotationY);
      if (placed) {
        const sound: ActionSoundId = placed.type === 'campfire' ? 'fire_ignite' : 'build_place';
        results.push({
          type: 'place_structure',
          placedStructure: placed,
          sound,
          position: { x: placed.x, y: placed.y, z: placed.z },
        });
      }
      return;
    }

    if (this.inventory.activePlacement) return;

    // 3. Bow release arrow ammo consumption (GameEngine calls physics.shootArrow on bowRelease)
    if (input.bowRelease && this.inventory.equippedTool === 'bow') {
      if ((this.inventory.items.arrow || 0) > 0) {
        this.inventory.items.arrow -= 1;
        this.lastActionPulse = { type: 'shoot', t: 1 };
      } else if (this.arrowWarnCooldown <= 0) {
        this.arrowWarnCooldown = 4.0;
        this.notify('箭矢已耗尽', 'warning', '按 [Tab] 制作燧石箭矢×4');
      }
      return;
    }

    // 4. Interact key [E] (also used by [F] to stoke/light fire in InputManager)
    if (interact) {
      const activeTerrain = this.terrain;
      const target = activeTerrain
        ? this.updateInteractionTarget(
            player.position,
            lookDir,
            trees,
            resources,
            wildlife,
            rustCachePos,
            activeTerrain
          )
        : null;

      if (target) {
        if (target.type === 'rust_cache') {
          if (this.openRustCache(rustCachePos)) {
            results.push({
              type: 'open_rust_cache',
              rustCacheOpened: true,
              discoveryPos: { ...rustCachePos },
              sound: 'ui_open',
              position: { ...rustCachePos },
            });
          }
          return;
        }

        if (target.type === 'wildlife') {
          const w = wildlife.find((e) => e.id === target.id);
          if (w && !w.harvested && w.state === 'dead') {
            w.harvested = true;
            w.state = 'harvested';
            this.inventory.items.raw_meat = (this.inventory.items.raw_meat || 0) + 3;
            this.inventory.items.herb = (this.inventory.items.herb || 0) + 1;
            this.lastActionPulse = { type: 'gather', t: 1 };
            this.notify('已剥取林鹿猎物', 'success', '获得生鹿肉×3 · 雾岭草药×1');
            results.push({
              type: 'harvest_wildlife',
              harvestWildlifeId: w.id,
              sound: 'forage',
              position: { x: w.x, y: w.y, z: w.z },
            });
          }
          return;
        }

        if (target.type === 'structure') {
          const st = this.structures.find((s) => s.id === target.id);
          if (st) {
            if (st.type === 'campfire') {
              const wasLit = st.lit;
              const hadFuel = st.fuel > 0.04;
              if (!wasLit && hadFuel) {
                this.toggleCampfire(st.id);
                results.push({
                  type: 'toggle_fire',
                  targetId: st.id,
                  sound: 'flint_strike',
                  spatialSound: 'fire_ignite',
                  fellPos: { x: st.x, y: st.y + 0.3, z: st.z },
                  position: { x: st.x, y: st.y, z: st.z },
                });
              } else {
                if (this.stokeCampfire(st.id)) {
                  results.push({
                    type: 'stoke_fire',
                    targetId: st.id,
                    sound: 'fire_stoke',
                    position: { x: st.x, y: st.y, z: st.z },
                  });
                }
              }
            } else if (st.type === 'shelter') {
              this.vitals.warmth = clamp(this.vitals.warmth + 5, 0, this.vitals.maxWarmth);
              this.vitals.stamina = clamp(this.vitals.stamina + 14, 0, this.vitals.maxStamina);
              this.notify('在木棚下稍作休整', 'info', '体温 +5 · 体力 +14');
            } else if (st.type === 'cairn') {
              this.notify('石垒路标 · 雾岭印记', 'info', '循山径望远方雪峰，你已记下此处方位');
            }
          }
          return;
        }

        if (target.type === 'resource') {
          const node = resources.find((r) => r.id === target.id);
          if (node && !node.collected) {
            this.collectResourceNode(node, results);
          }
          return;
        }

        if (target.type === 'water') {
          if (this.drinkFromWater()) {
            results.push({
              type: 'drink_water',
              sound: 'drink',
              position: { ...player.position },
            });
          }
          return;
        }

        if (target.type === 'tree') {
          if ((this.inventory.items.axe || 0) > 0 && this.inventory.equippedTool !== 'axe') {
            this.equipTool('axe');
          }
          return;
        }
      }

      // Fallback: interact with nearest campfire if very close
      const closeFire = this.structures.find(
        (s) =>
          s.type === 'campfire' &&
          Math.hypot(s.x - player.position.x, s.z - player.position.z) < 2.8
      );
      if (closeFire) {
        if (this.stokeCampfire(closeFire.id)) {
          results.push({
            type: 'stoke_fire',
            targetId: closeFire.id,
            sound: 'fire_stoke',
            position: { x: closeFire.x, y: closeFire.y, z: closeFire.z },
          });
        }
      }
      return;
    }

    // 5. Primary click action (axe chopping / canteen drink / torch ignite nearby campfire)
    if (primary && this.actionCooldown <= 0) {
      if (this.inventory.equippedTool === 'axe' && (this.inventory.items.axe || 0) > 0) {
        const look = this.normalize(lookDir);
        const hitDir = this.normalize({ x: look.x, y: 0, z: look.z });
        const targetTree = this.findChoppableTree(player.position, hitDir, trees);
        if (targetTree) {
          this.actionCooldown = 0.44;
          this.vitals.stamina = clamp(this.vitals.stamina - 9.5, 0, this.vitals.maxStamina);
          this.lastActionPulse = { type: 'chop', t: 1 };

          const prevHits = this.treeChopHits.get(targetTree.id) || 0;
          const nextHits = prevHits + 1;
          this.treeChopHits.set(targetTree.id, nextHits);

          // Keep tree health synchronized for 3-hit felling
          const hitDmg = targetTree.maxHealth / 3;
          targetTree.health = Math.max(0, targetTree.health - hitDmg);
          const hitPos: Vec3 = { x: targetTree.x, y: targetTree.y + 1.15, z: targetTree.z };

          if (nextHits >= 3 || targetTree.health <= 0.001) {
            targetTree.health = 0;
            // Keep state 'standing' for this synchronous frame so ForestSystem.chopTree() triggers
            // felling cleanly and returns { felled: true, fallPos }; if standalone, next update sets 'falling'.
            targetTree.fallDirX = hitDir.x;
            targetTree.fallDirZ = hitDir.z;
            this.treeChopHits.delete(targetTree.id);
            this.pendingTimberDrops.push({
              treeId: targetTree.id,
              x: targetTree.x,
              y: targetTree.y,
              z: targetTree.z,
              species: targetTree.species,
              timer: 2.35,
              granted: false,
            });
            this.notify(`${treeSpeciesName(targetTree.species)}正在倾倒！`, 'info', '即将收获原木与枯枝');
          }

          results.push({
            type: 'chop_tree',
            chopTreeId: targetTree.id,
            chopDir: hitDir,
            sound: 'chop_wood',
            position: hitPos,
            direction: hitDir,
          });
        }
      } else if (this.inventory.equippedTool === 'canteen') {
        const nearWater =
          this.terrain &&
          (this.terrain.getWaterDepth(player.position.x, player.position.z) > 0.06 ||
            this.terrain.getLakeDistance(player.position.x, player.position.z) < 3.4);
        if (nearWater) {
          this.actionCooldown = 0.6;
          if (this.drinkFromWater()) {
            results.push({
              type: 'drink_water',
              sound: 'drink',
              position: { ...player.position },
            });
          }
        }
      } else if (this.inventory.equippedTool === 'torch' && this.torchLit) {
        const nearbyUnlitFire = this.structures.find(
          (s) =>
            s.type === 'campfire' &&
            !s.lit &&
            s.fuel > 0.04 &&
            Math.hypot(s.x - player.position.x, s.z - player.position.z) < 3.0
        );
        if (nearbyUnlitFire) {
          this.actionCooldown = 0.5;
          this.toggleCampfire(nearbyUnlitFire.id);
          results.push({
            type: 'toggle_fire',
            targetId: nearbyUnlitFire.id,
            sound: 'fire_ignite',
            position: { x: nearbyUnlitFire.x, y: nearbyUnlitFire.y, z: nearbyUnlitFire.z },
          });
        }
      }
    }
  }

  private collectResourceNode(node: ResourceNode, results: ActionResult[]): void {
    node.collected = true;
    node.respawnTimer = 180;
    node.respawnTimer += Math.random() * 80;
    this.lastActionPulse = { type: 'gather', t: 1 };

    let sound: ActionSoundId = 'forage';
    let subtext = '';

    switch (node.kind) {
      case 'branch':
        this.inventory.items.stick = (this.inventory.items.stick || 0) + 2;
        sound = 'wood_snap';
        subtext = '获得枯枝×2';
        break;
      case 'driftwood':
        this.inventory.items.wood = (this.inventory.items.wood || 0) + 1;
        this.inventory.items.stick = (this.inventory.items.stick || 0) + 1;
        sound = 'wood_snap';
        subtext = '获得原木×1 · 枯枝×1';
        break;
      case 'stone': {
        this.inventory.items.stone = (this.inventory.items.stone || 0) + 2;
        const gotFlint = Math.random() < 0.28;
        if (gotFlint) {
          this.inventory.items.flint = (this.inventory.items.flint || 0) + 1;
        }
        sound = 'stone_pickup';
        subtext = gotFlint ? '获得溪石×2 · 燧石×1' : '获得溪石×2';
        break;
      }
      case 'berry_bush': {
        const qty = Math.max(2, Math.min(4, node.amount || 2));
        this.inventory.items.berry = (this.inventory.items.berry || 0) + qty;
        sound = 'forage';
        subtext = `获得高山越橘×${qty}`;
        break;
      }
      case 'mushroom': {
        const qty = Math.max(1, Math.min(3, node.amount || 2));
        this.inventory.items.mushroom = (this.inventory.items.mushroom || 0) + qty;
        sound = 'forage';
        subtext = `获得松茸菌菇×${qty}`;
        break;
      }
      case 'herb': {
        const qty = Math.max(1, Math.min(3, node.amount || 2));
        this.inventory.items.herb = (this.inventory.items.herb || 0) + qty;
        sound = 'forage';
        subtext = `获得雾岭草药×${qty}`;
        break;
      }
      case 'rust_cache':
        break;
    }

    const desc = this.describeResourceNode(node);
    this.notify(`采集了${desc.label}`, 'success', subtext);
    results.push({
      type: 'collect_resource',
      collectResourceId: node.id,
      sound,
      position: { x: node.x, y: node.y + 0.25, z: node.z },
    });
  }

  private findChoppableTree(
    playerPos: Vec3,
    hitDir: Vec3,
    trees: TreeInstance[]
  ): TreeInstance | null {
    let best: TreeInstance | null = null;
    let bestScore = -Infinity;
    const maxReach = 3.65;

    for (const t of trees) {
      if (t.state !== 'standing' || t.health <= 0.001 || !t.isChoppable) continue;
      const dx = t.x - playerPos.x;
      const dz = t.z - playerPos.z;
      const dist = Math.hypot(dx, dz);
      if (dist > maxReach) continue;
      const nx = dist > 1e-4 ? dx / dist : hitDir.x;
      const nz = dist > 1e-4 ? dz / dist : hitDir.z;
      const dot = nx * hitDir.x + nz * hitDir.z;
      if (dist > 1.35 && dot < 0.45) continue;
      const score = dot * 2.0 - dist * 0.5;
      if (score > bestScore) {
        bestScore = score;
        best = t;
      }
    }
    return best;
  }

  private describeResourceNode(node: ResourceNode): {
    label: string;
    sublabel: string;
    hint: string;
  } {
    switch (node.kind) {
      case 'branch':
        return { label: '林间枯枝', sublabel: '干燥引火材料', hint: '[E] 拾取枯枝' };
      case 'driftwood':
        return { label: '湖滨浮木', sublabel: '水流冲刷的干燥木材', hint: '[E] 收集浮木 (原木+枯枝)' };
      case 'stone':
        return { label: '山径溪石', sublabel: '坚硬石块，偶见燧石', hint: '[E] 拾取溪石' };
      case 'berry_bush':
        return { label: '高山越橘丛', sublabel: '可充饥解渴的野生浆果', hint: '[E] 采摘越橘' };
      case 'mushroom':
        return { label: '野生菌菇', sublabel: '林下鲜嫩菌菇', hint: '[E] 采集菌菇' };
      case 'herb':
        return { label: '雾岭草药', sublabel: '疗愈伤口与驱寒良药', hint: '[E] 采挖草药' };
      case 'rust_cache':
        return { label: '锈蚀测绘箱', sublabel: '荒野遗留物资', hint: '[E] 撬开补给箱' };
    }
  }

  private collectHeatSources(): HeatSource[] {
    const sources: HeatSource[] = [];
    for (const s of this.structures) {
      if (s.type === 'campfire' && s.lit && s.fuel > 0) {
        sources.push({
          x: s.x,
          y: s.y,
          z: s.z,
          radius: s.warmthRadius,
          output: s.heatOutput,
          isFire: true,
        });
      } else if (s.type === 'shelter') {
        sources.push({
          x: s.x,
          y: s.y,
          z: s.z,
          radius: s.warmthRadius,
          output: s.heatOutput,
          isFire: false,
        });
      }
    }
    if (this.summitBeaconLit) {
      sources.push({
        x: this.lastSummitPos.x,
        y: this.lastSummitPos.y,
        z: this.lastSummitPos.z,
        radius: 10.5,
        output: 1.0,
        isFire: true,
      });
    }
    return sources;
  }

  private isInsideShelterVolume(pos: Vec3, shelter: PlacedStructure): boolean {
    if (Math.abs(pos.y - shelter.y) > 2.5) return false;
    const dx = pos.x - shelter.x;
    const dz = pos.z - shelter.z;
    const cosR = Math.cos(shelter.rotationY);
    const sinR = Math.sin(shelter.rotationY);
    const lx = dx * cosR - dz * sinR;
    const lz = dx * sinR + dz * cosR;
    return Math.abs(lx) <= 1.25 && Math.abs(lz) <= 1.25;
  }

  private checkSummitSignalFire(x: number, y: number, z: number): void {
    if (this.summitBeaconLit) return;
    const summit = this.landmarks.find((l) => l.id === 'frostspire_summit');
    const sp = summit ? summit.position : this.lastSummitPos;
    const dist = Math.hypot(x - sp.x, z - sp.z);
    if (dist < 12.5 && y > 22) {
      this.summitBeaconLit = true;
      this.vitals.warmth = this.vitals.maxWarmth;
      this.vitals.health = clamp(this.vitals.health + 35, 0, this.vitals.maxHealth);
      this.vitals.stamina = this.vitals.maxStamina;
      this.notify(
        '霜顶烽火已点燃 · 山谷守望者',
        'discovery',
        '你在整座雾岭的最高处升起烽火，暖光穿透薄雾照亮归途！'
      );
      this.pendingSummitGlowPos = { x: sp.x, y: sp.y + 1.0, z: sp.z };
    }
  }

  private normalize(v: Vec3): Vec3 {
    const len = Math.hypot(v.x, v.y, v.z) || 1;
    return { x: v.x / len, y: v.y / len, z: v.z / len };
  }

  private dotDir(dx: number, dy: number, dz: number, look: Vec3): number {
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-5) return 1;
    return (dx * look.x + dy * look.y + dz * look.z) / len;
  }

  private segmentPointDistSq(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    px: number,
    py: number,
    pz: number
  ): number {
    const vx = x1 - x0;
    const vy = y1 - y0;
    const vz = z1 - z0;
    const lenSq = vx * vx + vy * vy + vz * vz;
    let t = 0;
    if (lenSq > 1e-6) {
      t = clamp(((px - x0) * vx + (py - y0) * vy + (pz - z0) * vz) / lenSq, 0, 1);
    }
    const dx = x0 + vx * t - px;
    const dy = y0 + vy * t - py;
    const dz = z0 + vz * t - pz;
    return dx * dx + dy * dy + dz * dz;
  }
}
