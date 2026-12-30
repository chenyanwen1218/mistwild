# Spec: AAA PBR Asset Pipeline (`public/assets/**`, `scripts/fetch-assets.mjs`, `src/assets/**`)

Read `src/types/game.ts` and `ARCHITECTURE.md` first. Do NOT edit any files outside your ownership.

## Deliverables

### 1. `scripts/fetch-assets.mjs` (run with `node scripts/fetch-assets.mjs`)
Download genuine CC0 photoscanned PBR assets from Poly Haven (`https://api.polyhaven.com` and `https://dl.polyhaven.org`) into `public/assets/`:
- Query `https://api.polyhaven.com/assets?t=textures` first to pick REAL verified photorealistic 1K JPG PBR texture sets (Albedo/diff, Normal/nor_gl, Roughness/rough, AO/ao where available):
  - `forest` (mossy forest floor / pine needles)
  - `grass` (rich alpine grass / meadow ground)
  - `gravel` (wet river pebbles / lakeshore gravel)
  - `rock` (weathered alpine granite / cliff rock)
  - `snow` (crisp alpine snow)
  - `bark` (spruce / pine tree bark)
  - `wood` (weathered rough timber / planks)
- Query `https://api.polyhaven.com/assets?t=hdris` and download 1 crisp daytime/late-afternoon alpine/nature 1K HDRI to `public/assets/hdri/alpine_sky_1k.hdr`.
- Query `https://api.polyhaven.com/assets?t=models` and download 3-4 compact, photoscanned CC0 GLTF/GLB nature props (1K textures, e.g. boulder/rock, fallen log/stump, fern/plant) into `public/assets/models/<name>/` along with textures so they load completely offline locally.
- Verify downloaded files are non-empty & valid, keep total `public/assets/` under ~35MB, and handle errors gracefully without crashing.

### 2. `src/assets/manifest.ts`
Export `ASSET_MANIFEST` with relative URLs (`./assets/...`) for every downloaded texture set, HDRI, and model.

### 3. `src/assets/proceduralTextures.ts`
Export high-resolution Canvas/DataTexture generators (512x512 / 1024x1024) for photorealistic fallbacks AND specialized organic detail:
- `createProceduralPbrSet(kind: 'forest' | 'grass' | 'gravel' | 'rock' | 'snow' | 'bark' | 'wood', renderer: THREE.WebGLRenderer): PbrTextureSet`
- `createDetailNoiseTexture(renderer: THREE.WebGLRenderer): THREE.Texture` (micro-grain for breaking PBR tiling)
- `createWaterNormalTexture(renderer: THREE.WebGLRenderer): THREE.Texture` (seamless dual-tileable wave normal map)
- `createCausticsTexture(renderer: THREE.WebGLRenderer): THREE.Texture` (organic bright underwater caustic web)
- `createNeedleFoliageTexture(renderer: THREE.WebGLRenderer): { albedo: THREE.Texture; normal: THREE.Texture; roughness: THREE.Texture }` (rich spruce/pine needle sprig alpha-cutout texture!)
- `createFernFoliageTexture(renderer: THREE.WebGLRenderer): THREE.Texture` (serrated woodland fern frond alpha texture)
- `createGrassBladeTexture(renderer: THREE.WebGLRenderer): THREE.Texture` (multi-blade alpine grass tuft alpha texture)
- `createSoftParticleTexture(renderer: THREE.WebGLRenderer, kind: 'smoke' | 'spark' | 'mist' | 'rain'): THREE.Texture`
- `createContactShadowTexture(renderer: THREE.WebGLRenderer): THREE.Texture` (grounded radial AO contact shadow)
- `createToolPbrTextures(renderer: THREE.WebGLRenderer): { iron: PbrTextureSet; flint: PbrTextureSet; leather: PbrTextureSet; cloth: PbrTextureSet }`

### 4. `src/assets/TextureLibrary.ts`
Export:
```ts
export interface PbrTextureSet {
  albedo: THREE.Texture;
  normal: THREE.Texture;
  roughness: THREE.Texture;
  ao: THREE.Texture;
}
export interface FoliageAssets {
  needleAlbedo: THREE.Texture;
  needleNormal: THREE.Texture;
  needleRoughness: THREE.Texture;
  fernAlbedo: THREE.Texture;
  grassAlbedo: THREE.Texture;
}
export interface ToolMaterialAssets {
  iron: PbrTextureSet;
  flint: PbrTextureSet;
  leather: PbrTextureSet;
  cloth: PbrTextureSet;
}
export interface LoadedAssets {
  terrain: { forest: PbrTextureSet; grass: PbrTextureSet; gravel: PbrTextureSet; rock: PbrTextureSet; snow: PbrTextureSet };
  bark: PbrTextureSet;
  wood: PbrTextureSet;
  detailNoise: THREE.Texture;
  waterNormal: THREE.Texture;
  caustics: THREE.Texture;
  contactShadow: THREE.Texture;
  particles: { smoke: THREE.Texture; spark: THREE.Texture; mist: THREE.Texture; rain: THREE.Texture };
  foliage: FoliageAssets;
  tools: ToolMaterialAssets;
  hdri: THREE.DataTexture | null;
  models: Record<string, THREE.Group>;
  usingPhotoscanned: boolean;
}
export class TextureLibrary {
  async load(renderer: THREE.WebGLRenderer, onProgress?: (p: number, status: string) => void): Promise<LoadedAssets>;
}
```
Set `SRGBColorSpace` on albedo maps, linear on normal/roughness/ao, `RepeatWrapping`, high `anisotropy`, and normalize loaded GLTF models to ground y=0.

Verify zero TypeScript errors in `src/assets/**` with `npx tsc --noEmit`, then post `[done]` to `@指挥官`.
