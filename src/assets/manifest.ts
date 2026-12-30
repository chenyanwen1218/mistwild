export type TerrainTextureKey = 'forest' | 'grass' | 'gravel' | 'rock' | 'snow';
export type PbrMaterialKey = TerrainTextureKey | 'bark' | 'wood';

export interface PbrManifestEntry {
  id: PbrMaterialKey;
  sourceAssetId: string;
  label: string;
  albedo: string;
  normal: string;
  roughness: string;
  ao: string;
  resolution: number;
}

export interface HdriManifestEntry {
  id: string;
  sourceAssetId: string;
  label: string;
  url: string;
  resolution: number;
}

export interface ModelManifestEntry {
  id: string;
  sourceAssetId: string;
  label: string;
  url: string;
  category: 'rock' | 'wood' | 'foliage' | 'camp';
  hasAlphaCutout?: boolean;
  /** Suggested natural horizontal footprint in meters at scale 1.0 (models are unit-normalized to max horizontal extent = 1.0) */
  suggestedMeters: number;
}

export interface AssetManifest {
  version: string;
  license: string;
  source: string;
  textures: Record<PbrMaterialKey, PbrManifestEntry>;
  hdri: HdriManifestEntry;
  models: Record<string, ModelManifestEntry>;
}

export const ASSET_MANIFEST: AssetManifest = {
  version: '2.0.0',
  license: 'CC0 1.0 Universal',
  source: 'Poly Haven (https://polyhaven.com)',
  textures: {
    forest: {
      id: 'forest',
      sourceAssetId: 'forrest_ground_03',
      label: 'Alpine Pine Needle Forest Humus',
      albedo: './assets/textures/forest/albedo.jpg',
      normal: './assets/textures/forest/normal.jpg',
      roughness: './assets/textures/forest/roughness.jpg',
      ao: './assets/textures/forest/ao.jpg',
      resolution: 1024,
    },
    grass: {
      id: 'grass',
      sourceAssetId: 'leafy_grass',
      label: 'Calibrated Lush Sunlit Alpine Meadow Grass',
      albedo: './assets/textures/grass/albedo.jpg',
      normal: './assets/textures/grass/normal.jpg',
      roughness: './assets/textures/grass/roughness.jpg',
      ao: './assets/textures/grass/ao.jpg',
      resolution: 1024,
    },
    gravel: {
      id: 'gravel',
      sourceAssetId: 'river_small_rocks',
      label: 'Glacial River Pebbles & Gravel',
      albedo: './assets/textures/gravel/albedo.jpg',
      normal: './assets/textures/gravel/normal.jpg',
      roughness: './assets/textures/gravel/roughness.jpg',
      ao: './assets/textures/gravel/ao.jpg',
      resolution: 1024,
    },
    rock: {
      id: 'rock',
      sourceAssetId: 'rock_face_04',
      label: 'Cool Alpine Granite Cliff',
      albedo: './assets/textures/rock/albedo.jpg',
      normal: './assets/textures/rock/normal.jpg',
      roughness: './assets/textures/rock/roughness.jpg',
      ao: './assets/textures/rock/ao.jpg',
      resolution: 1024,
    },
    snow: {
      id: 'snow',
      sourceAssetId: 'snow_02',
      label: 'Crystalline Alpine Powder Snow',
      albedo: './assets/textures/snow/albedo.jpg',
      normal: './assets/textures/snow/normal.jpg',
      roughness: './assets/textures/snow/roughness.jpg',
      ao: './assets/textures/snow/ao.jpg',
      resolution: 1024,
    },
    bark: {
      id: 'bark',
      sourceAssetId: 'pine_bark',
      label: 'Scots Pine & Spruce Bark',
      albedo: './assets/textures/bark/albedo.jpg',
      normal: './assets/textures/bark/normal.jpg',
      roughness: './assets/textures/bark/roughness.jpg',
      ao: './assets/textures/bark/ao.jpg',
      resolution: 1024,
    },
    wood: {
      id: 'wood',
      sourceAssetId: 'rough_wood',
      label: 'Weathered Rough Timber',
      albedo: './assets/textures/wood/albedo.jpg',
      normal: './assets/textures/wood/normal.jpg',
      roughness: './assets/textures/wood/roughness.jpg',
      ao: './assets/textures/wood/ao.jpg',
      resolution: 1024,
    },
  },
  hdri: {
    id: 'alpine_sky',
    sourceAssetId: 'pizzo_pernice_puresky',
    label: 'Alpine Pure Sky 1K HDRI',
    url: './assets/hdri/alpine_sky_1k.hdr',
    resolution: 1024,
  },
  models: {
    rock_moss: {
      id: 'rock_moss',
      sourceAssetId: 'rock_moss_set_01',
      label: 'Mossy Forest Boulder Cluster (Decimated)',
      url: './assets/models/rock_moss/rock_moss.gltf',
      category: 'rock',
      suggestedMeters: 1.6,
    },
    stump: {
      id: 'stump',
      sourceAssetId: 'tree_stump_01',
      label: 'Mossy Pine Forest Stump (Decimated)',
      url: './assets/models/stump/stump.gltf',
      category: 'wood',
      suggestedMeters: 1.0,
    },
    dead_log: {
      id: 'dead_log',
      sourceAssetId: 'dead_tree_trunk',
      label: 'Fallen Weathered Pine Log (Decimated)',
      url: './assets/models/dead_log/dead_log.gltf',
      category: 'wood',
      suggestedMeters: 2.8,
    },
    fern: {
      id: 'fern',
      sourceAssetId: 'fern_02',
      label: 'Woodland Fern Cluster (Decimated)',
      url: './assets/models/fern/fern.gltf',
      category: 'foliage',
      hasAlphaCutout: true,
      suggestedMeters: 0.95,
    },
    fire_pit: {
      id: 'fire_pit',
      sourceAssetId: 'stone_fire_pit',
      label: 'Stone Campfire Hearth Ring (Decimated)',
      url: './assets/models/fire_pit/fire_pit.gltf',
      category: 'camp',
      suggestedMeters: 1.35,
    },
  },
};
