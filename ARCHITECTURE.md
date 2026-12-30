# 雾岭荒野 · MISTWILD — Architecture & Module Ownership

Browser-based 3D Photorealistic Wilderness Survival Exploration game built with Vite, TypeScript, Three.js, Rapier3D-compatible deterministic physics, custom GLSL shaders, and Web Audio API spatial soundscape.

## Shared Contracts
All cross-module types, world constants, landmarks, and callbacks live in `src/types/game.ts`. Do NOT edit `src/types/game.ts` without coordinating with `@指挥官`.

## Module Boundaries
- `src/assets/` & `public/assets/` & `scripts/fetch-assets.mjs` — CC0 Poly Haven PBR textures, HDRI, photoscanned GLTF props, manifest & procedural fallback texture generator (`TextureLibrary`).
- `src/world/` — Deterministic 440m×440m sculpted alpine valley heightmap & biomes (`TerrainSystem`), custom triplanar/wetness/puddle/snow PBR terrain shader (`terrainShader.ts`), Gerstner glacial lake & creek water with planar reflections & caustics (`WaterSystem`), Rayleigh+Mie atmospheric volumetric sky & weather/day-night controller (`SkyWeatherSystem`), and environmental storytelling landmarks (`LandmarkProps`).
- `src/rendering/` & `src/vfx/` — Custom multi-pass GLSL post-processing pipeline (`PostProcessPipeline`: SSAO/GTAO, volumetric god rays, localized campfire heat shimmer, dynamic eye exposure adaptation, ACES/AgX filmic grading), wind-animated multi-tier conifer forest & choppable hero pines (`ForestSystem`), instanced ferns/grass/wildflowers/reeds/mushrooms (`VegetationSystem`), campfire/smoke/embers/rain/mist/breath/wildlife (deer, birds, fish)/fireflies (`VfxAndWildlifeSystem`), and articulated first-person 3D hands & PBR tools (`FirstPersonTools`).
- `src/physics/`, `src/survival/`, `src/audio/` — Biomechanical first-person character controller + rigid-body tree felling/arrows/logs/wood chips physics (`PhysicsController`), full survival simulation & crafting/building/exploration (`SurvivalSystem`, `catalog.ts`), and 3D HRTF spatial Web Audio soundscape (`AudioEngine`).
- `src/ui/` — Expedition field-journal HUD, minimal survival vitals, compass, contextual prompts, crafting/backpack overlay, discovery map/journal, title/pause/settings, and cinematic Photo Mode UI (`UIManager`, `src/styles.css`).
- `src/core/` & `src/main.ts` — Master `GameEngine` orchestrating render loop, input, integration, quality scaling, and telemetry hooks (`window.__MISTWILD__`).
