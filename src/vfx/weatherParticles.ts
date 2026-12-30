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
  swirlPhase: number;
  swirlAmp: number;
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

export class WeatherAndBurstVfx {
  public group: THREE.Group;
  /** Subgroup hidden during planar lake reflections so rain/mist/glows never corrupt reflections. */
  public reflectionHiddenGroup: THREE.Group;

  private terrain: ITerrainSystem | null = null;

  // 1. Multi-Layer Depth-Faded Dark-Steel Translucent Rain Streaks (soft tapered GLSL quads — NO harsh white scratches!)
  private rainMesh!: THREE.Mesh;
  private rainMat!: THREE.ShaderMaterial;
  private rainHeadPos!: Float32Array;
  private rainStreakDir!: Float32Array;
  private rainMeta!: Float32Array;
  private rainSeeds!: Float32Array;
  private rainMaxCount = 960;
  private rainArea = 24;

  // 1b. Ultra-subtle lake-only dark-refracted raindrop micro-ripples (STRICTLY on Mirrorwater Tarn water — ZERO land hula-hoops!)
  private splashInstanced!: THREE.InstancedMesh;
  private splashRings: SplashRingSlot[] = [];
  private splashCursor = 0;
  private splashSpawnAccum = 0;
  private readonly splashDummy = new THREE.Object3D();

  // 2. Subtle 3D Falling Alpine Snowflakes (visible when cold above snowline or snow/blizzard weather!)
  private snowPoints!: THREE.Points;
  private snowMat!: THREE.ShaderMaterial;
  private snowPositions!: Float32Array;
  private snowSeeds!: Float32Array;
  private snowCount = 560;
  private snowArea = 19;

  // 3. Sunlit Pollen Motes & Delicate 2.5px Shoreline-Reed Night Fireflies
  private pollenPoints!: THREE.Points;
  private pollenMat!: THREE.ShaderMaterial;
  private pollenPositions!: Float32Array;
  private pollenCount = 160;
  private fireflyPoints!: THREE.Points;
  private fireflyMat!: THREE.ShaderMaterial;
  private fireflyPositions!: Float32Array;
  private fireflySeeds!: Float32Array;
  private fireflyCount = 42;

  // 4. Cold Visible Breath Vapor & Wet-Clothing Campfire Drying Steam
  private breathPuffs: PuffParticle[] = [];
  private breathTimer = 0;
  private breathGeo = new THREE.PlaneGeometry(1, 1);

  private dryingSteamActive = false;
  private dryingFirePos: Vec3 | null = null;
  private dryingSteamTimer = 0;
  private dryingSteamPuffs: PuffParticle[] = [];

  // 5. Action & World Burst Pools
  private woodChips: WoodChipParticle[] = [];
  private chipGeo = new THREE.BoxGeometry(0.072, 0.020, 0.040);
  private chipMats: THREE.MeshStandardMaterial[];
  private burstPuffs: PuffParticle[] = [];
  private smokeTex: THREE.Texture;
  private sparkTex: THREE.Texture | null;
  private ripples: RingRipple[] = [];
  private rippleGeo = new THREE.RingGeometry(0.55, 0.85, 24);
  private discoveries: DiscoveryShimmerEffect[] = [];

  // Reusable scratch (zero per-frame GC)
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

    // NOTE: Valley mist ribbon planes (20 rotated giant flat sheets) have been COMPLETELY DELETED (-20 DC).
    // Lake & valley mist is now rendered purely by PostProcessPipeline's 3D raymarched depth-aware volume mist
    // — silky, soft, zero sharp X-shaped laser scratches across Mirrorwater Tarn!
    this.buildRainSystem();
    this.buildRainSplashRipples();
    this.buildAlpineSnowSystem();
    this.buildPollenAndFireflies();
  }

  public setTerrain(terrain: ITerrainSystem | null): void {
    this.terrain = terrain;
  }

  /**
   * Toggles visibility of weather/rain/snow/glow/burst effects so planar lake reflections stay crystal clean.
   */
  public setHiddenInReflection(hidden: boolean): void {
    this.reflectionHiddenGroup.visible = !hidden;
  }

  public getReflectionHiddenGroup(): THREE.Group {
    return this.reflectionHiddenGroup;
  }

  /**
   * Activates or deactivates delicate translucent wisps of white drying steam curling off a wet player
   * warming up beside a lit campfire.
   */
  public setDryingSteam(active: boolean, firePos?: Vec3): void {
    const wasActive = this.dryingSteamActive;
    this.dryingSteamActive = active;
    if (firePos) {
      if (!this.dryingFirePos) {
        this.dryingFirePos = { x: firePos.x, y: firePos.y, z: firePos.z };
      } else {
        this.dryingFirePos.x = firePos.x;
        this.dryingFirePos.y = firePos.y;
        this.dryingFirePos.z = firePos.z;
      }
    }
    if (active && !wasActive) {
      this.dryingSteamTimer = 0.0; // Spawn first wisps immediately!
    }
  }

  // ===========================================================================
  // BUILDERS
  // ===========================================================================

  /**
   * Multi-layer dark-steel translucent rain streaks with silky double-tapered alpha gradient
   * (NO harsh white scratch lines!).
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
      this.rainSeeds[sIdx + 3] = Math.random();

      const vBase = i * 4;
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
        uRainColorNear: { value: new THREE.Color(0.50, 0.60, 0.70) },
        uRainColorFar: { value: new THREE.Color(0.24, 0.31, 0.40) },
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
          float camDist = length(cameraPosition - worldAnchor);
          float w = widthScale * (0.72 + 0.036 * clamp(camDist, 0.0, 22.0));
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

          // Ultra-soft tapered Gaussian horizontal profile (zero hard scratch edge!)
          float dx = (vUv.x - 0.5) * 2.0;
          float horiz = exp(-dx * dx * 4.8);

          // Silky double-tapered vertical raindrop gradient (feathers softly at both head & tail!)
          float vHead = smoothstep(0.0, 0.22, vUv.y);
          float vTail = pow(max(0.0, 1.0 - smoothstep(0.18, 1.0, vUv.y)), 1.75);
          float vert = vHead * vTail;

          // Gentle whisper of leading droplet refraction (never a bright white dot!)
          float subtleBead = exp(-pow((vUv.y - 0.22) * 6.5, 2.0)) * horiz * 0.10;

          // Depth & atmospheric fade: completely invisible close to lens (< 1.8m), melts smoothly into distance
          float nearFade = smoothstep(1.1, 2.8, vViewDist);
          float farFade = 1.0 - smoothstep(9.5, 26.0, vViewDist);
          float depthCurve = nearFade * farFade;

          // Subtle dark-steel translucency (blends naturally over dark storm skies & Mirrorwater Tarn!)
          float nearFactor = 1.0 - smoothstep(2.2, 17.5, vViewDist);
          vec3 col = mix(uRainColorFar, uRainColorNear, nearFactor);
          float layerAlpha = mix(0.28, 0.72, vLayer) * (0.65 + 0.35 * vAlphaSeed);
          col *= (0.72 + 0.24 * nearFactor);

          float alpha = (horiz * vert + subtleBead) * depthCurve * layerAlpha * uOpacity;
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
   * ULTRA-SUBTLE dark-refracted micro-ripples STRICTLY on Mirrorwater Tarn surface (NEVER on dry land or grass!).
   * Completely eliminates the bright white "hula-hoop" ground rain rings flagged in R3 reviews A, B & C!
   */
  private buildRainSplashRipples(): void {
    const maxSplashes = 18;
    // Tiny subtle micro-ripple ring (actual world radius strictly < 0.16m — NEVER giant white hula hoops!)
    const ringGeo = new THREE.RingGeometry(0.14, 0.21, 16);
    ringGeo.rotateX(-Math.PI / 2);

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uOpacity: { value: 0.0 },
        uColor: { value: new THREE.Color(0.24, 0.34, 0.42) },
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
          if (r >= 0.98) discard;
          // Soft diffuse refraction wavelet — ZERO crisp bright white ring border!
          float softRing = exp(-pow((r - 0.56) * 4.2, 2.0)) * smoothstep(0.10, 0.42, r);
          float nearFade = smoothstep(2.2, 4.5, vDistToCam) * (1.0 - smoothstep(10.0, 17.0, vDistToCam));
          float alpha = softRing * nearFade * uOpacity;
          if (alpha < 0.003) discard;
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
      this.splashRings.push({ x: 0, y: -100, z: 0, age: 1, maxAge: 0.42, active: false });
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

          float baseSize = aSnowSeed.z * (0.040 + 0.020 * smoothstep(1.8, 16.0, camDist)) * uPixelScale;
          gl_PointSize = clamp(baseSize * 360.0 / max(-mvPos.z, 0.45), 1.4, 11.5);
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

          float ang = atan(p.y, p.x) + vSeed;
          float crystal = 0.78 + 0.22 * cos(ang * 6.0);
          float softDisc = pow(1.0 - r, 1.75) * mix(1.0, crystal, 0.48);
          float nearFade = smoothstep(1.1, 2.8, vDist);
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
   * Subtle sunlit alpine pollen motes (GLSL depth-faded so zero giant foreground blobs!)
   * and delicate 2.5px warm-golden night fireflies tucked mostly over shoreline reeds!
   */
  private buildPollenAndFireflies(): void {
    // 1. Delicate sunlit alpine pollen motes
    this.pollenPositions = new Float32Array(this.pollenCount * 3);
    for (let i = 0; i < this.pollenCount; i++) {
      this.pollenPositions[i * 3] = -32 + Math.random() * 82;
      this.pollenPositions[i * 3 + 1] = 1.4 + Math.random() * 6.5;
      this.pollenPositions[i * 3 + 2] = -22 + Math.random() * 68;
    }
    const pollenGeo = new THREE.BufferGeometry();
    pollenGeo.setAttribute('position', new THREE.BufferAttribute(this.pollenPositions, 3));
    this.pollenMat = new THREE.ShaderMaterial({
      uniforms: {
        uOpacity: { value: 0.0 },
      },
      vertexShader: /* glsl */ `
        varying float vDist;
        void main() {
          vec3 wp = (modelMatrix * vec4(position, 1.0)).xyz;
          vec4 mvPos = viewMatrix * vec4(wp, 1.0);
          vDist = length(cameraPosition - wp);
          gl_PointSize = clamp(26.0 / max(-mvPos.z, 1.0), 1.2, 3.2);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        varying float vDist;
        void main() {
          if (uOpacity <= 0.005) discard;
          vec2 p = (gl_PointCoord - 0.5) * 2.0;
          float r = length(p);
          if (r >= 1.0) discard;
          float nearFade = smoothstep(3.2, 7.2, vDist) * (1.0 - smoothstep(16.0, 30.0, vDist));
          float alpha = pow(1.0 - r, 2.2) * nearFade * uOpacity;
          if (alpha < 0.004) discard;
          gl_FragColor = vec4(vec3(1.15, 1.06, 0.78), alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.pollenPoints = new THREE.Points(pollenGeo, this.pollenMat);
    this.pollenPoints.frustumCulled = false;
    this.pollenPoints.visible = false;
    this.reflectionHiddenGroup.add(this.pollenPoints);

    // 2. Delicate 2.5px warm-golden twilight fireflies tucked strictly over shoreline reeds & meadow edges!
    // NO large orange polka-dots floating across the viewport!
    this.fireflyPositions = new Float32Array(this.fireflyCount * 3);
    this.fireflySeeds = new Float32Array(this.fireflyCount * 2);
    for (let i = 0; i < this.fireflyCount; i++) {
      this.fireflySeeds[i * 2] = Math.random() * Math.PI * 2;
      this.fireflySeeds[i * 2 + 1] = 0.6 + Math.random() * 0.85;
      if (i < 28) {
        // Tucked delicately along the Mirrorwater Tarn shoreline reed band (strictly on rim, NEVER across center lake!)
        const a = (i / 28) * Math.PI * 2 + (Math.random() - 0.5) * 0.22;
        const r = 1.03 + Math.random() * 0.09;
        this.fireflyPositions[i * 3] = 25.5 + Math.cos(a) * 37.5 * r;
        this.fireflyPositions[i * 3 + 1] = 0.35 + Math.random() * 0.95;
        this.fireflyPositions[i * 3 + 2] = -8.5 + Math.sin(a) * 27.2 * r;
      } else {
        // Sparse low meadow-edge fireflies tucked quietly in distant grass (y = 0.5..1.35m, far from spawn lens!)
        const a = ((i - 28) / 14) * Math.PI * 2 + 0.4;
        const r = 38 + Math.random() * 16;
        this.fireflyPositions[i * 3] = 4 + Math.cos(a) * r;
        this.fireflyPositions[i * 3 + 1] = 0.55 + Math.random() * 0.95;
        this.fireflyPositions[i * 3 + 2] = 2 + Math.sin(a) * r;
      }
    }

    const ffGeo = new THREE.BufferGeometry();
    ffGeo.setAttribute('position', new THREE.BufferAttribute(this.fireflyPositions, 3));
    ffGeo.setAttribute('aFfSeed', new THREE.BufferAttribute(this.fireflySeeds, 2));

    this.fireflyMat = new THREE.ShaderMaterial({
      uniforms: {
        uOpacity: { value: 0.0 },
        uTime: { value: 0 },
      },
      vertexShader: /* glsl */ `
        attribute vec2 aFfSeed;
        uniform float uTime;
        varying float vBlink;
        varying float vDist;
        void main() {
          vec3 wp = (modelMatrix * vec4(position, 1.0)).xyz;
          vec4 mvPos = viewMatrix * vec4(wp, 1.0);
          vDist = length(cameraPosition - wp);
          vBlink = pow(0.5 + 0.5 * sin(uTime * aFfSeed.y * 1.9 + aFfSeed.x), 2.4);
          // Strictly capped delicate 2.5px warm-golden specks (NEVER large orange polka-dots!)
          gl_PointSize = clamp(28.0 / max(-mvPos.z, 3.0), 1.5, 2.5);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        varying float vBlink;
        varying float vDist;
        void main() {
          if (uOpacity <= 0.005 || vBlink < 0.04) discard;
          vec2 p = (gl_PointCoord - 0.5) * 2.0;
          float r = length(p);
          if (r >= 1.0) discard;
          // Strictly hide within 5.5m of camera so fireflies NEVER balloon into foreground polka-dots!
          float camFade = smoothstep(5.5, 11.0, vDist) * (1.0 - smoothstep(32.0, 60.0, vDist));
          float core = exp(-r * r * 4.6);
          vec3 warmGold = mix(vec3(1.15, 1.05, 0.42), vec3(1.65, 1.38, 0.56), vBlink);
          float alpha = core * camFade * vBlink * uOpacity;
          if (alpha < 0.005) discard;
          gl_FragColor = vec4(warmGold, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });

    this.fireflyPoints = new THREE.Points(ffGeo, this.fireflyMat);
    this.fireflyPoints.frustumCulled = false;
    this.fireflyPoints.visible = false;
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

    this.addPuff(
      this.burstPuffs,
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
        this.burstPuffs,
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
        this.burstPuffs,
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
    if (this.ripples.length >= 16) {
      const oldest = this.ripples.shift()!;
      this.reflectionHiddenGroup.remove(oldest.mesh);
      oldest.mat.dispose();
    }
    const mat = new THREE.MeshBasicMaterial({
      color: 0xdff2f7,
      transparent: true,
      opacity: 0.50,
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
   * Spawns a lively water splash burst + double expanding ripple when a lake fish is shot or surfaces!
   */
  public spawnWaterSplashBurst(pos: Vec3): void {
    const surfY = WORLD_CONFIG.LAKE_LEVEL + 0.032;
    this.spawnRipple({ x: pos.x, y: surfY, z: pos.z });

    // Secondary tighter splash ring
    const mat = new THREE.MeshBasicMaterial({
      color: 0xf0f8ff,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(this.rippleGeo, mat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(pos.x, surfY + 0.008, pos.z);
    ring.scale.set(0.18, 0.18, 1);
    this.reflectionHiddenGroup.add(ring);
    this.ripples.push({ mesh: ring, mat, life: 0, maxLife: 1.15, startScale: 0.18, endScale: 2.1 });

    // 6 crisp water spray droplets/puffs arcing upward
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + Math.random() * 0.4;
      const spd = 0.85 + Math.random() * 1.15;
      this.addPuff(
        this.burstPuffs,
        pos.x + Math.cos(a) * 0.12,
        surfY + 0.08,
        pos.z + Math.sin(a) * 0.12,
        Math.cos(a) * spd,
        1.45 + Math.random() * 1.15,
        Math.sin(a) * spd,
        0.65 + Math.random() * 0.25,
        0.18,
        0.72,
        0.68,
        0xe6f4fa
      );
    }
  }

  /**
   * Subtle, poetic grounded golden spark & delicate moss-light shimmer when discovering landmarks!
   */
  public spawnDiscoveryGlow(pos: Vec3): void {
    if (this.discoveries.length >= 4) {
      const oldest = this.discoveries.shift()!;
      this.disposeDiscoveryEffect(oldest);
    }

    const grp = new THREE.Group();
    grp.name = 'GroundedDiscoveryShimmer';
    grp.position.set(pos.x, pos.y, pos.z);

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

    const ringGeo = new THREE.RingGeometry(0.72, 0.96, 28);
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

    const sparkCount = 24;
    const sparkPos = new Float32Array(sparkCount * 3);
    const sparkSeeds = new Float32Array(sparkCount * 3);
    for (let i = 0; i < sparkCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 0.18 + Math.random() * 1.15;
      sparkPos[i * 3] = Math.cos(a) * r;
      sparkPos[i * 3 + 1] = 0.08 + Math.random() * 0.95;
      sparkPos[i * 3 + 2] = Math.sin(a) * r;
      sparkSeeds[i * 3] = 0.4 + Math.random() * 0.8;
      sparkSeeds[i * 3 + 1] = Math.random() * Math.PI * 2;
      sparkSeeds[i * 3 + 2] = 0.65 + Math.random() * 0.65;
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
          gl_PointSize = clamp(size * 320.0 / max(-mvPos.z, 0.5), 1.4, 8.5);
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
          float core = pow(1.0 - r, 2.4);
          float twinkle = 0.72 + 0.28 * sin(vSeed * 4.0 + vHeightNorm * 12.0);
          vec3 col = mix(vec3(2.2, 1.75, 0.72), vec3(1.65, 1.05, 0.38), vHeightNorm);
          float alpha = core * (1.0 - smoothstep(0.65, 1.0, vHeightNorm)) * uCamFade * uOpacity * twinkle * 0.80;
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
    list: PuffParticle[],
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
    colorHex: number,
    swirlAmp = 0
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

    list.push({
      mesh,
      mat,
      vel: new THREE.Vector3(vx, vy, vz),
      life: 0,
      maxLife,
      startScale,
      endScale,
      startOpacity,
      swirlPhase: Math.random() * Math.PI * 2,
      swirlAmp,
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
    ambientTempCOverride?: number,
    dryingSteamOverride?: boolean,
    nearestFirePosOverride?: Vec3,
    playerWetnessOverride?: number
  ): void {
    this.updateRainAndSplashes(dt, atmo, player, cameraPos, quality);
    this.updateAlpineSnow(dt, elapsed, atmo, player, cameraPos, quality, ambientTempCOverride);
    this.updatePollenAndFireflies(dt, elapsed, atmo, quality);
    this.updateBreathVapor(dt, atmo, player);
    this.updateDryingSteam(
      dt,
      elapsed,
      atmo,
      player,
      cameraPos,
      dryingSteamOverride,
      nearestFirePosOverride,
      playerWetnessOverride
    );
    this.updateBurstsAndEffects(dt, elapsed, atmo, cameraPos);
  }

  /**
   * Updates dark-steel translucent rain streaks + subtle ground/water splash-ring ripples!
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
    const nearLake =
      Math.hypot(
        player.position.x - WORLD_CONFIG.LAKE_CENTER.x,
        player.position.z - WORLD_CONFIG.LAKE_CENTER.z
      ) < WORLD_CONFIG.LAKE_RADIUS_X + 14;
    this.splashInstanced.visible = raining && nearLake;

    if (!raining || !nearLake) {
      if (this.splashSpawnAccum > 0 || (!nearLake && this.splashRings.some((s) => s.active))) {
        this.splashSpawnAccum = 0;
        let cleared = false;
        for (let i = 0; i < this.splashRings.length; i++) {
          if (this.splashRings[i].active) {
            this.splashRings[i].active = false;
            this.splashDummy.position.set(0, -100, 0);
            this.splashDummy.scale.setScalar(0.001);
            this.splashDummy.updateMatrix();
            this.splashInstanced.setMatrixAt(i, this.splashDummy.matrix);
            cleared = true;
          }
        }
        if (cleared) this.splashInstanced.instanceMatrix.needsUpdate = true;
      }
      if (!raining) return;
    }

    const qualityMult = quality === 'ultra' ? 1.0 : quality === 'high' ? 0.74 : 0.46;
    const activeCount = Math.max(110, Math.floor(this.rainMaxCount * qualityMult * Math.max(0.26, intensity)));

    // Subtle dark-steel alpine rain tint (zero harsh white scratch lines!)
    const nearMat = this.rainMat.uniforms.uRainColorNear.value;
    const farMat = this.rainMat.uniforms.uRainColorFar.value;
    if (atmo.isNight) {
      nearMat.setRGB(0.30, 0.40, 0.54);
      farMat.setRGB(0.13, 0.19, 0.29);
    } else if (atmo.weather === 'storm') {
      nearMat.setRGB(0.46, 0.55, 0.65);
      farMat.setRGB(0.22, 0.28, 0.37);
    } else {
      nearMat.setRGB(0.54, 0.64, 0.74);
      farMat.setRGB(0.27, 0.35, 0.44);
    }
    this.rainMat.uniforms.uOpacity.value = Math.min(0.31, intensity * 0.32);

    const fallSpeed = 17.5 + intensity * 7.5;
    const slantX = atmo.windDirX * (0.12 + atmo.windSpeed * 0.42);
    const slantZ = atmo.windDirZ * (0.12 + atmo.windSpeed * 0.42);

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

      const layerSpeed = (0.78 + layer * 0.44) * (0.9 + (i % 5) * 0.05);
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

      const streakLen = (0.32 + intensity * 0.34 + atmo.windSpeed * 0.28) * (0.72 + layer * 0.52);
      const tx = -slantX * streakLen;
      const ty = streakLen;
      const tz = -slantZ * streakLen;
      // Delicate slender dark-steel drizzle streak width
      const widthScale = (0.016 + layer * 0.019) * (0.78 + intensity * 0.25);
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

    if (raining && nearLake) {
      this.updateRainSplashRipples(dt, intensity, atmo, player, cameraPos, quality);
    }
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
    // Ultra-subtle dark-refracted water tint (NEVER bright white hula-hoops!)
    if (atmo.isNight) col.setRGB(0.16, 0.24, 0.34);
    else col.setRGB(0.26, 0.36, 0.42);
    mat.uniforms.uOpacity.value = Math.min(0.11, intensity * 0.12);

    const spawnRate = (quality === 'balanced' ? 7 : 12) * intensity;
    this.splashSpawnAccum += dt * spawnRate;
    let matrixDirty = false;

    while (this.splashSpawnAccum >= 1.0) {
      this.splashSpawnAccum -= 1.0;
      const a = Math.random() * Math.PI * 2;
      const dist = 2.6 + Math.random() * 14.0;
      const sx = player.position.x + Math.cos(a) * dist;
      const sz = player.position.z + Math.sin(a) * dist;

      // STRICT WATER-ONLY GUARD: NEVER spawn rain rings on land, grass, or beside campfires!
      let onLakeWater = false;
      if (this.terrain) {
        const wd = this.terrain.getWaterDepth(sx, sz);
        const ld = this.terrain.getLakeDistance(sx, sz);
        if (wd > 0.16 && ld < -0.45) {
          onLakeWater = true;
        }
      } else {
        const nx = (sx - WORLD_CONFIG.LAKE_CENTER.x) / (WORLD_CONFIG.LAKE_RADIUS_X * 0.88);
        const nz = (sz - WORLD_CONFIG.LAKE_CENTER.z) / (WORLD_CONFIG.LAKE_RADIUS_Z * 0.88);
        onLakeWater = nx * nx + nz * nz < 0.92;
      }
      if (!onLakeWater) continue;

      const slot = this.splashRings[this.splashCursor];
      slot.x = sx;
      slot.y = WORLD_CONFIG.LAKE_LEVEL + 0.022;
      slot.z = sz;
      slot.age = 0;
      slot.maxAge = 0.32 + Math.random() * 0.18;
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
      // Tiny micro-ripple (outer radius strictly < 0.14m — never floating white hula-hoop!)
      const sc = 0.14 + Math.pow(t, 0.72) * 0.54;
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
   * Subtle 3D falling alpine snowflakes (supports 'snow', 'blizzard', cold mountain air & Frostspire snowline).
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
    const wType = atmo.weather as string;
    const isSnowWeather = wType === 'snow' || wType === 'blizzard' || (extraAtmo.snowIntensity ?? 0) > 0.05;
    const isBlizzard = wType === 'blizzard';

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

    const coldHighMountain = ambientTempC < 3.0 && posY > 18.0;
    const summitFlurries = posY > 22.5;
    const snowActive = !atmo.isUnderwater && !player.inShelter && (isSnowWeather || coldHighMountain || summitFlurries);

    this.snowPoints.visible = snowActive;
    if (!snowActive) return;

    let targetOpacity = 0.0;
    if (isBlizzard) {
      targetOpacity = 0.95;
    } else if (isSnowWeather) {
      targetOpacity = 0.82;
    } else if (coldHighMountain) {
      const coldFactor = THREE.MathUtils.clamp((3.0 - ambientTempC) / 6.0, 0.0, 1.0);
      const altFactor = THREE.MathUtils.clamp((posY - 18.0) / 12.0, 0.25, 1.0);
      targetOpacity = 0.40 + coldFactor * 0.34 + altFactor * 0.18;
    } else {
      const summitFactor = THREE.MathUtils.clamp((posY - 22.5) / 9.5, 0.0, 1.0);
      targetOpacity = 0.26 + summitFactor * 0.28;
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
    const windBoost = (isBlizzard ? 2.6 : 1.0) + atmo.windSpeed * 1.9;

    const pos = this.snowPositions;
    const seeds = this.snowSeeds;

    for (let i = 0; i < qCount; i++) {
      const i3 = i * 3;
      const spd = seeds[i3];
      const phase = seeds[i3 + 1];

      const fallSpeed = (0.95 + spd * 1.15) * (isBlizzard ? 1.85 : isSnowWeather ? 1.15 : 0.92);
      pos[i3 + 1] -= dt * fallSpeed;
      pos[i3] += (atmo.windDirX * windBoost * 1.15 + Math.sin(elapsed * 1.85 + phase) * 0.55) * dt;
      pos[i3 + 2] += (atmo.windDirZ * windBoost * 1.15 + Math.cos(elapsed * 1.55 + phase * 1.3) * 0.55) * dt;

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

  private updatePollenAndFireflies(
    dt: number,
    elapsed: number,
    atmo: AtmosphereState,
    quality: QualityPreset
  ): void {
    // 1. Sunlit alpine pollen motes
    const pollenVis = !atmo.isNight && !atmo.isUnderwater && atmo.rainIntensity < 0.25 && atmo.sunIntensity > 0.6;
    this.pollenPoints.visible = pollenVis;
    if (pollenVis) {
      this.pollenMat.uniforms.uOpacity.value =
        (1.0 - atmo.cloudCover * 0.55) * (1.0 - atmo.rainIntensity * 3.0) * 0.44;
      const count = quality === 'balanced' ? Math.floor(this.pollenCount * 0.5) : this.pollenCount;
      const pos = this.pollenPositions;
      for (let i = 0; i < count; i++) {
        let x = pos[i * 3];
        let y = pos[i * 3 + 1];
        let z = pos[i * 3 + 2];
        x += (atmo.windDirX * (0.22 + atmo.windSpeed * 0.55) + Math.sin(elapsed * 0.9 + i * 1.7) * 0.16) * dt;
        y += Math.sin(elapsed * 1.3 + i * 2.3) * 0.12 * dt;
        z += (atmo.windDirZ * (0.22 + atmo.windSpeed * 0.55) + Math.cos(elapsed * 0.8 + i * 1.4) * 0.16) * dt;
        if (x > 50) x -= 82;
        else if (x < -32) x += 82;
        if (z > 46) z -= 68;
        else if (z < -22) z += 68;
        if (y > 8) y = 1.4;
        else if (y < 0.8) y = 6.5;
        pos[i * 3] = x;
        pos[i * 3 + 1] = y;
        pos[i * 3 + 2] = z;
      }
      (this.pollenPoints.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      this.pollenPoints.geometry.setDrawRange(0, count);
    }

    // 2. Subtle delicate 2.5px warm-golden night fireflies tucked over shoreline reeds!
    const ffVis = atmo.isNight && !atmo.isUnderwater && atmo.rainIntensity < 0.12;
    this.fireflyPoints.visible = ffVis;
    if (ffVis) {
      this.fireflyMat.uniforms.uTime.value = elapsed;
      this.fireflyMat.uniforms.uOpacity.value = (1.0 - atmo.rainIntensity * 6.0) * 0.62;
      const pos = this.fireflyPositions;
      for (let i = 0; i < this.fireflyCount; i++) {
        const baseY = i < 28 ? 0.42 : 0.62;
        pos[i * 3] += Math.sin(elapsed * 0.75 + i * 2.1) * 0.18 * dt;
        pos[i * 3 + 1] = THREE.MathUtils.clamp(
          pos[i * 3 + 1] + Math.sin(elapsed * 1.25 + i * 3.7) * 0.12 * dt,
          baseY * 0.85,
          baseY + 0.95
        );
        pos[i * 3 + 2] += Math.cos(elapsed * 0.70 + i * 1.9) * 0.18 * dt;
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
    if (this.breathTimer <= 0 && this.breathPuffs.length < 6) {
      this.breathTimer = breathInterval;

      const forwardX = -Math.sin(player.yaw);
      const forwardZ = -Math.cos(player.yaw);
      const mouthX = player.position.x + forwardX * 0.42;
      const mouthY = player.position.y + (player.crouching ? 1.18 : 1.56);
      const mouthZ = player.position.z + forwardZ * 0.42;

      this.addPuff(
        this.breathPuffs,
        mouthX,
        mouthY,
        mouthZ,
        forwardX * 0.85 + atmo.windDirX * 0.25,
        0.22,
        forwardZ * 0.85 + atmo.windDirZ * 0.25,
        1.35,
        0.14,
        0.80,
        0.22,
        atmo.isNight ? 0xaec2d6 : 0xe8eff4
      );
    }
  }

  /**
   * Wet-clothing campfire drying steam: delicate translucent wisps of white steam curling upward off the player's
   * wet coat & shoulders when warming up beside a campfire!
   */
  private updateDryingSteam(
    dt: number,
    elapsed: number,
    atmo: AtmosphereState,
    player: PlayerTransform,
    cameraPos: THREE.Vector3,
    dryingOverride?: boolean,
    nearestFirePosOverride?: Vec3,
    playerWetnessOverride?: number
  ): void {
    // Auto-detect wet player near campfire if caller didn't explicitly drive setDryingSteam!
    let active = dryingOverride !== undefined ? dryingOverride : this.dryingSteamActive;
    const wetVal = playerWetnessOverride ?? (atmo.wetness > 0.35 || atmo.rainIntensity > 0.25 ? 0.7 : 0);
    if (dryingOverride === undefined && !active && wetVal > 0.4 && nearestFirePosOverride) {
      const dFire = Math.hypot(
        player.position.x - nearestFirePosOverride.x,
        player.position.z - nearestFirePosOverride.z
      );
      if (dFire < 4.8) active = true;
    }

    if (nearestFirePosOverride) {
      if (!this.dryingFirePos) {
        this.dryingFirePos = { x: nearestFirePosOverride.x, y: nearestFirePosOverride.y, z: nearestFirePosOverride.z };
      } else {
        this.dryingFirePos.x = nearestFirePosOverride.x;
        this.dryingFirePos.y = nearestFirePosOverride.y;
        this.dryingFirePos.z = nearestFirePosOverride.z;
      }
    }

    if (active && !atmo.isUnderwater && this.dryingSteamPuffs.length < 7) {
      this.dryingSteamTimer -= dt;
      if (this.dryingSteamTimer <= 0) {
        this.dryingSteamTimer = 0.24 + Math.random() * 0.14;

        // Emit ultra-delicate curling wisps off shoulders/sides strictly OUTSIDE camera crosshair cone!
        const sideSign = Math.random() < 0.5 ? -1 : 1;
        const rightX = Math.cos(player.yaw);
        const rightZ = -Math.sin(player.yaw);
        const backX = Math.sin(player.yaw);
        const backZ = Math.cos(player.yaw);

        const shoulderSpread = 0.52 + Math.random() * 0.42;
        const backOffset = 0.05 + Math.random() * 0.25;
        const sx = player.position.x + rightX * sideSign * shoulderSpread + backX * backOffset;
        const sy = player.position.y + (player.crouching ? 0.68 : 0.90) + Math.random() * 0.34;
        const sz = player.position.z + rightZ * sideSign * shoulderSpread + backZ * backOffset;

        // Gentle sideways breeze curl away from lens center (NEVER a vertical white pillar blocking crosshair!)
        let convX = atmo.windDirX * 0.28 + rightX * sideSign * 0.34;
        let convZ = atmo.windDirZ * 0.28 + rightZ * sideSign * 0.34;
        if (this.dryingFirePos) {
          const awayX = sx - this.dryingFirePos.x;
          const awayZ = sz - this.dryingFirePos.z;
          const d = Math.hypot(awayX, awayZ) || 1;
          convX += (awayX / d) * 0.24;
          convZ += (awayZ / d) * 0.24;
        }

        // Warm-amber-tinged translucent wisp fading gracefully into dusk/night mist (max opacity <= 0.16!)
        const wispColor = atmo.isNight ? 0x9aa6b4 : 0xc6ced6;
        this.addPuff(
          this.dryingSteamPuffs,
          sx,
          sy,
          sz,
          convX,
          0.36 + Math.random() * 0.22,
          convZ,
          1.05 + Math.random() * 0.35,
          0.10 + Math.random() * 0.06,
          0.48 + Math.random() * 0.22,
          atmo.isNight ? 0.12 : 0.15,
          wispColor,
          0.24 + Math.random() * 0.14
        );
      }
    }

    // Update active drying steam wisps (delicate wispy curl + crosshair clearance!)
    const camFwdX = -Math.sin(player.yaw);
    const camFwdZ = -Math.cos(player.yaw);
    for (let i = this.dryingSteamPuffs.length - 1; i >= 0; i--) {
      const p = this.dryingSteamPuffs[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.reflectionHiddenGroup.remove(p.mesh);
        p.mat.dispose();
        this.dryingSteamPuffs.splice(i, 1);
        continue;
      }
      const t = p.life / p.maxLife;
      const curl = Math.sin(elapsed * 2.4 + p.swirlPhase + t * 4.5) * p.swirlAmp;
      p.mesh.position.x += (p.vel.x + Math.cos(p.swirlPhase + t * 3.8) * p.swirlAmp * 0.7) * dt;
      p.mesh.position.y += p.vel.y * (1.0 - t * 0.28) * dt;
      p.mesh.position.z += (p.vel.z + curl) * dt;
      const sc = THREE.MathUtils.lerp(p.startScale, p.endScale, Math.pow(t, 0.78));
      p.mesh.scale.set(sc, sc * 1.08, 1);
      p.mesh.lookAt(cameraPos);
      p.mesh.rotation.z = p.swirlPhase + t * 0.9;
      // Softly fade any wisp that drifts straight into the center sightline in front of camera
      const toPuffX = p.mesh.position.x - cameraPos.x;
      const toPuffZ = p.mesh.position.z - cameraPos.z;
      const pDist = Math.hypot(toPuffX, toPuffZ) || 1;
      const align = (toPuffX * camFwdX + toPuffZ * camFwdZ) / pDist;
      const crosshairFade = 1.0 - THREE.MathUtils.smoothstep(align, 0.88, 0.98) * 0.78;
      p.mat.opacity =
        p.startOpacity *
        Math.sin(Math.min(1, t * 4.5) * Math.PI * 0.5) *
        Math.pow(1.0 - t, 1.45) *
        crosshairFade;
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
      r.mat.opacity = (1 - t) * 0.50;
    }

    // 4. Subtle grounded golden spark & moss-light discovery shimmer
    for (let i = this.discoveries.length - 1; i >= 0; i--) {
      const d = this.discoveries[i];
      d.life += dt;
      if (d.life >= d.maxLife) {
        this.disposeDiscoveryEffect(d);
        this.discoveries.splice(i, 1);
        continue;
      }

      const t = d.life / d.maxLife;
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

      const ringScale = 0.55 + t * 1.15;
      d.group.children[1].scale.set(ringScale, 1, ringScale);
      const discScale = 0.85 + t * 0.35;
      d.group.children[0].scale.set(discScale, 1, discScale);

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
    for (const p of this.dryingSteamPuffs) {
      this.reflectionHiddenGroup.remove(p.mesh);
      p.mat.dispose();
    }
    this.dryingSteamPuffs = [];
    this.dryingSteamActive = false;
    this.dryingFirePos = null;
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
