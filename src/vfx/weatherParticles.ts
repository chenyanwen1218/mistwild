import * as THREE from 'three';
import {
  AtmosphereState,
  PlayerTransform,
  QualityPreset,
  Vec3,
  WORLD_CONFIG,
} from '../types/game';
import type { ITerrainSystem } from '../world/TerrainSystem';

interface WoodChipParticle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  rotVel: THREE.Vector3;
  life: number;
  maxLife: number;
  scale: number;
}

interface PuffParticle {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  startScale: number;
  endScale: number;
  startOpacity: number;
}

interface RingRipple {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  life: number;
  maxLife: number;
  startScale: number;
  endScale: number;
}

/**
 * Subtle, poetic grounded golden spark & moss-light shimmer (max height 1.3m, 2.2s, fades to 0 within 3.5m of camera).
 * Completely replaces the deleted 6.5m translucent yellow cylinder!
 */
interface DiscoveryShimmerEffect {
  group: THREE.Group;
  groundMat: THREE.ShaderMaterial;
  ringMat: THREE.ShaderMaterial;
  sparks: THREE.Points;
  sparkMat: THREE.ShaderMaterial;
  sparkPos: Float32Array;
  sparkSeeds: Float32Array;
  origin: THREE.Vector3;
  life: number;
  maxLife: number;
}

interface SplashRingSlot {
  x: number;
  y: number;
  z: number;
  age: number;
  maxAge: number;
  active: boolean;
}

/**
 * Custom GLSL wispy volumetric alpine valley mist ribbon material.
 */
function createValleyMistMaterial(seed: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSeed: { value: seed },
      uOpacity: { value: 0.0 },
      uColor: { value: new THREE.Color(0.86, 0.91, 0.95) },
      uWindDir: { value: new THREE.Vector2(0.8, 0.5) },
      uWindSpeed: { value: 0.3 },
      uCamFadeNear: { value: 3.5 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying float vDistToCam;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vDistToCam = length(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      varying float vDistToCam;
      uniform float uTime;
      uniform float uSeed;
      uniform float uOpacity;
      uniform vec3 uColor;
      uniform vec2 uWindDir;
      uniform float uWindSpeed;
      uniform float uCamFadeNear;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
      }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }
      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.52;
        for (int i = 0; i < 3; i++) {
          v += a * noise(p);
          p = p * 2.08 + vec2(7.3, 4.1);
          a *= 0.5;
        }
        return v;
      }

      void main() {
        if (uOpacity <= 0.005) discard;
        vec2 uv = vUv;
        float drift = uTime * (0.045 + uWindSpeed * 0.08);
        float n1 = fbm(vec2(uv.x * 3.2 - drift * (0.7 + uWindDir.x * 0.5) + uSeed * 4.1, uv.y * 1.9 + uSeed * 2.3));
        float n2 = fbm(vec2(uv.x * 6.4 - drift * 1.45 - uWindDir.y * 0.4 + uSeed * 7.7, uv.y * 3.1 - uTime * 0.04));
        float wisp = n1 * 0.64 + n2 * 0.36;

        // Soft feathered ribbon silhouette (horizontally & vertically tapered, no hard quad border!)
        float edgeX = sin(clamp(uv.x, 0.0, 1.0) * 3.1415926);
        edgeX = pow(edgeX, 1.35);
        float vertProfile = smoothstep(0.0, 0.22, uv.y) * pow(1.0 - smoothstep(0.18, 1.0, uv.y), 1.55);
        float cloudMask = smoothstep(0.24, 0.78, wisp + vertProfile * 0.28);
        float camFade = smoothstep(uCamFadeNear * 0.45, uCamFadeNear * 1.9, vDistToCam);

        float alpha = edgeX * vertProfile * cloudMask * camFade * uOpacity;
        if (alpha < 0.004) discard;

        // Subtle sunlit/moonlit brightening toward upper mist curls
        vec3 col = uColor * (0.90 + 0.22 * wisp + 0.10 * (1.0 - uv.y));
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

export class WeatherAndBurstVfx {
  public group: THREE.Group;
  /** Subgroup hidden during planar lake reflections so rain/mist/glows never corrupt reflections. */
  public reflectionHiddenGroup: THREE.Group;

  private terrain: ITerrainSystem | null = null;

  // 1. Multi-Layer Depth-Faded Translucent Rain Streaks (custom GLSL quads — NO harsh 1px white LineSegments!)
  private rainMesh!: THREE.Mesh;
  private rainMat!: THREE.ShaderMaterial;
  private rainHeadPos!: Float32Array;
  private rainStreakDir!: Float32Array;
  private rainMeta!: Float32Array;
  private rainSeeds!: Float32Array;
  private rainMaxCount = 1100;
  private rainArea = 25;

  // 1b. Dynamic Raindrop Splash-Ring Ripples on ground & Mirrorwater Tarn (1 InstancedMesh!)
  private splashInstanced!: THREE.InstancedMesh;
  private splashRings: SplashRingSlot[] = [];
  private splashCursor = 0;
  private splashSpawnAccum = 0;
  private splashDummy = new THREE.Object3D();

  // 2. Subtle 3D Falling Alpine Snowflakes (visible when cold above snowline or snow weather!)
  private snowPoints!: THREE.Points;
  private snowMat!: THREE.ShaderMaterial;
  private snowPositions!: Float32Array;
  private snowSeeds!: Float32Array;
  private snowCount = 560;
  private snowArea = 19;

  // 3. Wispy Volumetric Low Valley Morning Mist Ribbons over Mirrorwater Tarn & Hollows
  private mistRibbons: Array<{
    mesh: THREE.Mesh;
    mat: THREE.ShaderMaterial;
    baseX: number;
    baseY: number;
    baseZ: number;
    phase: number;
    speed: number;
    baseScaleX: number;
    baseScaleY: number;
  }> = [];

  // 4. Sunlit Pollen Motes & Alpine Night Fireflies
  private pollenPoints!: THREE.Points;
  private pollenPositions!: Float32Array;
  private pollenCount = 200;
  private fireflyPoints!: THREE.Points;
  private fireflyPositions!: Float32Array;
  private fireflyCount = 68;

  // 5. Cold Visible Breath Vapor
  private breathPuffs: PuffParticle[] = [];
  private breathTimer = 0;
  private breathGeo = new THREE.PlaneGeometry(1, 1);

  // 6. Action & World Burst Pools
  private woodChips: WoodChipParticle[] = [];
  private chipGeo = new THREE.BoxGeometry(0.075, 0.022, 0.042);
  private chipMats: THREE.MeshStandardMaterial[];
  private burstPuffs: PuffParticle[] = [];
  private smokeTex: THREE.Texture;
  private sparkTex: THREE.Texture | null;
  private ripples: RingRipple[] = [];
  private rippleGeo = new THREE.RingGeometry(0.55, 0.85, 28);
  private discoveries: DiscoveryShimmerEffect[] = [];

  // Reusable color scratch (zero per-frame GC)
  private readonly _tmpColor = new THREE.Color();
  private readonly _tmpVec = new THREE.Vector3();

  constructor(
    smokeTex: THREE.Texture,
    sparkTex: THREE.Texture | null,
    woodMap: THREE.Texture | null,
    terrain?: ITerrainSystem | null
  ) {
    this.group = new THREE.Group();
    this.group.name = 'WeatherAndBurstVfx';
    this.reflectionHiddenGroup = new THREE.Group();
    this.reflectionHiddenGroup.name = 'ReflectionHiddenWeatherVfx';
    this.group.add(this.reflectionHiddenGroup);

    this.smokeTex = smokeTex;
    this.sparkTex = sparkTex;
    this.terrain = terrain ?? null;

    this.chipMats = [
      new THREE.MeshStandardMaterial({ color: 0xc79c6c, map: woodMap, roughness: 0.88 }),
      new THREE.MeshStandardMaterial({ color: 0x8b6542, map: woodMap, roughness: 0.92 }),
      new THREE.MeshStandardMaterial({ color: 0xb98f5e, map: woodMap, roughness: 0.86 }),
    ];

    this.buildRainSystem();
    this.buildRainSplashRipples();
    this.buildAlpineSnowSystem();
    this.buildValleyMistRibbons();
    this.buildPollenAndFireflies();
  }

  public setTerrain(terrain: ITerrainSystem | null): void {
    this.terrain = terrain;
  }

  /**
   * Toggles visibility of weather/mist/glow/burst effects so planar lake reflections stay crystal clean.
   */
  public setHiddenInReflection(hidden: boolean): void {
    this.reflectionHiddenGroup.visible = !hidden;
  }

  public getReflectionHiddenGroup(): THREE.Group {
    return this.reflectionHiddenGroup;
  }

  // ===========================================================================
  // BUILDERS
  // ===========================================================================

  /**
   * Multi-layer depth-faded translucent rain streaks (soft tapered alpha gradient in GLSL — ZERO white LineSegments!).
   */
  private buildRainSystem(): void {
    const count = this.rainMaxCount;
    this.rainHeadPos = new Float32Array(count * 4 * 3);
    this.rainStreakDir = new Float32Array(count * 4 * 4); // xyz = tail offset vector, w = widthScale
    this.rainMeta = new Float32Array(count * 4 * 4); // x = layer(0..1), y = alphaSeed, z = length, w = unused
    this.rainSeeds = new Float32Array(count * 4);

    const positions = new Float32Array(count * 4 * 3);
    const cornerUv = new Float32Array(count * 4 * 2);
    const indices = new Uint32Array(count * 6);

    for (let i = 0; i < count; i++) {
      const sIdx = i * 4;
      this.rainSeeds[sIdx] = (Math.random() - 0.5) * this.rainArea * 2;
      this.rainSeeds[sIdx + 1] = Math.random() * 22;
      this.rainSeeds[sIdx + 2] = (Math.random() - 0.5) * this.rainArea * 2;
      // Depth layer [0..1]: 0 = distant soft veil, 0.5 = mid crisp rain, 1.0 = near shimmering drops
      this.rainSeeds[sIdx + 3] = Math.random();

      const vBase = i * 4;
      // Quad UVs: u in {0,1} across width, v in {0,1} from tip to tail
      cornerUv[(vBase + 0) * 2] = 0;
      cornerUv[(vBase + 0) * 2 + 1] = 0;
      cornerUv[(vBase + 1) * 2] = 1;
      cornerUv[(vBase + 1) * 2 + 1] = 0;
      cornerUv[(vBase + 2) * 2] = 0;
      cornerUv[(vBase + 2) * 2 + 1] = 1;
      cornerUv[(vBase + 3) * 2] = 1;
      cornerUv[(vBase + 3) * 2 + 1] = 1;

      const iBase = i * 6;
      indices[iBase + 0] = vBase + 0;
      indices[iBase + 1] = vBase + 1;
      indices[iBase + 2] = vBase + 2;
      indices[iBase + 3] = vBase + 1;
      indices[iBase + 4] = vBase + 3;
      indices[iBase + 5] = vBase + 2;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(cornerUv, 2));
    geo.setAttribute('aHeadPos', new THREE.BufferAttribute(this.rainHeadPos, 3));
    geo.setAttribute('aStreakDir', new THREE.BufferAttribute(this.rainStreakDir, 4));
    geo.setAttribute('aRainMeta', new THREE.BufferAttribute(this.rainMeta, 4));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));

    this.rainMat = new THREE.ShaderMaterial({
      uniforms: {
        uOpacity: { value: 0.0 },
        uRainColorNear: { value: new THREE.Color(0.76, 0.84, 0.92) },
        uRainColorFar: { value: new THREE.Color(0.45, 0.54, 0.64) },
        uWindDir: { value: new THREE.Vector2(0.8, 0.5) },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aHeadPos;
        attribute vec4 aStreakDir;
        attribute vec4 aRainMeta;

        varying vec2 vUv;
        varying float vViewDist;
        varying float vLayer;
        varying float vAlphaSeed;

        void main() {
          vUv = uv;
          vLayer = aRainMeta.x;
          vAlphaSeed = aRainMeta.y;

          vec3 streakVec = aStreakDir.xyz;
          float widthScale = aStreakDir.w;
          vec3 worldAnchor = aHeadPos + streakVec * uv.y;

          vec3 viewDir = normalize(cameraPosition - worldAnchor);
          vec3 sideVec = normalize(cross(streakVec, viewDir));
          // Gentle slight widening away from camera for soft bokeh rain look
          float camDist = length(cameraPosition - worldAnchor);
          float w = widthScale * (0.78 + 0.045 * clamp(camDist, 0.0, 22.0));
          vec3 worldPos = worldAnchor + sideVec * (uv.x - 0.5) * w;

          vViewDist = camDist;
          gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        varying float vViewDist;
        varying float vLayer;
        varying float vAlphaSeed;

        uniform float uOpacity;
        uniform vec3 uRainColorNear;
        uniform vec3 uRainColorFar;

        void main() {
          if (uOpacity <= 0.005) discard;

          // Soft silky tapered horizontal profile (ZERO hard 1px MS-Paint line!)
          float dx = (vUv.x - 0.5) * 2.0;
          float horiz = exp(-dx * dx * 3.8);

          // Natural raindrop streak vertical gradient: crisp subtle head tapering gently down tail
          float vert = smoothstep(0.0, 0.14, vUv.y) * pow(1.0 - vUv.y, 1.45);
          // Slight bright specular bead near leading drop tip
          float headGlint = exp(-pow((vUv.y - 0.12) * 8.5, 2.0)) * horiz * 0.32;

          // Depth-of-field & atmospheric distance fade: dark/soft far, crisp near, gentle lens fade < 1.4m
          float nearFade = smoothstep(0.55, 2.1, vViewDist);
          float farFade = 1.0 - smoothstep(10.5, 27.5, vViewDist);
          float depthCurve = nearFade * farFade;

          // Darker / softer in background, crisp delicate silver-blue near camera
          float nearFactor = 1.0 - smoothstep(2.5, 19.0, vViewDist);
          vec3 col = mix(uRainColorFar, uRainColorNear, nearFactor);
          // Subtle natural variation between distant fine drizzle and crisp foreground drops
          float layerAlpha = mix(0.36, 0.85, vLayer) * (0.72 + 0.28 * vAlphaSeed);
          col *= (0.78 + 0.34 * nearFactor);

          float alpha = (horiz * vert + headGlint) * depthCurve * layerAlpha * uOpacity;
          if (alpha < 0.004) discard;

          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
    });

    this.rainMesh = new THREE.Mesh(geo, this.rainMat);
    this.rainMesh.frustumCulled = false;
    this.rainMesh.visible = false;
    this.rainMesh.renderOrder = 5;
    this.reflectionHiddenGroup.add(this.rainMesh);
  }

  /**
   * Pooled raindrop splash-ring ripples on ground & Mirrorwater Tarn surface (single InstancedMesh, 1 Draw Call!).
   */
  private buildRainSplashRipples(): void {
    const maxSplashes = 34;
    const ringGeo = new THREE.RingGeometry(0.68, 0.98, 16);
    ringGeo.rotateX(-Math.PI / 2);

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uOpacity: { value: 0.0 },
        uColor: { value: new THREE.Color(0.76, 0.85, 0.92) },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying float vDistToCam;
        void main() {
          vUv = uv;
          #ifdef USE_INSTANCING
            vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
          #else
            vec4 wp = modelMatrix * vec4(position, 1.0);
          #endif
          vDistToCam = length(cameraPosition - wp.xyz);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        varying float vDistToCam;
        uniform float uOpacity;
        uniform vec3 uColor;
        void main() {
          vec2 p = (vUv - 0.5) * 2.0;
          float r = length(p);
          float ring = smoothstep(0.42, 0.74, r) * (1.0 - smoothstep(0.76, 1.0, r));
          float nearFade = smoothstep(0.6, 1.8, vDistToCam) * (1.0 - smoothstep(11.0, 18.0, vDistToCam));
          float alpha = ring * nearFade * uOpacity;
          if (alpha < 0.004) discard;
          gl_FragColor = vec4(uColor, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      toneMapped: false,
    });

    this.splashInstanced = new THREE.InstancedMesh(ringGeo, mat, maxSplashes);
    this.splashInstanced.frustumCulled = false;
    this.splashInstanced.visible = false;
    this.splashInstanced.renderOrder = 4;

    this.splashDummy.scale.setScalar(0.001);
    this.splashDummy.updateMatrix();
    for (let i = 0; i < maxSplashes; i++) {
      this.splashRings.push({ x: 0, y: -100, z: 0, age: 1, maxAge: 0.48, active: false });
      this.splashInstanced.setMatrixAt(i, this.splashDummy.matrix);
    }
    this.splashInstanced.instanceMatrix.needsUpdate = true;
    this.reflectionHiddenGroup.add(this.splashInstanced);
  }

  /**
   * Subtle 3D falling alpine snowflakes (delicate crystalline GLSL particles for Frostspire Summit & snow weather!).
   */
  private buildAlpineSnowSystem(): void {
    const count = this.snowCount;
    this.snowPositions = new Float32Array(count * 3);
    this.snowSeeds = new Float32Array(count * 3); // x = speedMult, y = flutterPhase, z = sizeMult

    for (let i = 0; i < count; i++) {
      this.snowPositions[i * 3] = (Math.random() - 0.5) * this.snowArea * 2;
      this.snowPositions[i * 3 + 1] = Math.random() * 15;
      this.snowPositions[i * 3 + 2] = (Math.random() - 0.5) * this.snowArea * 2;
      this.snowSeeds[i * 3] = 0.65 + Math.random() * 0.85;
      this.snowSeeds[i * 3 + 1] = Math.random() * Math.PI * 2;
      this.snowSeeds[i * 3 + 2] = 0.6 + Math.random() * 0.9;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.snowPositions, 3));
    geo.setAttribute('aSnowSeed', new THREE.BufferAttribute(this.snowSeeds, 3));

    this.snowMat = new THREE.ShaderMaterial({
      uniforms: {
        uOpacity: { value: 0.0 },
        uPixelScale: { value: 1.0 },
        uTint: { value: new THREE.Color(0.94, 0.97, 1.0) },
        uTime: { value: 0 },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aSnowSeed;
        uniform float uPixelScale;
        uniform float uTime;

        varying float vDist;
        varying float vSeed;
        varying float vGlint;

        void main() {
          vec3 wp = (modelMatrix * vec4(position, 1.0)).xyz;
          vec4 mvPos = viewMatrix * vec4(wp, 1.0);
          float camDist = length(cameraPosition - wp);
          vDist = camDist;
          vSeed = aSnowSeed.y;
          vGlint = 0.78 + 0.22 * sin(uTime * 2.8 + aSnowSeed.y * 4.5);

          float baseSize = aSnowSeed.z * (0.042 + 0.022 * smoothstep(1.5, 16.0, camDist)) * uPixelScale;
          gl_PointSize = clamp(baseSize * 380.0 / max(-mvPos.z, 0.35), 1.5, 15.0);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        uniform vec3 uTint;

        varying float vDist;
        varying float vSeed;
        varying float vGlint;

        void main() {
          if (uOpacity <= 0.005) discard;
          vec2 p = (gl_PointCoord - 0.5) * 2.0;
          float r = length(p);
          if (r >= 1.0) discard;

          // Delicate soft crystalline 6-point alpine snowflake + soft bokeh halo
          float ang = atan(p.y, p.x) + vSeed;
          float crystal = 0.76 + 0.24 * cos(ang * 6.0);
          float softDisc = pow(1.0 - r, 1.65) * mix(1.0, crystal, 0.55);
          float nearFade = smoothstep(0.55, 1.9, vDist);
          float farFade = 1.0 - smoothstep(12.0, 22.0, vDist);

          float alpha = softDisc * nearFade * farFade * uOpacity * vGlint;
          if (alpha < 0.004) discard;
          gl_FragColor = vec4(uTint, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
      toneMapped: false,
    });

    this.snowPoints = new THREE.Points(geo, this.snowMat);
    this.snowPoints.frustumCulled = false;
    this.snowPoints.visible = false;
    this.snowPoints.renderOrder = 6;
    this.reflectionHiddenGroup.add(this.snowPoints);
  }

  /**
   * Wispy volumetric valley mist ribbons skimming Mirrorwater Tarn & western alpine hollows.
   */
  private buildValleyMistRibbons(): void {
    const mistGeo = new THREE.PlaneGeometry(1, 1);
    const anchors: Array<{ x: number; y: number; z: number; sx: number; sz: number }> = [
      // Skimming Mirrorwater Tarn glassy surface (iconic morning mountain lake mist!)
      { x: 26, y: 0.52, z: -18, sx: 48, sz: 5.2 },
      { x: 14, y: 0.72, z: -5, sx: 38, sz: 4.4 },
      { x: 38, y: 0.62, z: -24, sx: 42, sz: 4.8 },
      { x: 22, y: 1.05, z: -30, sx: 44, sz: 5.6 },
      { x: 8, y: 0.68, z: -24, sx: 34, sz: 4.2 },
      { x: 32, y: 0.58, z: 1, sx: 34, sz: 4.0 },
      // Drifting through western Standing Stones hollow & mountain creek valley
      { x: -52, y: 9.6, z: -20, sx: 32, sz: 4.5 },
      { x: -26, y: 4.1, z: -54, sx: 34, sz: 4.6 },
      { x: -8, y: 2.5, z: -44, sx: 32, sz: 4.4 },
      { x: -18, y: 4.0, z: 12, sx: 28, sz: 3.8 },
      { x: 30, y: 3.4, z: -38, sx: 30, sz: 4.2 },
    ];

    for (let i = 0; i < 20; i++) {
      const a = anchors[i % anchors.length];
      const mat = createValleyMistMaterial(i * 1.73 + 0.5);
      const mesh = new THREE.Mesh(mistGeo, mat);
      const bx = a.x + (Math.random() - 0.5) * 12;
      const by = a.y + Math.random() * 0.35;
      const bz = a.z + (Math.random() - 0.5) * 10;
      const sx = a.sx * (0.78 + Math.random() * 0.42);
      const sy = a.sz * (0.8 + Math.random() * 0.35);
      mesh.position.set(bx, by, bz);
      mesh.rotation.set(-Math.PI * 0.42 + (Math.random() - 0.5) * 0.14, Math.random() * Math.PI, (Math.random() - 0.5) * 0.08);
      mesh.scale.set(sx, sy, 1);
      this.reflectionHiddenGroup.add(mesh);

      this.mistRibbons.push({
        mesh,
        mat,
        baseX: bx,
        baseY: by,
        baseZ: bz,
        phase: Math.random() * Math.PI * 2,
        speed: 0.16 + Math.random() * 0.22,
        baseScaleX: sx,
        baseScaleY: sy,
      });
    }
  }

  private buildPollenAndFireflies(): void {
    // Sunlit alpine pollen motes drifting across valley & lake meadows
    this.pollenPositions = new Float32Array(this.pollenCount * 3);
    for (let i = 0; i < this.pollenCount; i++) {
      this.pollenPositions[i * 3] = -36 + Math.random() * 86;
      this.pollenPositions[i * 3 + 1] = 1.2 + Math.random() * 9.5;
      this.pollenPositions[i * 3 + 2] = -26 + Math.random() * 78;
    }
    const pollenGeo = new THREE.BufferGeometry();
    pollenGeo.setAttribute('position', new THREE.BufferAttribute(this.pollenPositions, 3));
    this.pollenPoints = new THREE.Points(
      pollenGeo,
      new THREE.PointsMaterial({
        color: new THREE.Color(1.35, 1.22, 0.82),
        map: this.sparkTex,
        size: 0.12,
        transparent: true,
        opacity: 0.0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.reflectionHiddenGroup.add(this.pollenPoints);

    // Calm night fireflies hovering gently around lakeside reeds & valley floor
    this.fireflyPositions = new Float32Array(this.fireflyCount * 3);
    for (let i = 0; i < this.fireflyCount; i++) {
      if (i < 38) {
        const a = Math.random() * Math.PI * 2;
        const r = 0.96 + Math.random() * 0.32;
        this.fireflyPositions[i * 3] = WORLD_CONFIG.LAKE_CENTER.x + Math.cos(a) * WORLD_CONFIG.LAKE_RADIUS_X * r;
        this.fireflyPositions[i * 3 + 1] = 0.6 + Math.random() * 2.2;
        this.fireflyPositions[i * 3 + 2] = WORLD_CONFIG.LAKE_CENTER.z + Math.sin(a) * WORLD_CONFIG.LAKE_RADIUS_Z * r;
      } else {
        this.fireflyPositions[i * 3] = -28 + Math.random() * 48;
        this.fireflyPositions[i * 3 + 1] = 2.2 + Math.random() * 3.5;
        this.fireflyPositions[i * 3 + 2] = 6 + Math.random() * 40;
      }
    }
    const ffGeo = new THREE.BufferGeometry();
    ffGeo.setAttribute('position', new THREE.BufferAttribute(this.fireflyPositions, 3));
    this.fireflyPoints = new THREE.Points(
      ffGeo,
      new THREE.PointsMaterial({
        color: new THREE.Color(1.45, 1.95, 0.68),
        map: this.sparkTex,
        size: 0.17,
        transparent: true,
        opacity: 0.0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.reflectionHiddenGroup.add(this.fireflyPoints);
  }

  // ===========================================================================
  // PUBLIC BURST SPAWNERS
  // ===========================================================================

  public spawnWoodChips(pos: Vec3, dir: Vec3, count = 12): void {
    const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
    const nx = dir.x / len;
    const ny = dir.y / len;
    const nz = dir.z / len;
    const n = Math.max(4, Math.min(32, count));

    for (let i = 0; i < n; i++) {
      const mat = this.chipMats[i % this.chipMats.length];
      const mesh = new THREE.Mesh(this.chipGeo, mat);
      const sc = 0.65 + Math.random() * 0.9;
      mesh.scale.set(sc, sc, sc);
      mesh.position.set(
        pos.x + (Math.random() - 0.5) * 0.28,
        pos.y + (Math.random() - 0.5) * 0.24,
        pos.z + (Math.random() - 0.5) * 0.28
      );
      mesh.rotation.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
      mesh.castShadow = false;
      this.reflectionHiddenGroup.add(mesh);

      this.woodChips.push({
        mesh,
        vel: new THREE.Vector3(
          nx * (1.4 + Math.random() * 2.4) + (Math.random() - 0.5) * 2.2,
          ny * 1.4 + 1.2 + Math.random() * 2.2,
          nz * (1.4 + Math.random() * 2.4) + (Math.random() - 0.5) * 2.2
        ),
        rotVel: new THREE.Vector3(
          (Math.random() - 0.5) * 14,
          (Math.random() - 0.5) * 14,
          (Math.random() - 0.5) * 14
        ),
        life: 0,
        maxLife: 0.85 + Math.random() * 0.65,
        scale: sc,
      });
    }

    // Subtle sawdust puff at impact point
    this.addPuff(
      pos.x,
      pos.y,
      pos.z,
      (Math.random() - 0.5) * 0.6,
      0.55,
      (Math.random() - 0.5) * 0.6,
      0.45,
      0.25,
      0.95,
      0.42,
      0xc4a984
    );
  }

  public spawnTreeFallBurst(pos: Vec3): void {
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2 + Math.random() * 0.3;
      const r = 0.4 + Math.random() * 1.8;
      this.addPuff(
        pos.x + Math.cos(a) * r,
        pos.y + 0.25 + Math.random() * 0.8,
        pos.z + Math.sin(a) * r,
        Math.cos(a) * (1.2 + Math.random() * 1.8),
        0.6 + Math.random() * 1.1,
        Math.sin(a) * (1.2 + Math.random() * 1.8),
        1.6 + Math.random() * 1.1,
        0.75 + Math.random() * 0.5,
        2.8 + Math.random() * 1.4,
        0.45,
        i % 2 === 0 ? 0xa89b84 : 0x6e7b5e
      );
    }
    this.spawnWoodChips({ x: pos.x, y: pos.y + 0.35, z: pos.z }, { x: 0, y: 1, z: 0 }, 18);
  }

  public spawnSmokeBurst(pos: Vec3): void {
    for (let i = 0; i < 8; i++) {
      this.addPuff(
        pos.x + (Math.random() - 0.5) * 0.5,
        pos.y + 0.2 + Math.random() * 0.4,
        pos.z + (Math.random() - 0.5) * 0.5,
        (Math.random() - 0.5) * 0.65,
        0.85 + Math.random() * 0.95,
        (Math.random() - 0.5) * 0.65,
        2.2 + Math.random() * 1.2,
        0.5 + Math.random() * 0.4,
        2.4 + Math.random() * 1.2,
        0.42,
        0x8f9296
      );
    }
  }

  public spawnRipple(pos: Vec3): void {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xdff2f7,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(this.rippleGeo, mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(pos.x, Math.max(pos.y, WORLD_CONFIG.LAKE_LEVEL + 0.025), pos.z);
    mesh.scale.set(0.25, 0.25, 1);
    this.reflectionHiddenGroup.add(mesh);

    this.ripples.push({
      mesh,
      mat,
      life: 0,
      maxLife: 1.85,
      startScale: 0.25,
      endScale: 3.4,
    });
  }

  /**
   * Subtle, poetic grounded golden spark & delicate moss-light shimmer when discovering landmarks!
   * STRICTLY replaces the deleted 6.5m yellow cylinder:
   * - Max height 1.3m (NO CylinderGeometry!)
   * - Soft radial falloff, strict depth test (depthTest: true)
   * - Fades to zero within 3.5m of camera (NEVER obscures viewport!)
   * - Lasts 2.2s
   */
  public spawnDiscoveryGlow(pos: Vec3): void {
    // Keep concurrent discovery shimmer count strictly bounded
    if (this.discoveries.length >= 4) {
      const oldest = this.discoveries.shift()!;
      this.disposeDiscoveryEffect(oldest);
    }

    const grp = new THREE.Group();
    grp.name = 'GroundedDiscoveryShimmer';
    grp.position.set(pos.x, pos.y, pos.z);

    // 1. Delicate grounded moss-light shimmer disc (flat on ground y=0.06, max radius 1.65m)
    const groundGeo = new THREE.PlaneGeometry(3.3, 3.3);
    groundGeo.rotateX(-Math.PI / 2);
    groundGeo.translate(0, 0.06, 0);

    const groundMat = new THREE.ShaderMaterial({
      uniforms: {
        uLife: { value: 0.0 },
        uCamFade: { value: 0.0 },
        uOpacity: { value: 0.0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        uniform float uLife;
        uniform float uCamFade;
        uniform float uOpacity;
        void main() {
          vec2 p = (vUv - 0.5) * 2.0;
          float r = length(p);
          if (r >= 1.0) discard;
          float softFalloff = pow(1.0 - r, 2.2);
          float shimmer = 0.84 + 0.16 * sin(r * 11.0 - uLife * 5.0);
          // Poetic moss-emerald -> soft warm gold grounded aura (restrained, never blinding!)
          vec3 mossGold = mix(vec3(0.45, 0.72, 0.36), vec3(1.45, 1.08, 0.42), pow(1.0 - r, 1.4));
          float alpha = softFalloff * shimmer * uCamFade * uOpacity * 0.42;
          gl_FragColor = vec4(mossGold, alpha);
        }
      `,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const groundDisc = new THREE.Mesh(groundGeo, groundMat);
    groundDisc.renderOrder = 4;
    grp.add(groundDisc);

    // 2. Delicate expanding hairline golden-moss ripple ring right on the earth
    const ringGeo = new THREE.RingGeometry(0.72, 0.96, 32);
    ringGeo.rotateX(-Math.PI / 2);
    ringGeo.translate(0, 0.09, 0);

    const ringMat = new THREE.ShaderMaterial({
      uniforms: {
        uLife: { value: 0.0 },
        uCamFade: { value: 0.0 },
        uOpacity: { value: 0.0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        uniform float uLife;
        uniform float uCamFade;
        uniform float uOpacity;
        void main() {
          vec2 p = (vUv - 0.5) * 2.0;
          float r = length(p);
          float ring = smoothstep(0.55, 0.78, r) * (1.0 - smoothstep(0.82, 1.0, r));
          vec3 col = vec3(1.85, 1.42, 0.62);
          gl_FragColor = vec4(col, ring * uCamFade * uOpacity * 0.45);
        }
      `,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.renderOrder = 4;
    grp.add(ringMesh);

    // 3. Grounded delicate floating golden spark motes (strictly capped at max height 1.25m!)
    const sparkCount = 26;
    const sparkPos = new Float32Array(sparkCount * 3);
    const sparkSeeds = new Float32Array(sparkCount * 3);
    for (let i = 0; i < sparkCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 0.18 + Math.random() * 1.15;
      sparkPos[i * 3] = Math.cos(a) * r;
      sparkPos[i * 3 + 1] = 0.08 + Math.random() * 0.95;
      sparkPos[i * 3 + 2] = Math.sin(a) * r;
      sparkSeeds[i * 3] = 0.4 + Math.random() * 0.8; // rise speed
      sparkSeeds[i * 3 + 1] = Math.random() * Math.PI * 2; // sway phase
      sparkSeeds[i * 3 + 2] = 0.65 + Math.random() * 0.65; // size
    }

    const sparkGeo = new THREE.BufferGeometry();
    sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3));
    sparkGeo.setAttribute('aSparkSeed', new THREE.BufferAttribute(sparkSeeds, 3));

    const sparkMat = new THREE.ShaderMaterial({
      uniforms: {
        uCamFade: { value: 0.0 },
        uOpacity: { value: 0.0 },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aSparkSeed;
        varying float vHeightNorm;
        varying float vSeed;
        varying float vDist;
        void main() {
          vHeightNorm = clamp(position.y / 1.3, 0.0, 1.0);
          vSeed = aSparkSeed.y;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vDist = length(mvPos.xyz);
          float size = aSparkSeed.z * 0.085 * (1.0 - vHeightNorm * 0.45);
          gl_PointSize = clamp(size * 340.0 / max(-mvPos.z, 0.4), 1.5, 11.0);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uCamFade;
        uniform float uOpacity;
        varying float vHeightNorm;
        varying float vSeed;
        varying float vDist;
        void main() {
          vec2 p = (gl_PointCoord - 0.5) * 2.0;
          float r = length(p);
          if (r >= 1.0) discard;
          float core = pow(1.0 - r, 2.0);
          float twinkle = 0.72 + 0.28 * sin(vSeed * 4.0 + vHeightNorm * 12.0);
          vec3 col = mix(vec3(2.2, 1.75, 0.72), vec3(1.65, 1.05, 0.38), vHeightNorm);
          float alpha = core * (1.0 - smoothstep(0.65, 1.0, vHeightNorm)) * uCamFade * uOpacity * twinkle * 0.82;
          if (alpha < 0.004) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });

    const sparks = new THREE.Points(sparkGeo, sparkMat);
    sparks.renderOrder = 5;
    grp.add(sparks);

    this.reflectionHiddenGroup.add(grp);

    this.discoveries.push({
      group: grp,
      groundMat,
      ringMat,
      sparks,
      sparkMat,
      sparkPos,
      sparkSeeds,
      origin: new THREE.Vector3(pos.x, pos.y, pos.z),
      life: 0,
      maxLife: 2.2,
    });
  }

  private disposeDiscoveryEffect(d: DiscoveryShimmerEffect): void {
    this.reflectionHiddenGroup.remove(d.group);
    d.group.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.Points) {
        o.geometry.dispose();
        (o.material as THREE.Material).dispose();
      }
    });
  }

  private addPuff(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    maxLife: number,
    startScale: number,
    endScale: number,
    startOpacity: number,
    colorHex: number
  ): void {
    const mat = new THREE.MeshBasicMaterial({
      map: this.smokeTex,
      color: colorHex,
      transparent: true,
      opacity: startOpacity,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.breathGeo, mat);
    mesh.position.set(x, y, z);
    mesh.scale.set(startScale, startScale, 1);
    this.reflectionHiddenGroup.add(mesh);

    this.burstPuffs.push({
      mesh,
      mat,
      vel: new THREE.Vector3(vx, vy, vz),
      life: 0,
      maxLife,
      startScale,
      endScale,
      startOpacity,
    });
  }

  // ===========================================================================
  // PER-FRAME UPDATE
  // ===========================================================================

  public update(
    dt: number,
    elapsed: number,
    atmo: AtmosphereState,
    player: PlayerTransform,
    cameraPos: THREE.Vector3,
    quality: QualityPreset,
    ambientTempCOverride?: number
  ): void {
    this.updateRainAndSplashes(dt, atmo, player, cameraPos, quality);
    this.updateAlpineSnow(dt, elapsed, atmo, player, cameraPos, quality, ambientTempCOverride);
    this.updateValleyMist(dt, elapsed, atmo);
    this.updatePollenAndFireflies(dt, elapsed, atmo, quality);
    this.updateBreathVapor(dt, atmo, player);
    this.updateBurstsAndEffects(dt, elapsed, atmo, cameraPos);
  }

  /**
   * Updates multi-layer depth-faded translucent rain streaks + dynamic ground/water splash-ring ripples!
   */
  private updateRainAndSplashes(
    dt: number,
    atmo: AtmosphereState,
    player: PlayerTransform,
    cameraPos: THREE.Vector3,
    quality: QualityPreset
  ): void {
    const intensity = atmo.rainIntensity;
    const raining = intensity > 0.02 && !atmo.isUnderwater && !player.inShelter;
    this.rainMesh.visible = raining;
    this.splashInstanced.visible = raining;

    if (!raining) {
      // Clear any fading splash rings cleanly
      if (this.splashSpawnAccum > 0) {
        this.splashSpawnAccum = 0;
        for (let i = 0; i < this.splashRings.length; i++) {
          if (this.splashRings[i].active) {
            this.splashRings[i].active = false;
            this.splashDummy.position.set(0, -100, 0);
            this.splashDummy.scale.setScalar(0.001);
            this.splashDummy.updateMatrix();
            this.splashInstanced.setMatrixAt(i, this.splashDummy.matrix);
          }
        }
        this.splashInstanced.instanceMatrix.needsUpdate = true;
      }
      return;
    }

    const qualityMult = quality === 'ultra' ? 1.0 : quality === 'high' ? 0.74 : 0.46;
    const activeCount = Math.max(120, Math.floor(this.rainMaxCount * qualityMult * Math.max(0.28, intensity)));

    // Cool alpine translucent rain tint (softer, darker, more atmospheric at starry night — NEVER harsh white lines!)
    const nearMat = this.rainMat.uniforms.uRainColorNear.value;
    const farMat = this.rainMat.uniforms.uRainColorFar.value;
    if (atmo.isNight) {
      nearMat.setRGB(0.48, 0.58, 0.72);
      farMat.setRGB(0.20, 0.27, 0.38);
    } else if (atmo.weather === 'storm') {
      nearMat.setRGB(0.68, 0.76, 0.85);
      farMat.setRGB(0.36, 0.43, 0.52);
    } else {
      nearMat.setRGB(0.76, 0.84, 0.92);
      farMat.setRGB(0.44, 0.53, 0.63);
    }
    this.rainMat.uniforms.uOpacity.value = Math.min(0.46, intensity * 0.44);

    const fallSpeed = 18.5 + intensity * 8.5;
    const slantX = atmo.windDirX * (0.12 + atmo.windSpeed * 0.44);
    const slantZ = atmo.windDirZ * (0.12 + atmo.windSpeed * 0.44);

    const px = player.position.x;
    const py = player.position.y + 1.2;
    const pz = player.position.z;
    const halfH = 10.5;
    const fullH = 21.0;
    const span = this.rainArea * 2;

    const headPos = this.rainHeadPos;
    const streakDir = this.rainStreakDir;
    const meta = this.rainMeta;
    const seeds = this.rainSeeds;

    for (let i = 0; i < activeCount; i++) {
      const sIdx = i * 4;
      let ox = seeds[sIdx];
      let oy = seeds[sIdx + 1];
      let oz = seeds[sIdx + 2];
      const layer = seeds[sIdx + 3];

      // Multi-layer depth speeds (background drizzle falls slightly slower/softer than crisp near drops)
      const layerSpeed = (0.78 + layer * 0.45) * (0.9 + (i % 5) * 0.05);
      oy -= dt * fallSpeed * layerSpeed;
      ox += slantX * dt * fallSpeed * layerSpeed * 0.65;
      oz += slantZ * dt * fallSpeed * layerSpeed * 0.65;

      if (oy < -halfH) {
        oy += fullH;
        ox = (Math.random() - 0.5) * this.rainArea * 2;
        oz = (Math.random() - 0.5) * this.rainArea * 2;
      }
      if (ox > this.rainArea) ox -= span;
      else if (ox < -this.rainArea) ox += span;
      if (oz > this.rainArea) oz -= span;
      else if (oz < -this.rainArea) oz += span;

      seeds[sIdx] = ox;
      seeds[sIdx + 1] = oy;
      seeds[sIdx + 2] = oz;

      const wx = px + ox;
      const wy = py + oy;
      const wz = pz + oz;

      const streakLen = (0.42 + intensity * 0.42 + atmo.windSpeed * 0.32) * (0.75 + layer * 0.55);
      const tx = -slantX * streakLen;
      const ty = streakLen;
      const tz = -slantZ * streakLen;
      // Subtle tapered width: delicate slender translucent streaks (NOT thick lines!)
      const widthScale = (0.022 + layer * 0.028) * (0.8 + intensity * 0.3);
      const alphaSeed = ((i * 37) % 100) / 100;

      const vBase = i * 4;
      for (let k = 0; k < 4; k++) {
        const vi = vBase + k;
        headPos[vi * 3] = wx;
        headPos[vi * 3 + 1] = wy;
        headPos[vi * 3 + 2] = wz;
        streakDir[vi * 4] = tx;
        streakDir[vi * 4 + 1] = ty;
        streakDir[vi * 4 + 2] = tz;
        streakDir[vi * 4 + 3] = widthScale;
        meta[vi * 4] = layer;
        meta[vi * 4 + 1] = alphaSeed;
        meta[vi * 4 + 2] = streakLen;
        meta[vi * 4 + 3] = 0;
      }
    }

    (this.rainMesh.geometry.attributes.aHeadPos as THREE.BufferAttribute).needsUpdate = true;
    (this.rainMesh.geometry.attributes.aStreakDir as THREE.BufferAttribute).needsUpdate = true;
    (this.rainMesh.geometry.attributes.aRainMeta as THREE.BufferAttribute).needsUpdate = true;
    this.rainMesh.geometry.setDrawRange(0, activeCount * 4);

    // Update dynamic ground & Mirrorwater Tarn splash-ring ripples!
    this.updateRainSplashRipples(dt, intensity, atmo, player, cameraPos, quality);
  }

  private updateRainSplashRipples(
    dt: number,
    intensity: number,
    atmo: AtmosphereState,
    player: PlayerTransform,
    cameraPos: THREE.Vector3,
    quality: QualityPreset
  ): void {
    const mat = this.splashInstanced.material as THREE.ShaderMaterial;
    const col = mat.uniforms.uColor.value as THREE.Color;
    if (atmo.isNight) col.setRGB(0.45, 0.55, 0.68);
    else col.setRGB(0.76, 0.84, 0.92);
    mat.uniforms.uOpacity.value = Math.min(0.36, intensity * 0.38);

    const spawnRate = (quality === 'balanced' ? 18 : 34) * intensity;
    this.splashSpawnAccum += dt * spawnRate;
    let matrixDirty = false;

    while (this.splashSpawnAccum >= 1.0) {
      this.splashSpawnAccum -= 1.0;
      const a = Math.random() * Math.PI * 2;
      const dist = 0.8 + Math.random() * 11.5;
      const sx = player.position.x + Math.cos(a) * dist;
      const sz = player.position.z + Math.sin(a) * dist;

      let sy = player.position.y;
      if (this.terrain) {
        const gy = this.terrain.getHeight(sx, sz);
        const wd = this.terrain.getWaterDepth(sx, sz);
        const ld = this.terrain.getLakeDistance(sx, sz);
        if (wd > 0.02 || ld < 0.2) {
          sy = WORLD_CONFIG.LAKE_LEVEL + 0.032;
        } else {
          sy = gy + 0.045;
        }
      } else {
        sy = Math.abs(sx - WORLD_CONFIG.LAKE_CENTER.x) < 34 && Math.abs(sz - WORLD_CONFIG.LAKE_CENTER.z) < 24
          ? WORLD_CONFIG.LAKE_LEVEL + 0.032
          : player.position.y + 0.04;
      }

      const slot = this.splashRings[this.splashCursor];
      slot.x = sx;
      slot.y = sy;
      slot.z = sz;
      slot.age = 0;
      slot.maxAge = 0.36 + Math.random() * 0.24;
      slot.active = true;
      this.splashCursor = (this.splashCursor + 1) % this.splashRings.length;
    }

    for (let i = 0; i < this.splashRings.length; i++) {
      const s = this.splashRings[i];
      if (!s.active) continue;
      s.age += dt;
      if (s.age >= s.maxAge) {
        s.active = false;
        this.splashDummy.position.set(0, -100, 0);
        this.splashDummy.scale.setScalar(0.001);
        this.splashDummy.updateMatrix();
        this.splashInstanced.setMatrixAt(i, this.splashDummy.matrix);
        matrixDirty = true;
        continue;
      }
      const t = s.age / s.maxAge;
      const sc = 0.05 + Math.pow(t, 0.72) * 0.44;
      this.splashDummy.position.set(s.x, s.y, s.z);
      this.splashDummy.rotation.set(0, 0, 0);
      this.splashDummy.scale.set(sc, 1, sc);
      this.splashDummy.updateMatrix();
      this.splashInstanced.setMatrixAt(i, this.splashDummy.matrix);
      matrixDirty = true;
    }

    void cameraPos;
    if (matrixDirty) {
      this.splashInstanced.instanceMatrix.needsUpdate = true;
    }
  }

  /**
   * Subtle 3D falling alpine snowflakes automatically visible when:
   * - ambientTempC < 3.0 && playerPos.y > 18, OR
   * - snow weather active, OR
   * - gentle high-altitude flurries near Frostspire Summit snowline (playerPos.y > 22.5)!
   */
  private updateAlpineSnow(
    dt: number,
    elapsed: number,
    atmo: AtmosphereState,
    player: PlayerTransform,
    cameraPos: THREE.Vector3,
    quality: QualityPreset,
    ambientTempCOverride?: number
  ): void {
    const extraAtmo = atmo as AtmosphereState & { ambientTempC?: number; snowIntensity?: number };
    const isSnowWeather = (atmo.weather as string) === 'snow' || (extraAtmo.snowIntensity ?? 0) > 0.05;

    // Estimate alpine ambient temp if caller didn't pass explicit ambientTempC yet
    const fallbackAmbientC =
      extraAtmo.ambientTempC !== undefined
        ? extraAtmo.ambientTempC
        : (() => {
            const dayCycle = Math.cos(((atmo.timeOfDay - 14.5) / 24) * Math.PI * 2);
            let t = 13.0 + dayCycle * 6.0 - Math.max(0, player.position.y) * 0.14;
            if (atmo.isNight) t -= 3.5;
            if (atmo.rainIntensity > 0.2) t -= 4.0;
            return t;
          })();

    const ambientTempC = ambientTempCOverride ?? fallbackAmbientC;
    const posY = player.position.y;

    // Spec trigger + high-summit Frostspire snowline diamond-dust flurries!
    const coldHighMountain = ambientTempC < 3.0 && posY > 18.0;
    const summitFlurries = posY > 22.5;
    const snowActive = !atmo.isUnderwater && !player.inShelter && (isSnowWeather || coldHighMountain || summitFlurries);

    this.snowPoints.visible = snowActive;
    if (!snowActive) return;

    // Intensity scales gracefully: gentle poetic flurries on Frostspire clear day -> lush swirling snow when < 3C or snow weather!
    let targetOpacity = 0.0;
    if (isSnowWeather) {
      targetOpacity = 0.85;
    } else if (coldHighMountain) {
      const coldFactor = THREE.MathUtils.clamp((3.0 - ambientTempC) / 6.0, 0.0, 1.0);
      const altFactor = THREE.MathUtils.clamp((posY - 18.0) / 12.0, 0.25, 1.0);
      targetOpacity = 0.42 + coldFactor * 0.35 + altFactor * 0.18;
    } else {
      // Subtle poetic wind-swept alpine snow flurries along Frostspire Summit snow cornices (y > 22.5m)
      const summitFactor = THREE.MathUtils.clamp((posY - 22.5) / 9.5, 0.0, 1.0);
      targetOpacity = 0.28 + summitFactor * 0.30;
    }

    const qCount =
      quality === 'ultra'
        ? Math.min(this.snowCount, Math.floor(this.snowCount * (0.55 + targetOpacity * 0.45)))
        : quality === 'high'
        ? Math.min(this.snowCount, Math.floor(this.snowCount * (0.42 + targetOpacity * 0.40)))
        : Math.min(this.snowCount, Math.floor(this.snowCount * 0.42));

    const tint = this.snowMat.uniforms.uTint.value as THREE.Color;
    if (atmo.isNight) {
      tint.setRGB(0.56, 0.68, 0.86);
      targetOpacity *= 0.68;
    } else {
      tint.setRGB(0.95, 0.97, 1.0);
    }
    this.snowMat.uniforms.uOpacity.value = targetOpacity;
    this.snowMat.uniforms.uTime.value = elapsed;
    this.snowMat.uniforms.uPixelScale.value = quality === 'balanced' ? 0.85 : 1.05;

    const px = cameraPos.x;
    const py = cameraPos.y - 1.0;
    const pz = cameraPos.z;
    const halfH = 7.5;
    const fullH = 15.0;
    const area = this.snowArea;
    const span = area * 2;
    const windBoost = 1.0 + atmo.windSpeed * 1.9;

    const pos = this.snowPositions;
    const seeds = this.snowSeeds;

    for (let i = 0; i < qCount; i++) {
      const i3 = i * 3;
      const spd = seeds[i3];
      const phase = seeds[i3 + 1];

      // Gentle fluttering descent + alpine wind gusts
      const fallSpeed = (0.95 + spd * 1.15) * (isSnowWeather ? 1.15 : 0.92);
      pos[i3 + 1] -= dt * fallSpeed;
      pos[i3] += (atmo.windDirX * windBoost * 1.15 + Math.sin(elapsed * 1.85 + phase) * 0.55) * dt;
      pos[i3 + 2] += (atmo.windDirZ * windBoost * 1.15 + Math.cos(elapsed * 1.55 + phase * 1.3) * 0.55) * dt;

      // Seamless toroidal wrap centered around player
      if (pos[i3 + 1] < py - halfH) {
        pos[i3 + 1] += fullH;
        pos[i3] = px + (Math.random() - 0.5) * span;
        pos[i3 + 2] = pz + (Math.random() - 0.5) * span;
      }
      const relX = pos[i3] - px;
      if (relX > area) pos[i3] -= span;
      else if (relX < -area) pos[i3] += span;
      const relZ = pos[i3 + 2] - pz;
      if (relZ > area) pos[i3 + 2] -= span;
      else if (relZ < -area) pos[i3 + 2] += span;
      const relY = pos[i3 + 1] - py;
      if (relY > halfH) pos[i3 + 1] -= fullH;
    }

    (this.snowPoints.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    this.snowPoints.geometry.setDrawRange(0, qCount);
  }

  private updateValleyMist(dt: number, elapsed: number, atmo: AtmosphereState): void {
    // Valley mist ribbons over Mirrorwater Tarn during dawn, misty weather, rain/storm, and calm cool nights
    const isDawn = !atmo.isNight && atmo.timeOfDay >= 5.3 && atmo.timeOfDay <= 8.6;
    let mistDensity = 0.0;
    if (atmo.isUnderwater) {
      mistDensity = 0.0;
    } else if (atmo.weather === 'misty') {
      mistDensity = atmo.isNight ? 0.34 : 0.44;
    } else if (isDawn && atmo.weather === 'clear') {
      mistDensity = 0.30;
    } else if (atmo.weather === 'rain' || atmo.weather === 'storm') {
      mistDensity = 0.28 * Math.max(0.5, atmo.weatherIntensity);
    } else if (atmo.isNight && atmo.weather === 'clear') {
      mistDensity = 0.18;
    }

    const mistColor = this._tmpColor;
    if (atmo.isNight) {
      mistColor.setRGB(0.22, 0.30, 0.44);
    } else if (isDawn && atmo.weather === 'clear') {
      mistColor.setRGB(0.98, 0.87, 0.76);
    } else if (atmo.weather === 'rain' || atmo.weather === 'storm') {
      mistColor.setRGB(0.58, 0.65, 0.72);
    } else {
      mistColor.setRGB(
        Math.min(1, atmo.fogColor[0] * 1.18),
        Math.min(1, atmo.fogColor[1] * 1.18),
        Math.min(1, atmo.fogColor[2] * 1.2)
      );
    }

    for (const r of this.mistRibbons) {
      r.mesh.visible = mistDensity > 0.01;
      if (!r.mesh.visible) continue;

      const drift = Math.sin(elapsed * r.speed + r.phase);
      r.mesh.position.x = r.baseX + drift * 4.4 + atmo.windDirX * Math.sin(elapsed * 0.22 + r.phase) * 1.6;
      r.mesh.position.z = r.baseZ + Math.cos(elapsed * r.speed * 0.8 + r.phase) * 3.5;
      r.mesh.position.y = r.baseY + Math.sin(elapsed * 0.42 + r.phase) * 0.16;
      r.mesh.scale.x = r.baseScaleX * (1.0 + Math.sin(elapsed * 0.28 + r.phase) * 0.09);
      r.mesh.scale.y = r.baseScaleY * (1.0 + Math.cos(elapsed * 0.35 + r.phase) * 0.07);

      const u = r.mat.uniforms;
      u.uTime.value = elapsed;
      u.uOpacity.value = mistDensity * (0.76 + 0.24 * Math.sin(elapsed * 0.52 + r.phase * 1.7));
      (u.uColor.value as THREE.Color).copy(mistColor);
      (u.uWindDir.value as THREE.Vector2).set(atmo.windDirX, atmo.windDirZ);
      u.uWindSpeed.value = atmo.windSpeed;
    }
    void dt;
  }

  private updatePollenAndFireflies(
    dt: number,
    elapsed: number,
    atmo: AtmosphereState,
    quality: QualityPreset
  ): void {
    // 1. Sunlit pollen motes on crisp daytime/dawn/golden-hour wilderness
    const pollenVis = !atmo.isNight && !atmo.isUnderwater && atmo.rainIntensity < 0.25 && atmo.sunIntensity > 0.6;
    this.pollenPoints.visible = pollenVis;
    if (pollenVis) {
      const mat = this.pollenPoints.material as THREE.PointsMaterial;
      mat.opacity = (1.0 - atmo.cloudCover * 0.55) * (1.0 - atmo.rainIntensity * 3.0) * 0.58;
      const count = quality === 'balanced' ? Math.floor(this.pollenCount * 0.5) : this.pollenCount;
      const pos = this.pollenPositions;
      for (let i = 0; i < count; i++) {
        let x = pos[i * 3];
        let y = pos[i * 3 + 1];
        let z = pos[i * 3 + 2];
        x += (atmo.windDirX * (0.25 + atmo.windSpeed * 0.65) + Math.sin(elapsed * 0.9 + i * 1.7) * 0.18) * dt;
        y += Math.sin(elapsed * 1.3 + i * 2.3) * 0.14 * dt;
        z += (atmo.windDirZ * (0.25 + atmo.windSpeed * 0.65) + Math.cos(elapsed * 0.8 + i * 1.4) * 0.18) * dt;
        if (x > 54) x -= 90;
        else if (x < -36) x += 90;
        if (z > 52) z -= 78;
        else if (z < -26) z += 78;
        if (y > 11) y = 1.4;
        else if (y < 0.6) y = 9.5;
        pos[i * 3] = x;
        pos[i * 3 + 1] = y;
        pos[i * 3 + 2] = z;
      }
      (this.pollenPoints.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      this.pollenPoints.geometry.setDrawRange(0, count);
    }

    // 2. Calm alpine night fireflies
    const ffVis = atmo.isNight && !atmo.isUnderwater && atmo.rainIntensity < 0.18;
    this.fireflyPoints.visible = ffVis;
    if (ffVis) {
      const mat = this.fireflyPoints.material as THREE.PointsMaterial;
      mat.opacity = (1.0 - atmo.rainIntensity * 4.0) * (0.65 + 0.25 * Math.sin(elapsed * 2.4));
      const pos = this.fireflyPositions;
      for (let i = 0; i < this.fireflyCount; i++) {
        pos[i * 3] += Math.sin(elapsed * 0.9 + i * 2.1) * 0.28 * dt;
        pos[i * 3 + 1] += Math.sin(elapsed * 1.6 + i * 3.7) * 0.16 * dt;
        pos[i * 3 + 2] += Math.cos(elapsed * 0.85 + i * 1.9) * 0.28 * dt;
      }
      (this.fireflyPoints.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  private updateBreathVapor(dt: number, atmo: AtmosphereState, player: PlayerTransform): void {
    const isChilly =
      !atmo.isUnderwater &&
      (atmo.isNight ||
        atmo.rainIntensity > 0.3 ||
        atmo.weather === 'misty' ||
        (atmo.timeOfDay >= 5.2 && atmo.timeOfDay <= 7.6) ||
        player.position.y > 19.0);

    if (!isChilly || player.inShelter) {
      this.breathTimer = Math.min(this.breathTimer, 0.5);
      return;
    }

    const breathInterval = player.sprinting ? 1.05 : 2.65;
    this.breathTimer -= dt;
    if (this.breathTimer <= 0) {
      this.breathTimer = breathInterval;

      const forwardX = -Math.sin(player.yaw);
      const forwardZ = -Math.cos(player.yaw);
      const mouthX = player.position.x + forwardX * 0.42;
      const mouthY = player.position.y + (player.crouching ? 1.18 : 1.56);
      const mouthZ = player.position.z + forwardZ * 0.42;

      const mat = new THREE.MeshBasicMaterial({
        map: this.smokeTex,
        color: atmo.isNight ? 0xaec2d6 : 0xe8eff4,
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.breathGeo, mat);
      mesh.position.set(mouthX, mouthY, mouthZ);
      mesh.scale.set(0.14, 0.14, 1);
      this.reflectionHiddenGroup.add(mesh);

      this.breathPuffs.push({
        mesh,
        mat,
        vel: new THREE.Vector3(
          forwardX * 0.85 + atmo.windDirX * 0.25,
          0.22,
          forwardZ * 0.85 + atmo.windDirZ * 0.25
        ),
        life: 0,
        maxLife: 1.35,
        startScale: 0.14,
        endScale: 0.82,
        startOpacity: 0.24,
      });
    }
  }

  private updateBurstsAndEffects(
    dt: number,
    elapsed: number,
    atmo: AtmosphereState,
    cameraPos: THREE.Vector3
  ): void {
    // 1. Flying tumbling wood chips
    for (let i = this.woodChips.length - 1; i >= 0; i--) {
      const c = this.woodChips[i];
      c.life += dt;
      if (c.life >= c.maxLife) {
        this.reflectionHiddenGroup.remove(c.mesh);
        this.woodChips.splice(i, 1);
        continue;
      }
      c.vel.y -= 11.5 * dt;
      c.mesh.position.addScaledVector(c.vel, dt);
      c.mesh.rotation.x += c.rotVel.x * dt;
      c.mesh.rotation.y += c.rotVel.y * dt;
      c.mesh.rotation.z += c.rotVel.z * dt;
      const groundY = c.mesh.position.y - 0.3;
      if (c.vel.y < 0 && c.mesh.position.y < groundY) {
        c.vel.y *= -0.35;
        c.vel.x *= 0.7;
        c.vel.z *= 0.7;
      }
      const fade = 1 - Math.pow(c.life / c.maxLife, 3);
      c.mesh.scale.setScalar(Math.max(0.01, c.scale * fade));
    }

    // 2. Burst & breath smoke/dust puffs
    const updatePuffList = (list: PuffParticle[], drag: number) => {
      for (let i = list.length - 1; i >= 0; i--) {
        const p = list[i];
        p.life += dt;
        if (p.life >= p.maxLife) {
          this.reflectionHiddenGroup.remove(p.mesh);
          p.mat.dispose();
          list.splice(i, 1);
          continue;
        }
        const t = p.life / p.maxLife;
        p.mesh.position.addScaledVector(p.vel, dt);
        p.vel.multiplyScalar(Math.max(0, 1 - drag * dt));
        p.mesh.scale.setScalar(THREE.MathUtils.lerp(p.startScale, p.endScale, Math.pow(t, 0.7)));
        p.mesh.lookAt(cameraPos);
        p.mat.opacity = p.startOpacity * Math.sin(Math.min(1, t * 5.0) * Math.PI * 0.5) * (1 - t);
      }
    };
    updatePuffList(this.burstPuffs, 1.4);
    updatePuffList(this.breathPuffs, 1.1);

    // 3. Expanding Mirrorwater Tarn ripples
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const r = this.ripples[i];
      r.life += dt;
      if (r.life >= r.maxLife) {
        this.reflectionHiddenGroup.remove(r.mesh);
        r.mat.dispose();
        this.ripples.splice(i, 1);
        continue;
      }
      const t = r.life / r.maxLife;
      const sc = THREE.MathUtils.lerp(r.startScale, r.endScale, Math.pow(t, 0.75));
      r.mesh.scale.set(sc, sc, 1);
      r.mat.opacity = (1 - t) * 0.54;
    }

    // 4. Subtle grounded golden spark & moss-light discovery shimmer (max height 1.3m, fades to 0 within 3.5m of camera, lasts 2.2s!)
    for (let i = this.discoveries.length - 1; i >= 0; i--) {
      const d = this.discoveries[i];
      d.life += dt;
      if (d.life >= d.maxLife) {
        this.disposeDiscoveryEffect(d);
        this.discoveries.splice(i, 1);
        continue;
      }

      const t = d.life / d.maxLife;
      // Strict fade to zero within 3.5m of camera (completely eliminates spawn camera obstruction!)
      const distToCam = this._tmpVec.copy(cameraPos).sub(d.origin).length();
      const horizDist = Math.hypot(cameraPos.x - d.origin.x, cameraPos.z - d.origin.z);
      const camFade =
        THREE.MathUtils.smoothstep(distToCam, 3.5, 4.6) *
        THREE.MathUtils.smoothstep(horizDist, 3.0, 4.0);

      const envFade = Math.sin(Math.min(1, t * 5.0) * Math.PI * 0.5) * Math.pow(1.0 - t, 1.15);
      const op = Math.max(0, envFade);

      d.groundMat.uniforms.uLife.value = t;
      d.groundMat.uniforms.uCamFade.value = camFade;
      d.groundMat.uniforms.uOpacity.value = op;

      d.ringMat.uniforms.uLife.value = t;
      d.ringMat.uniforms.uCamFade.value = camFade;
      d.ringMat.uniforms.uOpacity.value = op;

      d.sparkMat.uniforms.uCamFade.value = camFade;
      d.sparkMat.uniforms.uOpacity.value = op;

      // Delicate subtle expansion on ground disc & ring (max radius ~1.8m, NEVER tall!)
      const ringScale = 0.55 + t * 1.15;
      d.group.children[1].scale.set(ringScale, 1, ringScale);
      const discScale = 0.85 + t * 0.35;
      d.group.children[0].scale.set(discScale, 1, discScale);

      // Gentle rising golden sparks strictly clamped to max height 1.25m!
      const posAttr = d.sparks.geometry.attributes.position as THREE.BufferAttribute;
      const seeds = d.sparkSeeds;
      for (let k = 0; k < posAttr.count; k++) {
        const k3 = k * 3;
        let sy = d.sparkPos[k3 + 1] + dt * (0.34 + seeds[k3] * 0.32);
        let sx = d.sparkPos[k3] + (Math.sin(elapsed * 2.4 + seeds[k3 + 1]) * 0.12 + atmo.windDirX * 0.08) * dt;
        let sz = d.sparkPos[k3 + 2] + (Math.cos(elapsed * 2.1 + seeds[k3 + 1]) * 0.12 + atmo.windDirZ * 0.08) * dt;
        if (sy > 1.25) sy = 0.08;
        d.sparkPos[k3] = sx;
        d.sparkPos[k3 + 1] = sy;
        d.sparkPos[k3 + 2] = sz;
        posAttr.setXYZ(k, sx, sy, sz);
      }
      posAttr.needsUpdate = true;
    }
  }

  public clearAll(): void {
    for (const c of this.woodChips) this.reflectionHiddenGroup.remove(c.mesh);
    this.woodChips = [];
    for (const p of this.burstPuffs) {
      this.reflectionHiddenGroup.remove(p.mesh);
      p.mat.dispose();
    }
    this.burstPuffs = [];
    for (const p of this.breathPuffs) {
      this.reflectionHiddenGroup.remove(p.mesh);
      p.mat.dispose();
    }
    this.breathPuffs = [];
    for (const r of this.ripples) {
      this.reflectionHiddenGroup.remove(r.mesh);
      r.mat.dispose();
    }
    this.ripples = [];
    for (const d of this.discoveries) {
      this.disposeDiscoveryEffect(d);
    }
    this.discoveries = [];
  }
}
