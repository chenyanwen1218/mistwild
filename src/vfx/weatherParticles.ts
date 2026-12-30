import * as THREE from 'three';
import {
  AtmosphereState,
  PlayerTransform,
  QualityPreset,
  Vec3,
  WORLD_CONFIG,
} from '../types/game';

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

interface DiscoveryEffect {
  group: THREE.Group;
  pillarMat: THREE.ShaderMaterial;
  ringMat: THREE.MeshBasicMaterial;
  sparks: THREE.Points;
  sparkPos: Float32Array;
  origin: THREE.Vector3;
  life: number;
  maxLife: number;
}

export class WeatherAndBurstVfx {
  public group: THREE.Group;

  // 1. 3D Wind-Slanted Rain Streaks
  private rainLines!: THREE.LineSegments;
  private rainPositions!: Float32Array;
  private rainSeeds!: Float32Array;
  private rainMaxCount = 960;
  private rainArea = 28;

  // 2. Low Valley Morning Mist Ribbons over lake & hollows
  private mistRibbons: Array<{
    mesh: THREE.Mesh;
    mat: THREE.MeshBasicMaterial;
    baseX: number;
    baseY: number;
    baseZ: number;
    phase: number;
    speed: number;
    baseScaleX: number;
  }> = [];

  // 3. Sunlit Pollen Motes & Alpine Night Fireflies
  private pollenPoints!: THREE.Points;
  private pollenPositions!: Float32Array;
  private pollenCount = 220;
  private fireflyPoints!: THREE.Points;
  private fireflyPositions!: Float32Array;
  private fireflyCount = 72;

  // 4. Cold Visible Breath Vapor
  private breathPuffs: PuffParticle[] = [];
  private breathTimer = 0;
  private breathGeo = new THREE.PlaneGeometry(1, 1);

  // 5. Action & World Burst Pools
  private woodChips: WoodChipParticle[] = [];
  private chipGeo = new THREE.BoxGeometry(0.075, 0.022, 0.042);
  private chipMats: THREE.MeshStandardMaterial[];
  private burstPuffs: PuffParticle[] = [];
  private smokeTex: THREE.Texture;
  private sparkTex: THREE.Texture | null;
  private ripples: RingRipple[] = [];
  private rippleGeo = new THREE.RingGeometry(0.55, 0.85, 28);
  private discoveries: DiscoveryEffect[] = [];

  constructor(smokeTex: THREE.Texture, sparkTex: THREE.Texture | null, woodMap: THREE.Texture | null) {
    this.group = new THREE.Group();
    this.group.name = 'WeatherAndBurstVfx';
    this.smokeTex = smokeTex;
    this.sparkTex = sparkTex;

    this.chipMats = [
      new THREE.MeshStandardMaterial({ color: 0xc79c6c, map: woodMap, roughness: 0.88 }),
      new THREE.MeshStandardMaterial({ color: 0x8b6542, map: woodMap, roughness: 0.92 }),
      new THREE.MeshStandardMaterial({ color: 0xb98f5e, map: woodMap, roughness: 0.86 }),
    ];

    this.buildRainSystem();
    this.buildValleyMistRibbons();
    this.buildPollenAndFireflies();
  }

  private buildRainSystem(): void {
    const count = this.rainMaxCount;
    this.rainPositions = new Float32Array(count * 2 * 3);
    this.rainSeeds = new Float32Array(count * 4);

    for (let i = 0; i < count; i++) {
      const idx = i * 4;
      this.rainSeeds[idx] = (Math.random() - 0.5) * this.rainArea * 2;
      this.rainSeeds[idx + 1] = Math.random() * 22;
      this.rainSeeds[idx + 2] = (Math.random() - 0.5) * this.rainArea * 2;
      this.rainSeeds[idx + 3] = 0.75 + Math.random() * 0.55; // speed & length variance
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.rainPositions, 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0xcad9e6,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
    });
    this.rainLines = new THREE.LineSegments(geo, mat);
    this.rainLines.frustumCulled = false;
    this.rainLines.visible = false;
    this.group.add(this.rainLines);
  }

  private buildValleyMistRibbons(): void {
    const mistGeo = new THREE.PlaneGeometry(1, 1);
    const anchors: Array<{ x: number; y: number; z: number; sx: number; sz: number }> = [
      // Skimming Mirrorwater Tarn glassy surface (iconic morning mountain lake mist!)
      { x: 26, y: 0.55, z: -18, sx: 44, sz: 11 },
      { x: 14, y: 0.85, z: -6, sx: 36, sz: 9 },
      { x: 38, y: 0.65, z: -24, sx: 38, sz: 10 },
      { x: 24, y: 1.25, z: -32, sx: 40, sz: 12 },
      { x: 6, y: 0.72, z: -26, sx: 30, sz: 8 },
      // Drifting through western Standing Stones hollow & mountain creek valley
      { x: -54, y: 9.8, z: -20, sx: 34, sz: 9 },
      { x: -28, y: 4.4, z: -58, sx: 34, sz: 9 },
      { x: -8, y: 2.6, z: -46, sx: 30, sz: 8 },
      { x: -16, y: 4.2, z: 14, sx: 28, sz: 7 },
      { x: 32, y: 3.8, z: -38, sx: 28, sz: 8 },
    ];

    for (let i = 0; i < 24; i++) {
      const a = anchors[i % anchors.length];
      const mat = new THREE.MeshBasicMaterial({
        map: this.smokeTex,
        color: 0xd9e3e8,
        transparent: true,
        opacity: 0.0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(mistGeo, mat);
      const bx = a.x + (Math.random() - 0.5) * 14;
      const by = a.y + Math.random() * 0.55;
      const bz = a.z + (Math.random() - 0.5) * 12;
      mesh.position.set(bx, by, bz);
      mesh.rotation.set(-Math.PI * 0.44 + (Math.random() - 0.5) * 0.12, Math.random() * Math.PI, (Math.random() - 0.5) * 0.08);
      mesh.scale.set(a.sx * (0.75 + Math.random() * 0.45), a.sz * (0.75 + Math.random() * 0.45), 1);
      this.group.add(mesh);

      this.mistRibbons.push({
        mesh,
        mat,
        baseX: bx,
        baseY: by,
        baseZ: bz,
        phase: Math.random() * Math.PI * 2,
        speed: 0.18 + Math.random() * 0.25,
        baseScaleX: mesh.scale.x,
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
        color: new THREE.Color(1.4, 1.24, 0.85),
        map: this.sparkTex,
        size: 0.13,
        transparent: true,
        opacity: 0.0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.group.add(this.pollenPoints);

    // Calm night fireflies hovering gently around lakeside reeds & valley floor
    this.fireflyPositions = new Float32Array(this.fireflyCount * 3);
    for (let i = 0; i < this.fireflyCount; i++) {
      if (i < 40) {
        const a = Math.random() * Math.PI * 2;
        const r = 0.95 + Math.random() * 0.32;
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
        size: 0.18,
        transparent: true,
        opacity: 0.0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.group.add(this.fireflyPoints);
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
      this.group.add(mesh);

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
    // Ground dust cloud & flying pine needles billowing where felled timber crashes down!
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
    // Flying bark & needle debris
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
      opacity: 0.65,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(this.rippleGeo, mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(pos.x, Math.max(pos.y, WORLD_CONFIG.LAKE_LEVEL + 0.025), pos.z);
    mesh.scale.set(0.25, 0.25, 1);
    this.group.add(mesh);

    this.ripples.push({
      mesh,
      mat,
      life: 0,
      maxLife: 1.85,
      startScale: 0.25,
      endScale: 3.4,
    });
  }

  public spawnDiscoveryGlow(pos: Vec3): void {
    // Poetic golden alpine spirit beacon & shimmering aura when discovering landmarks or lighting Frostspire Beacon!
    const grp = new THREE.Group();
    grp.position.set(pos.x, pos.y, pos.z);

    const pillarUniforms = {
      uLife: { value: 0.0 },
    };
    const pillarMat = new THREE.ShaderMaterial({
      uniforms: pillarUniforms,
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
        void main() {
          float vertFade = smoothstep(0.0, 0.12, vUv.y) * (1.0 - smoothstep(0.15, 1.0, vUv.y));
          float edgeFade = sin(vUv.x * 3.1415926);
          float pulse = 0.8 + 0.2 * sin(uLife * 6.0);
          vec3 col = mix(vec3(2.8, 1.8, 0.65), vec3(1.8, 1.15, 0.45), vUv.y);
          gl_FragColor = vec4(col, vertFade * edgeFade * pulse * (1.0 - uLife * 0.85) * 0.55);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
    });

    const cylGeo = new THREE.CylinderGeometry(0.45, 1.35, 6.5, 14, 1, true);
    cylGeo.translate(0, 3.25, 0);
    const pillar = new THREE.Mesh(cylGeo, pillarMat);
    grp.add(pillar);

    const ringMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.4, 1.65, 0.65),
      transparent: true,
      opacity: 0.75,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.55, 1.15, 32), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.15;
    grp.add(ring);

    // Rising golden sparkles
    const count = 42;
    const sparkPos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * 1.4;
      sparkPos[i * 3] = Math.cos(a) * r;
      sparkPos[i * 3 + 1] = Math.random() * 1.4;
      sparkPos[i * 3 + 2] = Math.sin(a) * r;
    }
    const sparkGeo = new THREE.BufferGeometry();
    sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3));
    const sparks = new THREE.Points(
      sparkGeo,
      new THREE.PointsMaterial({
        color: new THREE.Color(3.2, 2.2, 0.85),
        map: this.sparkTex,
        size: 0.16,
        transparent: true,
        opacity: 1.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    grp.add(sparks);
    this.group.add(grp);

    this.discoveries.push({
      group: grp,
      pillarMat,
      ringMat,
      sparks,
      sparkPos,
      origin: new THREE.Vector3(pos.x, pos.y, pos.z),
      life: 0,
      maxLife: 4.6,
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
    this.group.add(mesh);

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
    quality: QualityPreset
  ): void {
    this.updateRain(dt, atmo, player, quality);
    this.updateValleyMist(dt, elapsed, atmo);
    this.updatePollenAndFireflies(dt, elapsed, atmo, quality);
    this.updateBreathVapor(dt, atmo, player);
    this.updateBurstsAndEffects(dt, elapsed, atmo, cameraPos);
  }

  private updateRain(dt: number, atmo: AtmosphereState, player: PlayerTransform, quality: QualityPreset): void {
    const intensity = atmo.rainIntensity;
    const raining = intensity > 0.02 && !atmo.isUnderwater && !player.inShelter;
    this.rainLines.visible = raining;
    if (!raining) return;

    const activeCount =
      quality === 'ultra'
        ? Math.floor(this.rainMaxCount * Math.max(0.25, intensity))
        : quality === 'high'
        ? Math.floor(this.rainMaxCount * 0.72 * Math.max(0.25, intensity))
        : Math.floor(this.rainMaxCount * 0.45 * Math.max(0.25, intensity));

    const mat = this.rainLines.material as THREE.LineBasicMaterial;
    mat.opacity = Math.min(0.58, intensity * 0.54);

    const fallSpeed = 21.0 + intensity * 9.0;
    const slantX = atmo.windDirX * (0.14 + atmo.windSpeed * 0.42);
    const slantZ = atmo.windDirZ * (0.14 + atmo.windSpeed * 0.42);
    const streakLen = 0.55 + intensity * 0.45 + atmo.windSpeed * 0.35;

    const px = player.position.x;
    const py = player.position.y;
    const pz = player.position.z;
    const halfH = 11;
    const fullH = 22;
    const span = this.rainArea * 2;

    const pos = this.rainPositions;
    const seeds = this.rainSeeds;

    for (let i = 0; i < activeCount; i++) {
      const sIdx = i * 4;
      let ox = seeds[sIdx];
      let oy = seeds[sIdx + 1];
      let oz = seeds[sIdx + 2];
      const spd = seeds[sIdx + 3];

      oy -= dt * fallSpeed * spd;
      ox += slantX * dt * fallSpeed * spd * 0.65;
      oz += slantZ * dt * fallSpeed * spd * 0.65;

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

      const pIdx = i * 6;
      pos[pIdx] = wx;
      pos[pIdx + 1] = wy;
      pos[pIdx + 2] = wz;
      // Tail angled opposite wind/rain slant!
      pos[pIdx + 3] = wx - slantX * streakLen;
      pos[pIdx + 4] = wy + streakLen;
      pos[pIdx + 5] = wz - slantZ * streakLen;
    }

    const attr = this.rainLines.geometry.attributes.position as THREE.BufferAttribute;
    attr.needsUpdate = true;
    this.rainLines.geometry.setDrawRange(0, activeCount * 2);
  }

  private updateValleyMist(dt: number, elapsed: number, atmo: AtmosphereState): void {
    // Valley mist ribbons shimmer softly at dawn, dense foggy 'misty' weather, and calm cool nights
    const isDawn = !atmo.isNight && atmo.timeOfDay >= 5.3 && atmo.timeOfDay <= 8.4;
    let mistDensity = 0.0;
    if (atmo.isUnderwater) {
      mistDensity = 0.0;
    } else if (atmo.weather === 'misty') {
      mistDensity = atmo.isNight ? 0.28 : 0.36;
    } else if (isDawn && atmo.weather === 'clear') {
      mistDensity = 0.24;
    } else if (atmo.weather === 'rain' || atmo.weather === 'storm') {
      mistDensity = 0.22 * atmo.weatherIntensity;
    } else if (atmo.isNight && atmo.weather === 'clear') {
      mistDensity = 0.14;
    }

    for (const r of this.mistRibbons) {
      r.mesh.visible = mistDensity > 0.01;
      if (!r.mesh.visible) continue;

      const drift = Math.sin(elapsed * r.speed + r.phase);
      r.mesh.position.x = r.baseX + drift * 4.2 + atmo.windDirX * Math.sin(elapsed * 0.2 + r.phase) * 1.4;
      r.mesh.position.z = r.baseZ + Math.cos(elapsed * r.speed * 0.8 + r.phase) * 3.4;
      r.mesh.position.y = r.baseY + Math.sin(elapsed * 0.45 + r.phase) * 0.22;
      r.mesh.scale.x = r.baseScaleX * (1.0 + Math.sin(elapsed * 0.3 + r.phase) * 0.08);

      const pulse = 0.72 + 0.28 * Math.sin(elapsed * 0.55 + r.phase * 1.7);
      r.mat.opacity = mistDensity * pulse;

      if (atmo.isNight) {
        r.mat.color.setRGB(0.28, 0.36, 0.48);
      } else if (isDawn) {
        r.mat.color.setRGB(0.98, 0.82, 0.68);
      } else {
        r.mat.color.setRGB(atmo.fogColor[0] * 1.15, atmo.fogColor[1] * 1.15, atmo.fogColor[2] * 1.15);
      }
    }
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
      mat.opacity = (1.0 - atmo.cloudCover * 0.55) * (1.0 - atmo.rainIntensity * 3.0) * 0.62;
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
    // Visible cold alpine breath vapor during chilly dawn, night, rain, storm, or freezing temperatures!
    const isChilly =
      !atmo.isUnderwater &&
      (atmo.isNight ||
        atmo.rainIntensity > 0.3 ||
        atmo.weather === 'misty' ||
        (atmo.timeOfDay >= 5.2 && atmo.timeOfDay <= 7.6) ||
        player.position.y > 20.0);

    if (!isChilly || player.inShelter) {
      this.breathTimer = Math.min(this.breathTimer, 0.5);
      return;
    }

    const breathInterval = player.sprinting ? 1.05 : 2.65;
    this.breathTimer -= dt;
    if (this.breathTimer <= 0) {
      this.breathTimer = breathInterval;

      // Emit right in front of player's face along look yaw!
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
      this.group.add(mesh);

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
        this.group.remove(c.mesh);
        this.woodChips.splice(i, 1);
        continue;
      }
      c.vel.y -= 11.5 * dt; // Gravity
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

    // 2. Burst & breath smoke/dust puffs (billboarded smoothly toward camera)
    const updatePuffList = (list: PuffParticle[], drag: number) => {
      for (let i = list.length - 1; i >= 0; i--) {
        const p = list[i];
        p.life += dt;
        if (p.life >= p.maxLife) {
          this.group.remove(p.mesh);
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
        this.group.remove(r.mesh);
        r.mat.dispose();
        this.ripples.splice(i, 1);
        continue;
      }
      const t = r.life / r.maxLife;
      const sc = THREE.MathUtils.lerp(r.startScale, r.endScale, Math.pow(t, 0.75));
      r.mesh.scale.set(sc, sc, 1);
      r.mat.opacity = (1 - t) * 0.6;
    }

    // 4. Golden alpine discovery & summit beacon glow effects
    for (let i = this.discoveries.length - 1; i >= 0; i--) {
      const d = this.discoveries[i];
      d.life += dt;
      if (d.life >= d.maxLife) {
        this.group.remove(d.group);
        d.group.traverse((o) => {
          if (o instanceof THREE.Mesh || o instanceof THREE.Points) {
            o.geometry.dispose();
            (o.material as THREE.Material).dispose();
          }
        });
        this.discoveries.splice(i, 1);
        continue;
      }
      const t = d.life / d.maxLife;
      d.pillarMat.uniforms.uLife.value = t;
      d.ringMat.opacity = (1 - t) * 0.78;
      d.group.rotation.y = elapsed * 0.5;
      const ringScale = 1 + t * 3.8;
      d.group.children[1].scale.set(ringScale, ringScale, 1);
      (d.sparks.material as THREE.PointsMaterial).opacity = Math.max(0, 1 - t * 1.05);

      const posAttr = d.sparks.geometry.attributes.position as THREE.BufferAttribute;
      for (let k = 0; k < posAttr.count; k++) {
        let sy = posAttr.getY(k) + dt * (1.4 + (k % 4) * 0.35);
        let sx = posAttr.getX(k) + Math.sin(elapsed * 2.5 + k) * 0.15 * dt + atmo.windDirX * 0.25 * dt;
        let sz = posAttr.getZ(k) + Math.cos(elapsed * 2.3 + k) * 0.15 * dt + atmo.windDirZ * 0.25 * dt;
        if (sy > 6.2) {
          sy = 0.2;
        }
        posAttr.setXYZ(k, sx, sy, sz);
      }
      posAttr.needsUpdate = true;
    }
  }

  public clearAll(): void {
    for (const c of this.woodChips) this.group.remove(c.mesh);
    this.woodChips = [];
    for (const p of this.burstPuffs) {
      this.group.remove(p.mesh);
      p.mat.dispose();
    }
    this.burstPuffs = [];
    for (const p of this.breathPuffs) {
      this.group.remove(p.mesh);
      p.mat.dispose();
    }
    this.breathPuffs = [];
    for (const r of this.ripples) {
      this.group.remove(r.mesh);
      r.mat.dispose();
    }
    this.ripples = [];
    for (const d of this.discoveries) {
      this.group.remove(d.group);
    }
    this.discoveries = [];
  }
}
