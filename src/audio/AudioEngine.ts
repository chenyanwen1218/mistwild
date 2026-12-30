import type {
  ActionSoundId,
  AtmosphereState,
  AudioFrameState,
  GameSettings,
  SurfaceType,
  Vec3,
} from '../types/game';
import { WORLD_CONFIG } from '../types/game';

export interface IAudioEngine {
  init(terrain?: unknown): Promise<void>;
  resume(): Promise<void>;
  suspend(): void;
  setVolumes(masterOrSettings: number | GameSettings, ambient?: number, sfx?: number): void;
  update(dt: number, frame: AudioFrameState): void;
  playAction(id: ActionSoundId, volume?: number): void;
  playSpatialSound(id: ActionSoundId, x: number, y: number, z: number, volume?: number): void;
  playActionSound(id: ActionSoundId, position?: Vec3, volume?: number): void;
  playFootstep(
    surface: SurfaceType,
    intensityOrPos?: number | Vec3,
    maybeIntensity?: number,
    wetness?: number
  ): void;
  playThunder(intensity?: number): void;
  playSpatialThunder(dirX: number, dirZ: number, distance?: number, intensity?: number): void;
  notifyLightningFlash(dirX: number, dirZ: number, distance: number): void;
  notifyLightningStrike(dirX: number, dirZ: number, distance?: number): void;
  playArrowHit(kind: 'wood' | 'flesh' | 'water', pos?: Vec3, volume?: number): void;
  playTreeCreak(pos: Vec3, intensity?: number): void;
  playDiscoveryChord(pos?: Vec3): void;
  playSummitBeaconChord(): void;
  setSheltered(sheltered: boolean): void;
  setSummitBeaconLit(lit: boolean): void;
  setSummitBeaconPos?(pos: Vec3): void;
  setCreekSampler?(sampler: (x: number, z: number) => { x: number; y: number; z: number; dist: number; rapid: number }): void;
  resetSessionState?(): void;
  dispose(): void;
}

interface LakeShoreVoice {
  panner: PannerNode;
  waveGain: GainNode;
  waveFilter: BiquadFilterNode;
  pebbleGain: GainNode | null;
  pebbleFilter: BiquadFilterNode | null;
  lapPhase: number;
  angleOffset: number;
  playbackRate: number;
}

interface CampfireVoice {
  key: string;
  panner: PannerNode;
  master: GainNode;
  rumbleGain: GainNode;
  hissGain: GainNode;
  crackleTimer: number;
  lastX: number;
  lastY: number;
  lastZ: number;
  sources: AudioBufferSourceNode[];
  filters: BiquadFilterNode[];
}

/**
 * Reference-counted one-shot output wrapper so EVERY temporary PannerNode, rGain, and input GainNode
 * is guaranteed to disconnect cleanly in onended callbacks (zero Web Audio node leaks!).
 */
interface OneShotOutput {
  input: GainNode;
  panner: PannerNode | null;
  rGain: GainNode | null;
  remaining: number;
}

interface CreekVoice {
  panner: PannerNode;
  gain: GainNode;
  rushFilter: BiquadFilterNode;
  sparkleFilter: BiquadFilterNode;
  burblePhase: number;
  offsetT: number;
}

// Exact mountain creek control points matching TerrainSystem CREEK_CONTROL_POINTS
const CREEK_SPLINE: ReadonlyArray<{ x: number; z: number; y: number }> = [
  { x: -28, z: -118, y: 13.4 },
  { x: -17, z: -104, y: 10.6 },
  { x: -23, z: -89, y: 8.1 },
  { x: -12, z: -73, y: 5.5 },
  { x: -15, z: -57, y: 3.2 },
  { x: -5, z: -45, y: 1.35 },
  { x: WORLD_CONFIG.CREEK_END.x, z: WORLD_CONFIG.CREEK_END.z, y: WORLD_CONFIG.LAKE_LEVEL },
];

const LAKE_SHORE_COUNT = 4;
const LAKE_RX = 43.0;
const LAKE_RZ = 33.0;
const LAKE_CX = WORLD_CONFIG.LAKE_CENTER.x;
const LAKE_CZ = WORLD_CONFIG.LAKE_CENTER.z;

const SUMMIT_BEACON_DEFAULT_POS: Vec3 = { x: -62.2, y: 34.0, z: -76.2 };
const SUMMIT_BEACON_ALT_POS: Vec3 = { x: -64.0, y: 34.0, z: -78.0 };

// Warm Alpine D Major / B Minor Pentatonic Palette (Hz)
const SCALE_D_MAJ = [146.83, 220.0, 246.94, 293.66, 329.63, 369.99, 440.0, 493.88, 587.33, 659.25, 739.99, 880.0];
const CHORD_DAWN = [196.0, 246.94, 293.66, 369.99, 440.0]; // Gmaj7/D sunrise warmth
const CHORD_DAWN_2 = [146.83, 220.0, 293.66, 329.63, 440.0]; // Dadd9 sunlight
const CHORD_CAMPFIRE = [146.83, 220.0, 293.66, 369.99, 440.0]; // Cozy Dmaj9
const CHORD_CAMPFIRE_NIGHT = [123.47, 185.0, 220.0, 293.66, 329.63]; // Starry Bm7/D
const CHORD_SUMMIT_DMAJ9 = [73.42, 146.83, 220.0, 293.66, 329.63, 369.99, 440.0, 587.33]; // Epic Dmaj9 alpine roar
const CHORD_SUMMIT_GMAJ9 = [98.0, 146.83, 196.0, 246.94, 293.66, 369.99, 440.0, 587.33]; // Soaring Gmaj9/D summit vista
const CHORD_SUMMIT_AADD9 = [110.0, 164.81, 220.0, 277.18, 329.63, 440.0, 493.88, 659.25]; // Radiant Aadd9 apex
const CHORD_SUMMIT_FINALE = [73.42, 110.0, 146.83, 220.0, 293.66, 369.99, 440.0, 587.33, 739.99]; // Glorious 12s Dmaj9 resolution

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export class AudioEngine implements IAudioEngine {
  private ctx: AudioContext | null = null;
  private initialized = false;
  private disposed = false;

  // Volume state
  private masterVol = 0.85;
  private ambientVol = 0.75;
  private sfxVol = 0.85;

  // Master & bus graph
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private submersionFilter: BiquadFilterNode | null = null;
  private ambientGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private bodyGain: GainNode | null = null;

  // Dynamic 3-space Acoustic Reverb Architecture (Canyon / Wooden Shelter / High Frostspire Ridge)
  private reverbSend: GainNode | null = null;
  private canyonConvolver: ConvolverNode | null = null;
  private shelterConvolver: ConvolverNode | null = null;
  private summitConvolver: ConvolverNode | null = null;
  private canyonRevGain: GainNode | null = null;
  private shelterRevGain: GainNode | null = null;
  private summitRevGain: GainNode | null = null;

  // Shared procedural noise buffers
  private whiteBuffer: AudioBuffer | null = null;
  private pinkBuffer: AudioBuffer | null = null;
  private brownBuffer: AudioBuffer | null = null;

  // Continuous ambient bed nodes
  private windLowGain: GainNode | null = null;
  private windLowFilter: BiquadFilterNode | null = null;
  private canopyGain: GainNode | null = null;
  private canopyFilter: BiquadFilterNode | null = null;
  private shelterWarmthFilter: BiquadFilterNode | null = null;
  private wildlifeOcclusionFilter: BiquadFilterNode | null = null;
  private snowWindGain: GainNode | null = null;
  private snowWindFilter: BiquadFilterNode | null = null;

  // 4 Shore-positioned HRTF Lake Wave PannerNodes
  private shoreWaveVoices: LakeShoreVoice[] = [];

  // 3 Rich Stereo HRTF Mountain Creek Voices along the winding creek spline
  private creekVoices: CreekVoice[] = [];
  private creekPanner: PannerNode | null = null;
  private creekGain: GainNode | null = null;
  private creekFilter1: BiquadFilterNode | null = null;
  private creekFilter2: BiquadFilterNode | null = null;
  private creekSampler:
    | ((x: number, z: number) => { x: number; y: number; z: number; dist: number; rapid: number })
    | null = null;

  // Multi-layered rain & shelter roof acoustics
  private rainOpenGain: GainNode | null = null;
  private rainOpenFilter: BiquadFilterNode | null = null;
  private rainForestGain: GainNode | null = null;
  private rainDropletGain: GainNode | null = null;
  private rainDropletFilter: BiquadFilterNode | null = null;
  private rainRoofGain: GainNode | null = null;
  private rainRoofFilter: BiquadFilterNode | null = null;
  private rainDripTimer = 2.0;

  private underwaterDroneGain: GainNode | null = null;
  private underwaterBubbleTimer = 0;
  private windGustPhase = 0;

  // Spatial campfire voices (up to 4 nearest lit campfires)
  private campfireVoices: CampfireVoice[] = [];
  private readonly MAX_CAMPFIRE_VOICES = 4;

  // Schedulers for wildlife, synchronized directional thunder, physiological body audio & adaptive score
  private birdTimer = 2.5;
  private cricketTimer = 1.6;
  private owlTimer = 16.0;
  private thunderTimer = 4.2;
  private wasLightningFlashing = false;
  private lastLightningTriggerSimTime = -10;
  private lastLightningEventTimestamp = -1;
  private syncedLightningActiveTimer = 0;
  private lastLightningSchedule: { dirX: number; dirZ: number; distance: number; delaySec: number } | null = null;
  private heartbeatTimer = 0;
  private breathPhase = 0;
  private breathTimer = 0;
  private shiverTimer = 0;
  private activeOneShots = 0;
  private simTime = 0;

  // Adaptive Alpine Wilderness Score state
  private scoreNoteTimer = 2.5;
  private scorePadTimer = 0.8;
  private dawnSessionPlayed = false;
  private wasNightCampfire = false;
  private summitBeaconScorePlayed = false;
  private lastSummitChordPlaySimTime = -10;
  private lastSummitChordPerfMs = -1000;
  private summitBeaconAuraTimer = 6.0;
  private summitBeaconFlag = false;
  private summitBeaconPos: Vec3 = { ...SUMMIT_BEACON_DEFAULT_POS };
  private discoveryChordPlayCount = 0;
  private summitSymphonyPlayCount = 0;
  private boundTerrain: unknown = null;
  private lastArrowHitPerfMs = -1000;
  private lastArrowHitKind: 'wood' | 'flesh' | 'water' | '' = '';

  // Cached listener pose & acoustic environment state
  private listenerPos: Vec3 = { x: 0, y: 5, z: 0 };
  private cachedForward: Vec3 = { x: 0, y: 0, z: -1 };
  private cachedSheltered = false;
  private cachedWetness = 0;

  public async init(terrain?: unknown): Promise<void> {
    const terrainCandidate =
      terrain ??
      (typeof window !== 'undefined'
        ? (window as unknown as { __MISTWILD__?: { terrain?: unknown } }).__MISTWILD__?.terrain
        : undefined);
    if (terrainCandidate) this.boundTerrain = terrainCandidate;
    if (this.disposed) return;
    if (this.initialized) {
      await this.resume();
      return;
    }

    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      this.ctx = new AudioCtx();
      this.buildAudioGraph();
      this.initialized = true;
    } catch {
      this.ctx = null;
      this.initialized = false;
    }
  }

  public async resume(): Promise<void> {
    if (!this.ctx || this.disposed) return;
    try {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
    } catch {
      // Ignore autoplay rejection until user gesture
    }
  }

  public suspend(): void {
    if (!this.ctx || this.disposed) return;
    try {
      if (this.ctx.state === 'running') {
        void this.ctx.suspend();
      }
    } catch {
      // ignore
    }
  }

  public setVolumes(masterOrSettings: number | GameSettings, ambient?: number, sfx?: number): void {
    if (typeof masterOrSettings === 'object') {
      this.masterVol = clamp(masterOrSettings.masterVolume, 0, 1);
      this.ambientVol = clamp(masterOrSettings.ambientVolume, 0, 1);
      this.sfxVol = clamp(masterOrSettings.sfxVolume, 0, 1);
    } else {
      this.masterVol = clamp(masterOrSettings, 0, 1);
      if (typeof ambient === 'number') this.ambientVol = clamp(ambient, 0, 1);
      if (typeof sfx === 'number') this.sfxVol = clamp(sfx, 0, 1);
    }

    if (!this.ctx || !this.initialized || this.ctx.state === 'closed') return;
    const now = this.ctx.currentTime;
    if (this.masterGain) this.masterGain.gain.setTargetAtTime(this.masterVol, now, 0.05);
    if (this.ambientGain) this.ambientGain.gain.setTargetAtTime(this.ambientVol, now, 0.05);
    if (this.musicGain) this.musicGain.gain.setTargetAtTime(this.ambientVol * 0.72, now, 0.05);
    if (this.sfxGain) this.sfxGain.gain.setTargetAtTime(this.sfxVol, now, 0.05);
    if (this.bodyGain) {
      this.bodyGain.gain.setTargetAtTime(this.sfxVol * 0.72, now, 0.05);
    }
  }

  public setSheltered(sheltered: boolean): void {
    this.cachedSheltered = sheltered;
  }

  public setSummitBeaconLit(lit: boolean): void {
    const newlyLit = lit && !this.summitBeaconFlag;
    this.summitBeaconFlag = lit;
    if (!lit) {
      this.summitBeaconScorePlayed = false;
      return;
    }
    if (newlyLit && this.initialized && this.ctx && this.ctx.state !== 'closed') {
      this.playSummitBeaconChord();
    }
  }

  public setSummitBeaconPos(pos: Vec3): void {
    this.summitBeaconPos = { x: pos.x, y: pos.y, z: pos.z };
  }

  public setCreekSampler(
    sampler: (x: number, z: number) => { x: number; y: number; z: number; dist: number; rapid: number }
  ): void {
    this.creekSampler = sampler;
  }

  public resetSessionState(): void {
    this.dawnSessionPlayed = false;
    this.wasNightCampfire = false;
    this.summitBeaconScorePlayed = false;
    this.lastSummitChordPlaySimTime = -10;
    this.lastSummitChordPerfMs = -1000;
    this.summitBeaconFlag = false;
    this.summitBeaconAuraTimer = 6.0;
    this.summitBeaconPos = { ...SUMMIT_BEACON_DEFAULT_POS };
    this.lastLightningTriggerSimTime = -10;
    this.lastLightningEventTimestamp = -1;
    this.syncedLightningActiveTimer = 0;
    this.lastLightningSchedule = null;
    this.thunderTimer = 4.2;
    this.wasLightningFlashing = false;
    this.scoreNoteTimer = 2.5;
    this.scorePadTimer = 0.8;
    this.birdTimer = 2.5;
    this.cricketTimer = 1.6;
    this.owlTimer = 16.0;
    this.rainDripTimer = 2.0;
    this.heartbeatTimer = 0;
    this.breathPhase = 0;
    this.breathTimer = 0;
    this.shiverTimer = 0;
    this.lastArrowHitPerfMs = -1000;
    this.lastArrowHitKind = '';
    this.cachedSheltered = false;
    this.cachedWetness = 0;
    this.lastRainIntensity = 0;
    this.syncedLightningActiveTimer = 0;
  }

  public getAudioDiagnostics(): {
    initialized: boolean;
    ctxState: string;
    discoveryChordPlayCount: number;
    summitSymphonyPlayCount: number;
    lastLightningSchedule: { dirX: number; dirZ: number; distance: number; delaySec: number } | null;
  } {
    return {
      initialized: this.initialized,
      ctxState: this.ctx?.state ?? 'none',
      discoveryChordPlayCount: this.discoveryChordPlayCount,
      summitSymphonyPlayCount: this.summitSymphonyPlayCount,
      lastLightningSchedule: this.lastLightningSchedule ? { ...this.lastLightningSchedule } : null,
    };
  }

  public update(dt: number, frame: AudioFrameState): void {
    if (!this.ctx || !this.initialized || this.disposed) return;
    if (this.ctx.state !== 'running') return;

    const clampedDt = clamp(dt, 0.001, 0.1);
    this.simTime += clampedDt;
    this.syncedLightningActiveTimer = Math.max(0, this.syncedLightningActiveTimer - clampedDt);
    const now = this.ctx.currentTime;

    this.listenerPos.x = frame.playerPos.x;
    this.listenerPos.y = frame.playerPos.y;
    this.listenerPos.z = frame.playerPos.z;
    this.cachedForward.x = frame.forward.x;
    this.cachedForward.y = frame.forward.y;
    this.cachedForward.z = frame.forward.z;
    this.cachedSheltered = frame.isSheltered;
    this.cachedWetness = frame.atmosphere.wetness || 0;
    this.updateListenerPose(frame.playerPos, frame.forward, now);

    const atmo = frame.atmosphere as AtmosphereState & {
      snowIntensity?: number;
      summitBeaconLit?: boolean;
    };
    const underwater = frame.underwater || atmo.isUnderwater;
    const sheltered = frame.isSheltered || this.cachedSheltered;

    // Sync optional summitBeaconLit flag on atmosphere frame if supplied!
    if (atmo.summitBeaconLit && !this.summitBeaconFlag) {
      this.setSummitBeaconLit(true);
    }

    // 1. Underwater Low-Pass Submersion Filter
    if (this.submersionFilter && this.underwaterDroneGain) {
      const targetCutoff = underwater ? 340 : 19500;
      const targetQ = underwater ? 1.45 : 0.7;
      this.submersionFilter.frequency.setTargetAtTime(targetCutoff, now, 0.14);
      this.submersionFilter.Q.setTargetAtTime(targetQ, now, 0.14);
      this.underwaterDroneGain.gain.setTargetAtTime(underwater ? 0.24 : 0.0001, now, 0.18);
    }

    // 2. Dynamic Acoustic Reverb Switching (Wooden Shelter vs Alpine Canyon vs Frostspire Cliff Echo!)
    this.updateAcousticReverbSpace(sheltered, underwater, frame.playerPos.y, now);

    // 2b. Shelter Exterior Wildlife & World Acoustic Occlusion Filter (cozy muffled timber shelter!)
    if (this.wildlifeOcclusionFilter) {
      this.wildlifeOcclusionFilter.frequency.setTargetAtTime(
        underwater ? 380 : sheltered ? 1650 : 19500,
        now,
        0.22
      );
    }

    // 3. Dynamic Alpine Wind, Conifer Canopy & High-Altitude Snow Flurry Whistle
    this.windGustPhase += clampedDt * (0.42 + atmo.windSpeed * 0.65);
    const gust =
      0.68 +
      0.22 * Math.sin(this.windGustPhase * 0.73) +
      0.1 * Math.sin(this.windGustPhase * 1.93 + 1.1);
    const isSnowWeather = atmo.weather === 'snow' || (atmo.snowIntensity ?? 0) > 0.1;
    const altitudeWindBoost = clamp((frame.playerPos.y - 14) / 20, 0, 1.0) * (isSnowWeather ? 0.68 : 0.42);
    const windAmt = clamp(
      atmo.windSpeed * gust + altitudeWindBoost * (0.7 + 0.3 * Math.sin(this.windGustPhase * 1.4)),
      0.05,
      1.5
    );
    const shelterMuffle = sheltered ? 0.28 : 1.0;

    if (this.windLowGain && this.windLowFilter) {
      const lowTarget = (0.045 + windAmt * (isSnowWeather ? 0.34 : 0.27)) * (sheltered ? 0.44 : 1.0);
      this.windLowGain.gain.setTargetAtTime(lowTarget, now, 0.22);
      this.windLowFilter.frequency.setTargetAtTime(
        sheltered ? 115 + windAmt * 85 : 130 + windAmt * 380,
        now,
        0.24
      );
    }
    if (this.canopyGain && this.canopyFilter) {
      const canopyTarget = (0.015 + windAmt * 0.18) * shelterMuffle;
      this.canopyGain.gain.setTargetAtTime(canopyTarget, now, 0.22);
      const ridgeWhistle = frame.playerPos.y > 22 || isSnowWeather ? 1250 : 0;
      this.canopyFilter.frequency.setTargetAtTime(
        sheltered ? 680 : 940 + windAmt * 1350 + ridgeWhistle,
        now,
        0.24
      );
    }
    if (this.snowWindGain && this.snowWindFilter) {
      const snowTarget = isSnowWeather && !underwater ? (sheltered ? 0.045 : 0.14 + windAmt * 0.14) : 0.0001;
      this.snowWindGain.gain.setTargetAtTime(snowTarget, now, 0.25);
      this.snowWindFilter.frequency.setTargetAtTime(
        1350 + Math.sin(this.windGustPhase * 2.3) * 340 + windAmt * 520,
        now,
        0.22
      );
    }
    if (this.shelterWarmthFilter) {
      // Subtle warm timber enclosure filter on exterior world wind/canopy/water when under shelter roof
      this.shelterWarmthFilter.frequency.setTargetAtTime(sheltered ? 1550 : 19500, now, 0.2);
    }

    // 4. Spatial Lake Shore Waves (4 HRTF PannerNodes positioned right beside player along Mirrorwater Tarn's shoreline!)
    this.updateLakeShoreWaves(clampedDt, frame, underwater, sheltered, now);

    // 5. Rich Stereo Mountain Creek Rush (HRTF panned along actual meandering creek spline!)
    this.updateMountainCreekAudio(frame, underwater, sheltered, now);

    // 6. Multi-Layer Rain, Snow Hush & Shelter Roof Acoustics
    this.updateRainAndRoofAudio(clampedDt, atmo.rainIntensity, underwater, sheltered, now, isSnowWeather);

    // 7. Underwater subtle bubble resonance
    if (underwater) {
      this.underwaterBubbleTimer -= clampedDt;
      if (this.underwaterBubbleTimer <= 0) {
        this.underwaterBubbleTimer = 0.55 + Math.random() * 1.3;
        this.playUnderwaterBubble();
      }
    } else {
      this.underwaterBubbleTimer = 0.2;
    }

    // 8. True 3D HRTF Spatial Campfires (+ auto-inject lit Frostspire Summit Beacon roaring fire!)
    this.updateSpatialCampfires(clampedDt, frame.campfires, atmo.rainIntensity, underwater, sheltered, now);

    // 9. Wildlife Biophony & Synchronized Spatial Directional Delayed Storm Thunder
    this.updateWildlifeAndWeatherAudio(clampedDt, frame, underwater, sheltered);

    // 10. Physiological Body Audio (Heartbeat, Heavy Breathing, Cold Shivering)
    this.updateBodyAudio(clampedDt, frame, underwater);

    // 11. AAA Adaptive Breathing Alpine Ambient Wilderness Score
    this.updateAdaptiveAlpineScore(clampedDt, frame, underwater);
  }

  public playAction(id: ActionSoundId, volume = 0.75): void {
    if (!this.ctx || !this.initialized || this.disposed || this.ctx.state !== 'running') return;
    this.triggerActionSynth(id, undefined, undefined, clamp(volume, 0, 1.3));
  }

  public playSpatialSound(id: ActionSoundId, x: number, y: number, z: number, volume = 0.9): void {
    if (!this.ctx || !this.initialized || this.disposed || this.ctx.state !== 'running') return;
    this.triggerActionSynth(id, { x, y, z }, undefined, clamp(volume, 0, 1.3));
  }

  public playActionSound(id: ActionSoundId, position?: Vec3, volume = 0.75): void {
    if (!this.ctx || !this.initialized || this.disposed || this.ctx.state !== 'running') return;
    this.triggerActionSynth(id, position, undefined, clamp(volume, 0, 1.3));
  }

  public playFootstep(
    surface: SurfaceType,
    intensityOrPos: number | Vec3 = 0.65,
    maybeIntensity?: number,
    wetness?: number
  ): void {
    if (!this.ctx || !this.initialized || this.disposed || this.ctx.state !== 'running') return;
    if (this.activeOneShots >= 28) return;

    let intensity = 0.65;
    let pos: Vec3 | undefined;
    if (typeof intensityOrPos === 'number') {
      intensity = clamp(intensityOrPos, 0.1, 1.2);
    } else if (intensityOrPos) {
      pos = intensityOrPos;
      intensity = clamp(maybeIntensity ?? 0.65, 0.1, 1.2);
    }

    const rainWetness =
      wetness !== undefined
        ? clamp(wetness, 0, 1)
        : clamp(Math.max(this.cachedWetness, this.lastRainIntensity * 0.85), 0, 1);

    const ctx = this.ctx;
    const now = ctx.currentTime;
    const out = this.createOneShotOutput(pos, 1.5, 28, 1.35);
    if (!out) return;

    const pitchJitter = 0.88 + Math.random() * 0.24;
    const vol = 0.28 * intensity;

    switch (surface) {
      case 'grass': {
        this.oneShotNoise(out, now, 0.11, 'bandpass', 1350 * pitchJitter, 1.1, vol * 0.9, 0.035);
        this.oneShotTone(out, now, 0.075, 98 * pitchJitter, 58 * pitchJitter, 'sine', vol * 0.75);
        break;
      }
      case 'forest': {
        this.oneShotTone(out, now, 0.08, 112 * pitchJitter, 64 * pitchJitter, 'sine', vol * 0.8);
        this.oneShotNoise(out, now, 0.13, 'bandpass', 1900 * pitchJitter, 1.5, vol * 0.85, 0.03);
        if (Math.random() < 0.65) {
          this.oneShotNoise(out, now + 0.018, 0.032, 'highpass', 2900 * pitchJitter, 2.2, vol * 1.15, 0.005);
        }
        break;
      }
      case 'gravel': {
        this.oneShotNoise(out, now, 0.14, 'bandpass', 1650 * pitchJitter, 0.9, vol * 0.95, 0.02);
        for (let k = 0; k < 4; k++) {
          const offset = k * 0.018 + Math.random() * 0.014;
          this.oneShotNoise(
            out,
            now + offset,
            0.025,
            'bandpass',
            (2200 + Math.random() * 2600) * pitchJitter,
            4.0,
            vol * 0.9,
            0.003
          );
        }
        this.oneShotTone(out, now, 0.06, 120 * pitchJitter, 72 * pitchJitter, 'triangle', vol * 0.55);
        break;
      }
      case 'rock': {
        this.oneShotTone(out, now, 0.065, 185 * pitchJitter, 92 * pitchJitter, 'triangle', vol * 1.05);
        this.oneShotNoise(out, now, 0.09, 'bandpass', 2400 * pitchJitter, 1.8, vol * 0.85, 0.008);
        this.oneShotNoise(out, now + 0.025, 0.05, 'highpass', 3400 * pitchJitter, 1.0, vol * 0.4, 0.006);
        break;
      }
      case 'snow': {
        this.oneShotNoise(out, now, 0.15, 'bandpass', 1150 * pitchJitter, 3.6, vol * 1.15, 0.025);
        this.oneShotNoise(out, now + 0.035, 0.11, 'bandpass', 1650 * pitchJitter, 4.4, vol * 0.85, 0.02);
        this.oneShotTone(out, now, 0.08, 84 * pitchJitter, 48 * pitchJitter, 'sine', vol * 0.55);
        break;
      }
      case 'wood': {
        this.oneShotTone(out, now, 0.095, 148 * pitchJitter, 92 * pitchJitter, 'triangle', vol * 1.15);
        this.oneShotTone(out, now, 0.07, 295 * pitchJitter, 220 * pitchJitter, 'sine', vol * 0.55);
        this.oneShotNoise(out, now, 0.05, 'bandpass', 920 * pitchJitter, 2.5, vol * 0.55, 0.005);
        break;
      }
      case 'water': {
        this.oneShotNoiseSweep(out, now, 0.22, 650 * pitchJitter, 1650 * pitchJitter, 520 * pitchJitter, 1.4, vol * 1.25);
        this.oneShotTone(out, now + 0.05, 0.07, 480 * pitchJitter, 780 * pitchJitter, 'sine', vol * 0.45);
        break;
      }
    }

    // Wet-rain damp footstep layer (squelch / wet mud / puddle slap)!
    if (rainWetness > 0.16 && surface !== 'water' && surface !== 'snow') {
      const wetAmt = clamp((rainWetness - 0.15) / 0.85, 0, 1);
      this.oneShotNoiseSweep(
        out,
        now + 0.01,
        0.13,
        520 * pitchJitter,
        1320 * pitchJitter,
        440 * pitchJitter,
        2.1,
        vol * 0.92 * wetAmt,
        'pink'
      );
      this.oneShotTone(out, now + 0.03, 0.065, 260 * pitchJitter, 460 * pitchJitter, 'sine', vol * 0.42 * wetAmt);
      if (surface === 'rock' || surface === 'wood') {
        // Crisp damp splash droplet on hard wet surface
        this.oneShotNoise(out, now + 0.02, 0.045, 'bandpass', 2800 * pitchJitter, 2.6, vol * 0.65 * wetAmt, 0.004);
      }
    }

    this.releaseOneShotWhenDone(out);
  }

  /**
   * Spatial directional thunder originating from the EXACT lightning azimuth,
   * delayed realistically by physical `distance / 340s` with multi-peak alpine canyon slap-back echo!
   */
  public playSpatialThunder(dirX: number, dirZ: number, distance = 260, intensity = 1.0): void {
    let len = Math.hypot(dirX, dirZ);
    let ndx: number;
    let ndz: number;
    if (len < 1e-4) {
      const a = Math.random() * Math.PI * 2;
      ndx = Math.cos(a);
      ndz = Math.sin(a);
    } else {
      ndx = dirX / len;
      ndz = dirZ / len;
    }

    const dist = clamp(distance, 55, 750);
    // Physical speed of sound in alpine air (340 m/s)
    const delaySec = clamp(dist / 340, 0.12, 2.35);
    this.lastLightningSchedule = { dirX: ndx, dirZ: ndz, distance: dist, delaySec };

    if (!this.ctx || !this.initialized || this.disposed || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const vol = clamp(intensity, 0.25, 1.35);
    const closeFactor = clamp(1 - (dist - 60) / 480, 0, 1);
    const shelterOccluded = this.cachedSheltered;
    const shelterFreqScale = shelterOccluded ? 0.45 : 1.0;
    const shelterVolScale = shelterOccluded ? 0.68 : 1.0;

    // Main strike position along exact lightning azimuth in 3D space!
    const strikePos: Vec3 = {
      x: this.listenerPos.x + ndx * dist,
      y: this.listenerPos.y + clamp(dist * 0.22, 22, 118),
      z: this.listenerPos.z + ndz * dist,
    };
    const out = this.createOneShotOutput(strikePos, dist * 0.92, dist * 2.6, 0.22, shelterOccluded ? 0.22 : 0.54);
    if (!out) return;

    const t0 = now + delaySec;

    // 1. Tearing close-range lightning crack (sharper when close, muffled rolling crack when distant/sheltered)
    this.oneShotNoise(
      out,
      t0,
      0.32 + (1 - closeFactor) * 0.18,
      'lowpass',
      (360 + closeFactor * 1950) * shelterFreqScale,
      0.9,
      (0.24 + closeFactor * 0.46) * vol * shelterVolScale,
      0.006
    );
    // 2. Deep sub-bass concussion boom
    this.oneShotTone(out, t0 + 0.025, 2.0, 76 - closeFactor * 12, 25, 'sine', 0.58 * vol * shelterVolScale);
    // 3. Rolling alpine valley thunder peals across peaks
    this.oneShotNoiseSweep(out, t0 + 0.14, 3.1, 165 * shelterFreqScale, 98 * shelterFreqScale, 40, 1.4, 0.82 * vol * shelterVolScale, 'brown');
    this.oneShotNoiseSweep(out, t0 + 0.84, 2.45, 130 * shelterFreqScale, 76 * shelterFreqScale, 34, 1.75, 0.56 * vol * shelterVolScale, 'brown');
    this.oneShotNoiseSweep(out, t0 + 1.62, 2.05, 102 * shelterFreqScale, 62 * shelterFreqScale, 31, 1.9, 0.36 * vol * shelterVolScale, 'brown');
    this.releaseOneShotWhenDone(out);

    // 4. Three directional Alpine Canyon Slap-Back Echoes (bouncing off Frostspire & eastern granite walls!)
    const baseAngle = Math.atan2(ndz, ndx);
    const echoSpecs = [
      { dAngle: 0.56, extraDist: 145, delayOffset: 0.46, gainScale: 0.48 },
      { dAngle: -0.64, extraDist: 195, delayOffset: 1.04, gainScale: 0.36 },
      { dAngle: 1.18, extraDist: 265, delayOffset: 1.68, gainScale: 0.22 },
    ];
    for (const echo of echoSpecs) {
      const ea = baseAngle + echo.dAngle;
      const eDist = dist + echo.extraDist;
      const echoPos: Vec3 = {
        x: this.listenerPos.x + Math.cos(ea) * eDist,
        y: this.listenerPos.y + 56,
        z: this.listenerPos.z + Math.sin(ea) * eDist,
      };
      const echoOut = this.createOneShotOutput(echoPos, eDist * 0.9, eDist * 2.5, 0.22, 0.68);
      if (!echoOut) continue;
      const et0 = t0 + echo.delayOffset;
      this.oneShotNoiseSweep(
        echoOut,
        et0,
        2.35,
        118 * shelterFreqScale,
        76 * shelterFreqScale,
        38,
        1.6,
        0.76 * vol * echo.gainScale * shelterVolScale,
        'brown'
      );
      this.oneShotTone(echoOut, et0 + 0.08, 1.5, 58, 29, 'sine', 0.38 * vol * echo.gainScale * shelterVolScale);
      this.releaseOneShotWhenDone(echoOut);
    }
  }

  /**
   * Exact visual-to-audio lightning synchronization hook!
   * Forwarded by GameEngine whenever SkyWeatherSystem flashes lightning from (dirX, dirZ) at distance (m).
   * Schedules spatial thunder from that EXACT sky azimuth after physical `distance / 340s` delay with alpine canyon echo!
   */
  public notifyLightningFlash(dirX: number, dirZ: number, distance = 260): void {
    // Deduplicate within 0.45s so both explicit GameEngine forwarding AND update(frame.atmosphere) never double-fire!
    if (this.simTime - this.lastLightningTriggerSimTime < 0.45) {
      return;
    }
    this.lastLightningTriggerSimTime = this.simTime;
    this.syncedLightningActiveTimer = 14.0;
    const dist = clamp(distance, 55, 750);
    const intensity = clamp(1.22 - (dist - 90) / 580, 0.48, 1.22);
    this.playSpatialThunder(dirX, dirZ, dist, intensity);
  }

  public notifyLightningStrike(dirX: number, dirZ: number, distance?: number): void {
    const dist = distance ?? 170 + Math.random() * 260;
    this.notifyLightningFlash(dirX, dirZ, dist);
  }

  public playThunder(intensity = 0.9): void {
    // Backwards-compatible directional thunder with realistic strike distance & valley echo
    const ang = Math.random() * Math.PI * 2;
    const dist = 150 + Math.random() * 290;
    this.playSpatialThunder(Math.cos(ang), Math.sin(ang), dist, intensity);
  }

  /**
   * Specialized directional arrow impact Foley: crisp wood-thunk & shaft quiver, deep flesh hit, or water plunge!
   * Deduplicates rapid duplicate triggers within 35ms so a single arrow hit ALWAYS plays once crisply!
   */
  public playArrowHit(kind: 'wood' | 'flesh' | 'water', pos?: Vec3, volume = 0.9): void {
    const perfNow = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (perfNow - this.lastArrowHitPerfMs < 35) {
      return;
    }
    this.lastArrowHitPerfMs = perfNow;
    this.lastArrowHitKind = kind;

    if (!this.ctx || !this.initialized || this.disposed || this.ctx.state !== 'running') return;
    if (this.activeOneShots >= 28) return;
    const now = this.ctx.currentTime;
    const reverb = kind === 'water' ? 0.16 : 0.28;
    const out = this.createOneShotOutput(pos, 2.2, 40, 1.15, reverb);
    if (!out) return;
    const vol = clamp(volume, 0.1, 1.3);

    if (kind === 'wood') {
      // Crisp pine-trunk thwack + sharp splinter + decaying arrow shaft quiver!
      this.oneShotTone(out, now, 0.085, 240, 92, 'triangle', 0.72 * vol);
      this.oneShotNoise(out, now, 0.055, 'bandpass', 2450, 2.2, 0.68 * vol, 0.002);
      this.oneShotTone(out, now + 0.025, 0.22, 760, 680, 'sine', 0.28 * vol);
      this.oneShotTone(out, now + 0.025, 0.16, 1120, 980, 'sine', 0.16 * vol);
    } else if (kind === 'flesh') {
      // Deep muted thud + fabric/body impact
      this.oneShotTone(out, now, 0.11, 155, 46, 'sine', 0.85 * vol);
      this.oneShotNoise(out, now, 0.08, 'lowpass', 920, 1.1, 0.55 * vol, 0.004);
    } else {
      // Arrow liquid plunge into Mirrorwater Tarn!
      this.oneShotNoiseSweep(out, now, 0.26, 720, 1950, 480, 1.5, 0.78 * vol, 'pink');
      this.oneShotTone(out, now + 0.04, 0.11, 520, 1180, 'sine', 0.42 * vol);
      this.oneShotTone(out, now + 0.11, 0.09, 940, 1520, 'sine', 0.28 * vol);
    }

    this.releaseOneShotWhenDone(out);
  }

  /**
   * Progressive fibrous timber wood-creak when a tree is chopped (1st/2nd axe hit) or swaying heavily in storm!
   */
  public playTreeCreak(pos: Vec3, intensity = 0.65): void {
    if (!this.ctx || !this.initialized || this.disposed || this.ctx.state !== 'running') return;
    if (this.activeOneShots >= 28) return;
    const now = this.ctx.currentTime;
    const out = this.createOneShotOutput(pos, 3.0, 44, 1.05, 0.42);
    if (!out) return;
    const vol = clamp(intensity, 0.2, 1.3);

    // Straining fibrous trunk groan + sudden dry wood splinter crack!
    const baseF = 92 + Math.random() * 44;
    this.oneShotTone(out, now, 0.42, baseF, baseF * 0.72, 'sawtooth', 0.22 * vol, 0.04);
    this.oneShotTone(out, now + 0.09, 0.36, baseF * 1.48, baseF * 1.15, 'sawtooth', 0.16 * vol, 0.05);
    this.oneShotNoiseSweep(out, now + 0.05, 0.38, 460, 980, 620, 3.8, 0.32 * vol, 'pink');
    // Sharp splinter pop!
    this.oneShotNoise(out, now + 0.16, 0.055, 'bandpass', 2150, 2.4, 0.45 * vol, 0.003);
    this.oneShotNoise(out, now + 0.27, 0.045, 'highpass', 3100, 1.8, 0.34 * vol, 0.003);

    this.releaseOneShotWhenDone(out);
  }

  /**
   * Warm, chiming alpine harmonic triad upon discovering a wilderness landmark!
   * Plays a lush D-major harmonic triad + crystalline high alpine chime + gentle harmonic pad bloom.
   */
  public playDiscoveryChord(pos?: Vec3): void {
    this.discoveryChordPlayCount += 1;
    if (!this.ctx || !this.initialized || this.disposed || this.ctx.state === 'closed') return;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    if (this.ctx.state !== 'running') return;

    const ctx = this.ctx;
    const now = ctx.currentTime + 0.02;
    const out = this.createOneShotOutput(pos, 4.0, 58, 0.9, 0.82);
    if (!out) return;

    // 1. Warm glowing D-major harmonic triad pad cushion (D4 + F#4 + A4)
    this.playAlpinePadChord(out, [146.83, 293.66, 369.99, 440.0], now, 0.22, 1.35, 1.6, 0.14);

    // 2. Luminous chiming plucked alpine harmonic triad (D4 -> F#4 -> A4 -> D5 -> E5 -> F#5)
    const triadNotes = [293.66, 369.99, 440.0, 587.33, 659.25, 739.99];
    triadNotes.forEach((freq, i) => {
      const t0 = now + i * 0.115;
      this.playPluckedAlpineNote(out, freq, t0, 3.0 - i * 0.16, (0.22 - i * 0.022) * 1.05, 0.85);
    });

    // 3. Delicate crystalline alpine bell shimmer overtone (A5) fading over the valley
    this.playBronzeAlpineBell(out, 880.0, now + 0.46, 2.6, 0.065);

    this.releaseOneShotWhenDone(out);
  }

  /**
   * Truly breathtaking 12-second Frostspire Summit Beacon Symphony!
   * Movement I  (0.0s..4.8s): Deep cast-bronze alpine bell harmonics + majestic alpine horn/brass swell
   * Movement II (0.5s..8.2s): Soaring warm D-major acoustic harp & fingerpicked guitar progression (Dmaj9 -> Gmaj9 -> Aadd9)
   * Movement III(7.6s..12.0s): Radiant Dmaj9 alpine resolution + shimmering summit bells + 4-tap stereo mountain canyon echo!
   */
  public playSummitBeaconChord(): void {
    this.summitBeaconFlag = true;
    this.summitBeaconScorePlayed = true;

    if (!this.ctx || !this.initialized || this.disposed || this.ctx.state === 'closed') return;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    if (this.ctx.state !== 'running') return;

    // Prevent double overlapping symphonies when both setSummitBeaconLit(true) & GameEngine call playSummitBeaconChord()!
    const perfNow = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (this.simTime - this.lastSummitChordPlaySimTime < 3.0 || perfNow - this.lastSummitChordPerfMs < 1500) {
      return;
    }
    this.lastSummitChordPlaySimTime = this.simTime;
    this.lastSummitChordPerfMs = perfNow;
    this.summitSymphonyPlayCount += 1;

    const ctx = this.ctx;
    const now = ctx.currentTime + 0.05;

    // Dedicated Symphony Bus with 4-Tap Stereo Alpine Mountain Canyon Echo Network!
    const symBus = ctx.createGain();
    symBus.gain.value = 1.05;
    const dryOut = ctx.createGain();
    dryOut.gain.value = 0.86;
    const canyonRevOut = ctx.createGain();
    canyonRevOut.gain.value = 0.88;

    symBus.connect(dryOut);
    dryOut.connect(this.sfxGain!);
    dryOut.connect(this.musicGain!);
    symBus.connect(canyonRevOut);
    canyonRevOut.connect(this.reverbSend!);

    // 4-Tap Stereo Mountain Canyon Echo Network (Frostspire granite slap-back rolling down to Mirrorwater Tarn!)
    const echoTaps: Array<{ delay: number; pan: number; lp: number; gain: number }> = [
      { delay: 0.34, pan: -0.58, lp: 2800, gain: 0.32 },
      { delay: 0.72, pan: 0.62, lp: 2100, gain: 0.24 },
      { delay: 1.24, pan: -0.42, lp: 1450, gain: 0.16 },
      { delay: 1.92, pan: 0.45, lp: 980, gain: 0.1 },
    ];
    const echoNodes: AudioNode[] = [symBus, dryOut, canyonRevOut];
    for (const tap of echoTaps) {
      const delayNode = ctx.createDelay(2.5);
      delayNode.delayTime.setValueAtTime(tap.delay, now);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(tap.lp, now);
      const g = ctx.createGain();
      g.gain.setValueAtTime(tap.gain, now);
      symBus.connect(delayNode).connect(lp).connect(g);
      if (typeof ctx.createStereoPanner === 'function') {
        const sp = ctx.createStereoPanner();
        sp.pan.setValueAtTime(tap.pan, now);
        g.connect(sp).connect(this.musicGain!);
        echoNodes.push(sp);
      } else {
        g.connect(this.musicGain!);
      }
      echoNodes.push(delayNode, lp, g);
    }

    const symDest: OneShotOutput = { input: symBus, panner: null, rGain: null, remaining: 1 };

    // =========================================================================
    // MOVEMENT I (0.0s .. 4.8s) — DEEP RESONANT ALPINE BRONZE BELL & BRASS HORN SWELL
    // =========================================================================
    this.playBronzeAlpineBell(symDest, 73.42, now, 6.8, 0.34); // Deep D2 cathedral bronze bell toll
    this.playBronzeAlpineBell(symDest, 110.0, now + 0.14, 6.2, 0.24); // Resonant A2 fifth bell harmonic
    this.playBronzeAlpineBell(symDest, 146.83, now + 1.85, 5.4, 0.22); // Second proud D3 alpine bell toll
    this.playBronzeAlpineBell(symDest, 220.0, now + 2.02, 4.8, 0.16); // Shimmering A3 overtone bell

    // Warm Alpine French Horn / Brass Swell rising out of the mountain mist (0.1s..5.2s)
    this.playAlpineBrassSwell(symDest, [73.42, 110.0, 146.83, 185.0, 220.0], now + 0.08, 1.9, 2.1, 2.4, 0.26);

    // =========================================================================
    // MOVEMENT II (0.4s .. 8.4s) — SOARING D-MAJOR ALPINE PAD & HARP/GUITAR SWELL
    // =========================================================================
    // Chord progression across the 12-second arc: Dmaj9 -> Gmaj9/D -> Aadd9 -> Glorious Dmaj9 Finale
    this.playAlpinePadChord(symDest, CHORD_SUMMIT_DMAJ9, now + 0.3, 1.6, 2.4, 2.8, 0.24);
    this.playAlpinePadChord(symDest, CHORD_SUMMIT_GMAJ9, now + 3.2, 1.6, 2.2, 2.8, 0.23);
    this.playAlpinePadChord(symDest, CHORD_SUMMIT_AADD9, now + 5.6, 1.5, 1.9, 2.6, 0.22);
    // Movement III Resolution Bloom (7.8s .. 12.0s!)
    this.playAlpinePadChord(symDest, CHORD_SUMMIT_FINALE, now + 7.6, 1.35, 2.0, 2.45, 0.28);

    // Soaring D-major Acoustic Harp / Fingerpicked Alpine Guitar Wave 1 (1.0s .. 4.4s)
    const arpWave1 = [146.83, 220.0, 293.66, 369.99, 440.0, 493.88, 587.33, 659.25];
    arpWave1.forEach((freq, i) => {
      this.playPluckedAlpineNote(symDest, freq, now + 0.95 + i * 0.36, 3.4, 0.2 - i * 0.012, 0.82);
    });

    // Soaring Acoustic Harp / Guitar Wave 2 — Gmaj9 Sunrise Lift (4.5s .. 7.8s)
    const arpWave2 = [196.0, 246.94, 293.66, 369.99, 440.0, 587.33, 659.25, 739.99, 880.0];
    arpWave2.forEach((freq, i) => {
      this.playPluckedAlpineNote(symDest, freq, now + 4.55 + i * 0.34, 3.5, 0.19 - i * 0.01, 0.9);
    });

    // =========================================================================
    // MOVEMENT III (7.8s .. 12.0s) — TRIUMPHANT PEAK ARPEGGIO & SHIMMERING SUMMIT BELLS
    // =========================================================================
    const arpWave3 = [293.66, 440.0, 587.33, 659.25, 739.99, 880.0, 1174.66];
    arpWave3.forEach((freq, i) => {
      this.playPluckedAlpineNote(symDest, freq, now + 7.85 + i * 0.38, 3.8, 0.2 - i * 0.014, 0.96);
    });

    // Final triumphant alpine brass harmonic lift & crystalline summit bells echoing down into the valley!
    this.playAlpineBrassSwell(symDest, [146.83, 220.0, 293.66, 369.99, 440.0], now + 7.7, 1.1, 1.8, 2.4, 0.22);
    this.playBronzeAlpineBell(symDest, 293.66, now + 8.2, 3.8, 0.18); // D4 warm bronze chime
    this.playBronzeAlpineBell(symDest, 587.33, now + 8.9, 3.1, 0.15); // D5 summit light bell
    this.playBronzeAlpineBell(symDest, 880.0, now + 9.6, 2.4, 0.12); // A5 starry peak chime
    this.playBronzeAlpineBell(symDest, 1174.66, now + 10.25, 1.75, 0.095); // D6 crystalline valley shimmer

    // Disconnect symphony bus & echo network cleanly after 13.2 seconds (zero Web Audio node leaks!)
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        for (const n of echoNodes) {
          try {
            n.disconnect();
          } catch {
            // ignore
          }
        }
      }, 13200);
    }
    this.releaseOneShotWhenDone(symDest);
  }

  public dispose(): void {
    this.disposed = true;
    this.initialized = false;
    if (this.ctx) {
      for (const v of this.campfireVoices) {
        try {
          for (const src of v.sources) {
            src.stop();
            src.disconnect();
          }
          for (const f of v.filters) f.disconnect();
          v.master.disconnect();
          v.panner.disconnect();
        } catch {
          // ignore
        }
      }
      this.campfireVoices = [];
      try {
        void this.ctx.close();
      } catch {
        // ignore
      }
      this.ctx = null;
    }
  }

  // ============================================================================
  // Graph Construction & 3-Space Procedural Impulse Responses
  // ============================================================================

  private buildAudioGraph(): void {
    const ctx = this.ctx!;
    const sr = ctx.sampleRate;

    // Shared procedural noise buffers (3.5s each, clean loop boundaries)
    const len = Math.floor(sr * 3.5);
    this.whiteBuffer = ctx.createBuffer(1, len, sr);
    this.pinkBuffer = ctx.createBuffer(1, len, sr);
    this.brownBuffer = ctx.createBuffer(1, len, sr);

    const wData = this.whiteBuffer.getChannelData(0);
    const pData = this.pinkBuffer.getChannelData(0);
    const bData = this.brownBuffer.getChannelData(0);

    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    let lastBrown = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      wData[i] = white;

      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      pData[i] = clamp((b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11, -1, 1);
      b6 = white * 0.115926;

      lastBrown = (lastBrown + 0.024 * white) / 1.024;
      bData[i] = clamp(lastBrown * 3.6, -1, 1);
    }

    // 1. Wide Alpine Valley Canyon Impulse Response (2.95s)
    const canyonIR = this.createProceduralIR(ctx, 2.95, [0.042, 0.112, 0.228, 0.37, 0.54], 0.42, 3.0, 0.24);
    // 2. Cozy Short Wooden Shelter Interior Impulse Response (0.34s)
    const shelterIR = this.createProceduralIR(ctx, 0.34, [0.009, 0.018, 0.029, 0.048], 0.32, 4.4, 0.46);
    // 3. High Frostspire Granite Ridge Echo Impulse Response (3.35s)
    const summitIR = this.createProceduralIR(ctx, 3.35, [0.088, 0.195, 0.345, 0.52], 0.36, 2.7, 0.2);

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.masterVol;

    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -14;
    this.compressor.knee.value = 14;
    this.compressor.ratio.value = 4;
    this.compressor.attack.value = 0.004;
    this.compressor.release.value = 0.18;

    this.submersionFilter = ctx.createBiquadFilter();
    this.submersionFilter.type = 'lowpass';
    this.submersionFilter.frequency.value = 19500;
    this.submersionFilter.Q.value = 0.7;

    this.submersionFilter.connect(this.masterGain);
    this.masterGain.connect(this.compressor);
    this.compressor.connect(ctx.destination);

    this.ambientGain = ctx.createGain();
    this.ambientGain.gain.value = this.ambientVol;
    this.ambientGain.connect(this.submersionFilter);

    this.musicGain = ctx.createGain();
    this.musicGain.gain.value = this.ambientVol * 0.72;
    this.musicGain.connect(this.ambientGain);

    this.sfxGain = ctx.createGain();
    this.sfxGain.gain.value = this.sfxVol;
    this.sfxGain.connect(this.submersionFilter);

    // Physiological body bus (bypasses underwater world lowpass so heartbeat & breathing stay intimate!)
    this.bodyGain = ctx.createGain();
    this.bodyGain.gain.value = this.sfxVol * 0.72;
    this.bodyGain.connect(this.masterGain);

    // 3-space Dynamic Acoustic Reverb Crossfader
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 1.0;

    this.canyonConvolver = ctx.createConvolver();
    this.canyonConvolver.buffer = canyonIR;
    this.shelterConvolver = ctx.createConvolver();
    this.shelterConvolver.buffer = shelterIR;
    this.summitConvolver = ctx.createConvolver();
    this.summitConvolver.buffer = summitIR;

    this.canyonRevGain = ctx.createGain();
    this.canyonRevGain.gain.value = 0.28;
    this.shelterRevGain = ctx.createGain();
    this.shelterRevGain.gain.value = 0.0001;
    this.summitRevGain = ctx.createGain();
    this.summitRevGain.gain.value = 0.0001;

    this.reverbSend.connect(this.canyonConvolver).connect(this.canyonRevGain).connect(this.submersionFilter);
    this.reverbSend.connect(this.shelterConvolver).connect(this.shelterRevGain).connect(this.submersionFilter);
    this.reverbSend.connect(this.summitConvolver).connect(this.summitRevGain).connect(this.submersionFilter);

    this.buildContinuousAmbientLoops();
  }

  private createProceduralIR(
    ctx: AudioContext,
    durationSec: number,
    earlyTaps: number[],
    tailAmp: number,
    decayPow: number,
    lpAlphaBase: number
  ): AudioBuffer {
    const sr = ctx.sampleRate;
    const irLen = Math.max(64, Math.floor(sr * durationSec));
    const irBuffer = ctx.createBuffer(2, irLen, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = irBuffer.getChannelData(ch);
      let lp = 0;
      for (let ti = 0; ti < earlyTaps.length; ti++) {
        const tapSec = earlyTaps[ti] * (ch === 0 ? 1.0 : 1.09);
        const idx = Math.floor(tapSec * sr);
        if (idx < irLen) {
          data[idx] += (0.28 + Math.random() * 0.14) * (Math.random() < 0.5 ? -1 : 1);
        }
      }
      for (let i = 0; i < irLen; i++) {
        const t = i / irLen;
        const decay = Math.pow(1 - t, decayPow);
        const raw = (Math.random() * 2 - 1) * decay * tailAmp;
        const alpha = lpAlphaBase * (1 - t * 0.62);
        lp = lp + alpha * (raw - lp);
        data[i] += lp;
      }
    }
    return irBuffer;
  }

  private createLoopingNoiseSource(buf: AudioBuffer, playbackRate = 1.0): AudioBufferSourceNode {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.playbackRate.value = playbackRate;
    return src;
  }

  private buildContinuousAmbientLoops(): void {
    const ctx = this.ctx!;
    const now = ctx.currentTime;

    // Shelter acoustic warmth filter (inserted on wind, canopy & creek bus)
    this.shelterWarmthFilter = ctx.createBiquadFilter();
    this.shelterWarmthFilter.type = 'lowpass';
    this.shelterWarmthFilter.frequency.value = 19500;
    this.shelterWarmthFilter.connect(this.ambientGain!);

    // Exterior wildlife acoustic occlusion filter (low-passes outside birds/crickets when inside wooden shelter!)
    this.wildlifeOcclusionFilter = ctx.createBiquadFilter();
    this.wildlifeOcclusionFilter.type = 'lowpass';
    this.wildlifeOcclusionFilter.frequency.value = 19500;
    this.wildlifeOcclusionFilter.connect(this.ambientGain!);

    // 1. Wind low alpine valley bed
    const windLowSrc = this.createLoopingNoiseSource(this.brownBuffer!, 0.9);
    this.windLowFilter = ctx.createBiquadFilter();
    this.windLowFilter.type = 'lowpass';
    this.windLowFilter.frequency.value = 240;
    this.windLowGain = ctx.createGain();
    this.windLowGain.gain.value = 0.08;
    windLowSrc.connect(this.windLowFilter).connect(this.windLowGain).connect(this.shelterWarmthFilter);
    windLowSrc.start(now);

    // 1b. High-altitude Snow Flurry Whistling Ridge Wind
    const snowSrc = this.createLoopingNoiseSource(this.pinkBuffer!, 1.18);
    this.snowWindFilter = ctx.createBiquadFilter();
    this.snowWindFilter.type = 'bandpass';
    this.snowWindFilter.frequency.value = 1650;
    this.snowWindFilter.Q.value = 3.2;
    this.snowWindGain = ctx.createGain();
    this.snowWindGain.gain.value = 0.0001;
    snowSrc.connect(this.snowWindFilter).connect(this.snowWindGain).connect(this.shelterWarmthFilter);
    snowSrc.start(now + 0.2);

    // 2. Conifer needle canopy rustle
    const canopySrc = this.createLoopingNoiseSource(this.pinkBuffer!, 1.05);
    this.canopyFilter = ctx.createBiquadFilter();
    this.canopyFilter.type = 'bandpass';
    this.canopyFilter.frequency.value = 1500;
    this.canopyFilter.Q.value = 1.1;
    this.canopyGain = ctx.createGain();
    this.canopyGain.gain.value = 0.04;
    canopySrc.connect(this.canopyFilter).connect(this.canopyGain).connect(this.shelterWarmthFilter);
    canopySrc.start(now);

    // 3. FOUR Shore-positioned HRTF Lake Wave PannerNodes around Mirrorwater Tarn's shoreline perimeter!
    const angleOffsets = [-0.54, -0.18, 0.18, 0.54];
    this.shoreWaveVoices = [];
    for (let i = 0; i < LAKE_SHORE_COUNT; i++) {
      const panner = ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = 4.2;
      panner.maxDistance = 72;
      panner.rolloffFactor = 1.22;

      const initAng = (i / LAKE_SHORE_COUNT) * Math.PI * 2;
      this.setPannerPosition(
        panner,
        LAKE_CX + Math.cos(initAng) * LAKE_RX,
        WORLD_CONFIG.LAKE_LEVEL + 0.04,
        LAKE_CZ + Math.sin(initAng) * LAKE_RZ,
        now
      );

      const waveSrc = this.createLoopingNoiseSource(this.pinkBuffer!, 0.66 + i * 0.075);
      const waveFilter = ctx.createBiquadFilter();
      waveFilter.type = 'bandpass';
      waveFilter.frequency.value = 520 + i * 115;
      waveFilter.Q.value = 0.92;
      const waveGain = ctx.createGain();
      waveGain.gain.value = 0.001;
      waveSrc.connect(waveFilter).connect(waveGain).connect(panner);

      let pebbleGain: GainNode | null = null;
      let pebbleFilter: BiquadFilterNode | null = null;
      if (i < 2) {
        // Delicate shallow pebble-lap shimmer right at the shoreline edge
        const pebbleSrc = this.createLoopingNoiseSource(this.whiteBuffer!, 0.78 + i * 0.12);
        pebbleFilter = ctx.createBiquadFilter();
        pebbleFilter.type = 'bandpass';
        pebbleFilter.frequency.value = 1650 + i * 420;
        pebbleFilter.Q.value = 2.4;
        pebbleGain = ctx.createGain();
        pebbleGain.gain.value = 0.001;
        pebbleSrc.connect(pebbleFilter).connect(pebbleGain).connect(panner);
        pebbleSrc.start(now + i * 0.31);
      }

      panner.connect(this.ambientGain!);
      waveSrc.start(now + i * 0.43);

      this.shoreWaveVoices.push({
        panner,
        waveGain,
        waveFilter,
        pebbleGain,
        pebbleFilter,
        lapPhase: i * 1.45,
        angleOffset: angleOffsets[i],
        playbackRate: 0.66 + i * 0.075,
      });
    }

    // 4. THREE Rich Stereo HRTF Mountain Creek Voices along the winding alpine creek!
    this.creekVoices = [];
    const creekOffsets = [-0.16, 0.0, 0.16];
    for (let i = 0; i < 3; i++) {
      const panner = ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = 5.2;
      panner.maxDistance = 110;
      panner.rolloffFactor = 1.05;
      const initPt = CREEK_SPLINE[i === 0 ? 2 : i === 1 ? 4 : 5];
      this.setPannerPosition(panner, initPt.x, initPt.y + 0.15, initPt.z, now);

      // Layer A: Mid-low rocky mountain brook rush
      const rushSrc = this.createLoopingNoiseSource(this.pinkBuffer!, 0.92 + i * 0.16);
      const rushFilter = ctx.createBiquadFilter();
      rushFilter.type = 'bandpass';
      rushFilter.frequency.value = 920 + i * 240;
      rushFilter.Q.value = 1.25;

      // Layer B: Bright sparkling alpine cascade & bubbling trickle
      const sparkSrc = this.createLoopingNoiseSource(this.whiteBuffer!, 0.96 + i * 0.14);
      const sparkleFilter = ctx.createBiquadFilter();
      sparkleFilter.type = 'bandpass';
      sparkleFilter.frequency.value = 2400 + i * 620;
      sparkleFilter.Q.value = 2.1;

      const gain = ctx.createGain();
      gain.gain.value = 0.001;

      rushSrc.connect(rushFilter).connect(gain);
      sparkSrc.connect(sparkleFilter).connect(gain);
      gain.connect(panner);
      panner.connect(this.shelterWarmthFilter ?? this.ambientGain!);
      rushSrc.start(now + i * 0.27);
      sparkSrc.start(now + i * 0.31);

      this.creekVoices.push({
        panner,
        gain,
        rushFilter,
        sparkleFilter,
        burblePhase: i * 2.15,
        offsetT: creekOffsets[i],
      });
    }

    // 5. Multi-layer Open-Air Rain (open hiss + distant pine-forest patter + crisp canopy droplets)
    const rainSrc = this.createLoopingNoiseSource(this.whiteBuffer!, 1.0);
    this.rainOpenFilter = ctx.createBiquadFilter();
    this.rainOpenFilter.type = 'bandpass';
    this.rainOpenFilter.frequency.value = 3400;
    this.rainOpenFilter.Q.value = 0.65;
    this.rainOpenGain = ctx.createGain();
    this.rainOpenGain.gain.value = 0.0001;
    rainSrc.connect(this.rainOpenFilter).connect(this.rainOpenGain).connect(this.ambientGain!);
    rainSrc.start(now);

    // Distant forest rain bed (warmer mid-frequency rain over pine boughs)
    const rainForestSrc = this.createLoopingNoiseSource(this.pinkBuffer!, 0.92);
    const rainForestFilter = ctx.createBiquadFilter();
    rainForestFilter.type = 'bandpass';
    rainForestFilter.frequency.value = 1350;
    rainForestFilter.Q.value = 0.75;
    this.rainForestGain = ctx.createGain();
    this.rainForestGain.gain.value = 0.0001;
    rainForestSrc.connect(rainForestFilter).connect(this.rainForestGain).connect(this.ambientGain!);
    rainForestSrc.start(now + 0.5);

    // Fine sparkling needle-drop patter layer
    const rainDropSrc = this.createLoopingNoiseSource(this.whiteBuffer!, 1.18);
    this.rainDropletFilter = ctx.createBiquadFilter();
    this.rainDropletFilter.type = 'bandpass';
    this.rainDropletFilter.frequency.value = 5600;
    this.rainDropletFilter.Q.value = 2.8;
    this.rainDropletGain = ctx.createGain();
    this.rainDropletGain.gain.value = 0.0001;
    rainDropSrc.connect(this.rainDropletFilter).connect(this.rainDropletGain).connect(this.ambientGain!);
    rainDropSrc.start(now + 1.1);

    // 6. Shelter roof rain patter acoustics (cozy muffled timber resonance)
    const roofSrc = this.createLoopingNoiseSource(this.pinkBuffer!, 0.85);
    this.rainRoofFilter = ctx.createBiquadFilter();
    this.rainRoofFilter.type = 'bandpass';
    this.rainRoofFilter.frequency.value = 580;
    this.rainRoofFilter.Q.value = 2.0;
    this.rainRoofGain = ctx.createGain();
    this.rainRoofGain.gain.value = 0.0001;
    roofSrc.connect(this.rainRoofFilter).connect(this.rainRoofGain).connect(this.ambientGain!);
    roofSrc.start(now);

    // 7. Underwater deep pressure hum
    const uwSrc = this.createLoopingNoiseSource(this.brownBuffer!, 0.55);
    const uwFilter = ctx.createBiquadFilter();
    uwFilter.type = 'lowpass';
    uwFilter.frequency.value = 190;
    this.underwaterDroneGain = ctx.createGain();
    this.underwaterDroneGain.gain.value = 0.0001;
    uwSrc.connect(uwFilter).connect(this.underwaterDroneGain).connect(this.submersionFilter!);
    uwSrc.start(now);
  }

  // ============================================================================
  // Dynamic Reverb Space, 4-Point Shore Lake & Winding Creek Spatial Positioning
  // ============================================================================

  private updateAcousticReverbSpace(
    sheltered: boolean,
    underwater: boolean,
    playerY: number,
    now: number
  ): void {
    if (!this.canyonRevGain || !this.shelterRevGain || !this.summitRevGain) return;

    if (underwater) {
      this.canyonRevGain.gain.setTargetAtTime(0.14, now, 0.2);
      this.shelterRevGain.gain.setTargetAtTime(0.0001, now, 0.2);
      this.summitRevGain.gain.setTargetAtTime(0.0001, now, 0.2);
      return;
    }

    if (sheltered) {
      // Cozy, intimate 0.34s wooden shelter reverb!
      this.canyonRevGain.gain.setTargetAtTime(0.035, now, 0.16);
      this.shelterRevGain.gain.setTargetAtTime(0.46, now, 0.16);
      this.summitRevGain.gain.setTargetAtTime(0.0001, now, 0.16);
    } else if (playerY > 22.0) {
      // Crisp high-altitude Frostspire granite cliff echo!
      const ridgeBlend = clamp((playerY - 22.0) / 9.0, 0, 1);
      this.canyonRevGain.gain.setTargetAtTime(0.16 * (1 - ridgeBlend * 0.6), now, 0.25);
      this.shelterRevGain.gain.setTargetAtTime(0.0001, now, 0.2);
      this.summitRevGain.gain.setTargetAtTime(0.22 + ridgeBlend * 0.22, now, 0.25);
    } else {
      // Wide alpine valley canyon echo!
      this.canyonRevGain.gain.setTargetAtTime(0.28, now, 0.22);
      this.shelterRevGain.gain.setTargetAtTime(0.0001, now, 0.2);
      this.summitRevGain.gain.setTargetAtTime(0.0001, now, 0.2);
    }
  }

  private updateLakeShoreWaves(
    dt: number,
    frame: AudioFrameState,
    underwater: boolean,
    sheltered: boolean,
    now: number
  ): void {
    if (this.shoreWaveVoices.length === 0) return;

    const px = frame.playerPos.x;
    const pz = frame.playerPos.z;
    const dx = px - LAKE_CX;
    const dz = pz - LAKE_CZ;
    const rNorm = Math.hypot(dx / LAKE_RX, dz / LAKE_RZ);
    const playerAngle = Math.atan2(dz / LAKE_RZ, dx / LAKE_RX);
    const lakeDist = Math.max(0, frame.lakeDistance);

    // Proximity curve tuned so standing right on shore (0..5m) sounds intimate & lapping beside your boots!
    const prox = 1 / (1 + Math.pow(lakeDist / 15.0, 1.75));
    const baseLakeVol = prox * (underwater ? 0.26 : sheltered ? 0.34 : 0.44);

    for (let i = 0; i < this.shoreWaveVoices.length; i++) {
      const v = this.shoreWaveVoices[i];
      let sx: number;
      let sz: number;

      if (rNorm >= 0.86) {
        // Player is on shore / hillside: position the 4 shore-wave HRTF sources along the nearest shoreline arc beside your feet!
        const shoreAng = playerAngle + v.angleOffset;
        sx = LAKE_CX + Math.cos(shoreAng) * LAKE_RX;
        sz = LAKE_CZ + Math.sin(shoreAng) * LAKE_RZ;
      } else {
        // Player is wading or swimming inside Mirrorwater Tarn: surround you smoothly on water surface!
        const surfAng = playerAngle + v.angleOffset * 1.65;
        const surfR = clamp(Math.max(rNorm, 0.2), 0.2, 0.84);
        sx = LAKE_CX + Math.cos(surfAng) * LAKE_RX * surfR;
        sz = LAKE_CZ + Math.sin(surfAng) * LAKE_RZ * surfR;
      }

      this.setPannerPosition(v.panner, sx, WORLD_CONFIG.LAKE_LEVEL + 0.04, sz, now);

      v.lapPhase += (0.95 + i * 0.19) * (0.8 + frame.atmosphere.windSpeed * 0.55) * dt;
      const lapWave = 0.58 + 0.42 * Math.sin(v.lapPhase + Math.sin(v.lapPhase * 0.41) * 0.7);
      // Inner shore voices (i=1,2) closest to player's feet carry slightly stronger intimate lap
      const voiceWeight = i === 1 || i === 2 ? 1.0 : 0.76;
      const targetGain = Math.max(0.0001, baseLakeVol * lapWave * voiceWeight);
      v.waveGain.gain.setTargetAtTime(targetGain, now, 0.22);
      v.waveFilter.frequency.setTargetAtTime(
        underwater ? 410 : 360 + lapWave * 860 + i * 90,
        now,
        0.2
      );

      if (v.pebbleGain && v.pebbleFilter) {
        const pebblePulse = Math.pow(Math.max(0, Math.sin(v.lapPhase * 1.18 + i)), 2.2);
        const pebbleTarget = underwater ? 0.0001 : prox * pebblePulse * (sheltered ? 0.06 : 0.14);
        v.pebbleGain.gain.setTargetAtTime(Math.max(0.0001, pebbleTarget), now, 0.16);
        v.pebbleFilter.frequency.setTargetAtTime(1450 + pebblePulse * 950, now, 0.15);
      }
    }
  }

  private sampleCreekPointByT(tRaw: number): { x: number; y: number; z: number } {
    const t = clamp(tRaw, 0, 1);
    const scaled = t * (CREEK_SPLINE.length - 1);
    const idx = Math.min(CREEK_SPLINE.length - 2, Math.floor(scaled));
    const f = scaled - idx;
    const a = CREEK_SPLINE[idx];
    const b = CREEK_SPLINE[idx + 1];
    return {
      x: a.x + (b.x - a.x) * f,
      y: a.y + (b.y - a.y) * f,
      z: a.z + (b.z - a.z) * f,
    };
  }

  private updateMountainCreekAudio(
    frame: AudioFrameState,
    underwater: boolean,
    sheltered: boolean,
    now: number
  ): void {
    if (this.creekVoices.length === 0 && !this.creekPanner) return;
    const splineInfo = this.findNearestCreekPointAndDistance(frame.playerPos);

    // Prefer exact terrain creek distance if available, OR the smaller of frame.creekDistance and true spline distance!
    // That guarantees walking alongside the MIDDLE of the mountain creek ALWAYS sounds rich & rushing even if GameEngine passed endpoint-only creekDistance!
    let effectiveDist = splineInfo.dist;
    let baseX = splineInfo.x;
    let baseY = splineInfo.y;
    let baseZ = splineInfo.z;
    let baseT = splineInfo.t;

    if (this.creekSampler) {
      const custom = this.creekSampler(frame.playerPos.x, frame.playerPos.z);
      if (custom && Number.isFinite(custom.dist)) {
        effectiveDist = Math.min(effectiveDist, Math.max(0, custom.dist));
        if (custom.dist <= splineInfo.dist) {
          baseX = custom.x;
          baseY = custom.y;
          baseZ = custom.z;
        }
      }
    } else if (this.boundTerrain) {
      const tExt = this.boundTerrain as {
        getCreekDistance?: (x: number, z: number) => number;
        getCreekPoint?: (t: number) => { x: number; y: number; z: number };
      };
      if (typeof tExt.getCreekDistance === 'function') {
        const d = tExt.getCreekDistance(frame.playerPos.x, frame.playerPos.z);
        if (Number.isFinite(d)) {
          effectiveDist = Math.min(effectiveDist, Math.max(0, d));
        }
      }
      void baseT;
    }
    if (Number.isFinite(frame.creekDistance) && frame.creekDistance >= 0) {
      effectiveDist = Math.min(effectiveDist, frame.creekDistance);
    }

    // Crisp proximity curve: full rushing brook when within 0..6m, clearly audible up to ~42m!
    const creekProx = 1 / (1 + Math.pow(effectiveDist / 13.5, 1.65));
    const rapidBoost = 1.0 + splineInfo.rapid * 0.5;
    const shelterScale = sheltered ? 0.34 : 1.0;
    const uwScale = underwater ? 0.24 : 1.0;

    if (this.creekVoices.length > 0) {
      for (let i = 0; i < this.creekVoices.length; i++) {
        const v = this.creekVoices[i];
        v.burblePhase += (2.9 + i * 0.9) * (1 + splineInfo.rapid * 0.25) * (1 / 60);
        const burble =
          0.82 +
          0.13 * Math.sin(v.burblePhase) +
          0.08 * Math.sin(v.burblePhase * 2.37 + i * 1.7);
        const vWeight = i === 1 ? 1.0 : 0.72;
        const targetGain = Math.max(
          0.0001,
          creekProx * burble * rapidBoost * vWeight * (underwater ? 0.22 : 0.46) * shelterScale * uwScale
        );
        v.gain.gain.setTargetAtTime(targetGain, now, 0.18);

        // Spread 3 stereo HRTF sources along the creek upstream/center/downstream for lush width!
        const spreadT = clamp(baseT + v.offsetT, 0.04, 0.94);
        const pt = i === 1 ? { x: baseX, y: baseY, z: baseZ } : this.sampleCreekPointByT(spreadT);
        this.setPannerPosition(v.panner, pt.x, pt.y + 0.12, pt.z, now);

        v.rushFilter.frequency.setTargetAtTime(
          820 + Math.sin(this.simTime * 2.7 + i * 1.4) * 240 + splineInfo.rapid * 480,
          now,
          0.16
        );
        v.sparkleFilter.frequency.setTargetAtTime(
          2450 + Math.cos(this.simTime * 4.1 + i * 2.0) * 620 + splineInfo.rapid * 780,
          now,
          0.16
        );
      }
    } else if (this.creekPanner && this.creekGain && this.creekFilter1 && this.creekFilter2) {
      this.setPannerPosition(this.creekPanner, baseX, baseY + 0.15, baseZ, now);
      const babble = 0.84 + 0.16 * Math.sin(this.simTime * 4.7);
      const creekTarget = creekProx * babble * rapidBoost * 0.44 * shelterScale * uwScale;
      this.creekGain.gain.setTargetAtTime(Math.max(0.0001, creekTarget), now, 0.2);
      this.creekFilter1.frequency.setTargetAtTime(1150 + Math.sin(this.simTime * 2.9) * 320 + splineInfo.rapid * 450, now, 0.18);
      this.creekFilter2.frequency.setTargetAtTime(3100 + Math.cos(this.simTime * 4.3) * 650 + splineInfo.rapid * 700, now, 0.18);
    }
  }

  private updateRainAndRoofAudio(
    dt: number,
    rain: number,
    underwater: boolean,
    sheltered: boolean,
    now: number,
    isSnowWeather = false
  ): void {
    this.lastRainIntensity = isSnowWeather ? 0 : clamp(rain, 0, 1);
    if (!this.rainOpenGain || !this.rainOpenFilter || !this.rainRoofGain || !this.rainRoofFilter) return;

    if (!isSnowWeather && rain > 0.02 && !underwater) {
      const openTarget = rain * (sheltered ? 0.12 : 0.34);
      const forestTarget = rain * (sheltered ? 0.09 : 0.2);
      const dropletPulse = 0.72 + 0.28 * Math.sin(this.simTime * 5.3);
      const dropletTarget = rain * (sheltered ? 0.08 : 0.18) * dropletPulse;
      const roofTarget = sheltered ? rain * 0.42 : 0.0001;

      this.rainOpenGain.gain.setTargetAtTime(openTarget, now, 0.24);
      this.rainOpenFilter.frequency.setTargetAtTime(
        sheltered ? 1100 : 2900 + rain * 2100,
        now,
        0.24
      );
      if (this.rainForestGain) {
        this.rainForestGain.gain.setTargetAtTime(forestTarget, now, 0.25);
      }
      if (this.rainDropletGain && this.rainDropletFilter) {
        this.rainDropletGain.gain.setTargetAtTime(dropletTarget, now, 0.15);
        this.rainDropletFilter.frequency.setTargetAtTime(4800 + Math.sin(this.simTime * 3.1) * 1100, now, 0.15);
      }
      this.rainRoofGain.gain.setTargetAtTime(roofTarget, now, 0.24);
      this.rainRoofFilter.frequency.setTargetAtTime(440 + rain * 420, now, 0.24);

      // Occasional close-up spatial rain drips from pine boughs or shelter eaves!
      this.rainDripTimer -= dt;
      if (this.rainDripTimer <= 0) {
        this.rainDripTimer = (sheltered ? 0.42 : 0.7) + Math.random() * (sheltered ? 1.05 : 1.6);
        this.playRainDrip(this.listenerPos, sheltered, rain);
      }
    } else {
      this.rainOpenGain.gain.setTargetAtTime(0.0001, now, 0.25);
      this.rainRoofGain.gain.setTargetAtTime(0.0001, now, 0.25);
      if (this.rainForestGain) this.rainForestGain.gain.setTargetAtTime(0.0001, now, 0.25);
      if (this.rainDropletGain) this.rainDropletGain.gain.setTargetAtTime(0.0001, now, 0.25);
    }
  }

  private lastRainIntensity = 0;

  private playRainDrip(center: Vec3, sheltered: boolean, rain: number): void {
    if (!this.ctx || this.activeOneShots >= 26) return;
    const now = this.ctx.currentTime;
    const pos = this.randomSurroundPos(center, sheltered ? 0.8 : 2.2, sheltered ? 2.4 : 6.5, sheltered ? 1.4 : 0.8);
    const out = this.createOneShotOutput(pos, 1.2, 12, 1.6, 0.12);
    if (!out) return;
    const f = 900 + Math.random() * 1400;
    this.oneShotTone(out, now, 0.045, f, f * 1.48, 'sine', (0.06 + rain * 0.05), 0.004);
    this.releaseOneShotWhenDone(out);
  }

  // ============================================================================
  // Listener & 3D HRTF Spatial Positioning
  // ============================================================================

  private updateListenerPose(pos: Vec3, forward: Vec3, now: number): void {
    const ctx = this.ctx!;
    const listener = ctx.listener;
    const fLen = Math.hypot(forward.x, forward.y, forward.z) || 1;
    const fx = forward.x / fLen;
    const fy = forward.y / fLen;
    const fz = forward.z / fLen;

    let ux = 0;
    let uy = 1;
    let uz = 0;
    if (Math.abs(fy) > 0.98) {
      ux = 0;
      uy = 0;
      uz = -1;
    } else {
      const dot = ux * fx + uy * fy + uz * fz;
      ux -= dot * fx;
      uy -= dot * fy;
      uz -= dot * fz;
      const uLen = Math.hypot(ux, uy, uz) || 1;
      ux /= uLen;
      uy /= uLen;
      uz /= uLen;
    }

    if (listener.positionX !== undefined && listener.forwardX !== undefined) {
      listener.positionX.setTargetAtTime(pos.x, now, 0.03);
      listener.positionY.setTargetAtTime(pos.y + 1.55, now, 0.03);
      listener.positionZ.setTargetAtTime(pos.z, now, 0.03);
      listener.forwardX.setTargetAtTime(fx, now, 0.03);
      listener.forwardY.setTargetAtTime(fy, now, 0.03);
      listener.forwardZ.setTargetAtTime(fz, now, 0.03);
      listener.upX.setTargetAtTime(ux, now, 0.03);
      listener.upY.setTargetAtTime(uy, now, 0.03);
      listener.upZ.setTargetAtTime(uz, now, 0.03);
    } else {
      listener.setPosition(pos.x, pos.y + 1.55, pos.z);
      listener.setOrientation(fx, fy, fz, ux, uy, uz);
    }
  }

  private setPannerPosition(panner: PannerNode, x: number, y: number, z: number, now: number): void {
    if (panner.positionX !== undefined) {
      panner.positionX.setTargetAtTime(x, now, 0.05);
      panner.positionY.setTargetAtTime(y, now, 0.05);
      panner.positionZ.setTargetAtTime(z, now, 0.05);
    } else {
      panner.setPosition(x, y, z);
    }
  }

  private createSpatialPanner(pos: Vec3, refDist: number, maxDist: number, rolloff: number): PannerNode {
    const ctx = this.ctx!;
    const p = ctx.createPanner();
    p.panningModel = 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = refDist;
    p.maxDistance = maxDist;
    p.rolloffFactor = rolloff;
    this.setPannerPosition(p, pos.x, pos.y, pos.z, ctx.currentTime);
    return p;
  }

  // ============================================================================
  // True 3D HRTF Spatial Campfires (+ Frostspire Summit Beacon Auto-Detect)
  // ============================================================================

  private isSummitBeaconPosition(x: number, z: number, radius = 13.5): boolean {
    return (
      Math.hypot(x - SUMMIT_BEACON_DEFAULT_POS.x, z - SUMMIT_BEACON_DEFAULT_POS.z) < radius ||
      Math.hypot(x - SUMMIT_BEACON_ALT_POS.x, z - SUMMIT_BEACON_ALT_POS.z) < radius
    );
  }

  private updateSpatialCampfires(
    dt: number,
    campfires: Array<{ x: number; y: number; z: number; lit: boolean; fuel: number }>,
    rainIntensity: number,
    underwater: boolean,
    sheltered: boolean,
    now: number
  ): void {
    // Build active fires array INCLUDING the blazing 5m Frostspire Summit Beacon whenever lit!
    // Works seamlessly whether GameEngine passes the beacon in campfires OR only calls setSummitBeaconLit(true) / playSummitBeaconChord()!
    const activeCampfires = campfires ? [...campfires] : [];
    const summitFirePresent = activeCampfires.some(
      (c) => c.lit && c.fuel > 0.05 && this.isSummitBeaconPosition(c.x, c.z, 14.0)
    );
    if (summitFirePresent && !this.summitBeaconScorePlayed) {
      this.summitBeaconFlag = true;
      this.playSummitBeaconChord();
    }

    if (this.summitBeaconFlag && !summitFirePresent) {
      // Automatically include the roaring 5m Frostspire Summit Beacon fire so standing beside it fills your ears with rich fire crackle!
      activeCampfires.push({
        x: this.summitBeaconPos.x,
        y: this.summitBeaconPos.y + 1.0,
        z: this.summitBeaconPos.z,
        lit: true,
        fuel: 1.0,
      });
    }

    const litFires = activeCampfires
      .filter((c) => c.lit && c.fuel > 0.01)
      .map((c, idx) => ({
        ...c,
        idx,
        dist: Math.hypot(c.x - this.listenerPos.x, c.y - this.listenerPos.y, c.z - this.listenerPos.z),
      }))
      .filter((c) => c.dist < 54)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, this.MAX_CAMPFIRE_VOICES);

    for (let i = this.campfireVoices.length - 1; i >= 0; i--) {
      const v = this.campfireVoices[i];
      const stillActive = litFires.some(
        (f) => Math.hypot(f.x - v.lastX, f.z - v.lastZ) < 0.6
      );
      if (!stillActive) {
        v.master.gain.setTargetAtTime(0.0001, now, 0.2);
        this.campfireVoices.splice(i, 1);
        try {
          window.setTimeout(() => {
            for (const src of v.sources) {
              try {
                src.stop();
                src.disconnect();
              } catch {
                // ignore
              }
            }
            for (const flt of v.filters) {
              try {
                flt.disconnect();
              } catch {
                // ignore
              }
            }
            v.master.disconnect();
            v.panner.disconnect();
          }, 450);
        } catch {
          // ignore
        }
      }
    }

    for (const fire of litFires) {
      let voice = this.campfireVoices.find(
        (v) => Math.hypot(v.lastX - fire.x, v.lastZ - fire.z) < 0.6
      );
      const isSummit = this.isSummitBeaconPosition(fire.x, fire.z, 13.0);
      if (!voice && this.campfireVoices.length < this.MAX_CAMPFIRE_VOICES) {
        voice = this.createCampfireVoice(fire.x, fire.y, fire.z, isSummit);
        this.campfireVoices.push(voice);
      }
      if (!voice) continue;

      const scaleBoost = isSummit ? 1.75 : 1.0;
      const effectiveFuel = isSummit ? 1.0 : fire.fuel;
      const fireVol =
        clamp(effectiveFuel * 1.15, 0.15, 1.15) *
        scaleBoost *
        (underwater ? 0.35 : sheltered && !isSummit ? 0.85 : 1.0);
      const flicker = 0.86 + 0.14 * Math.sin(this.simTime * 11.4 + fire.x);
      // Rain hitting hot firewood creates subtle sizzling steam hiss!
      const rainSizzle = clamp(rainIntensity, 0, 1) * (isSummit ? 0 : 0.12);
      voice.master.gain.setTargetAtTime(fireVol * 0.46, now, 0.15);
      voice.rumbleGain.gain.setTargetAtTime((0.26 + 0.12 * flicker) * effectiveFuel * (isSummit ? 1.65 : 1.0), now, 0.12);
      voice.hissGain.gain.setTargetAtTime((0.09 + rainSizzle) * flicker * effectiveFuel * (isSummit ? 1.35 : 1.0), now, 0.1);

      voice.crackleTimer -= dt;
      if (voice.crackleTimer <= 0) {
        const rate = (1.4 + Math.random() * 3.8) * (isSummit ? 1.85 : 1.0);
        voice.crackleTimer = (1 / rate) / Math.max(0.25, effectiveFuel);
        if (fire.dist < (isSummit ? 32 : 24)) {
          this.playFireCracklePop(voice.panner, isSummit ? 1.0 : effectiveFuel);
        }
      }
    }
  }

  private createCampfireVoice(x: number, y: number, z: number, isSummit = false): CampfireVoice {
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const panner = this.createSpatialPanner(
      { x, y: y + (isSummit ? 0.45 : 0.25), z },
      isSummit ? 4.2 : 2.2,
      isSummit ? 56 : 34,
      isSummit ? 1.05 : 1.32
    );
    const master = ctx.createGain();
    master.gain.value = 0.001;
    master.connect(panner);
    panner.connect(this.sfxGain!);
    panner.connect(this.reverbSend!);

    const sources: AudioBufferSourceNode[] = [];
    const filters: BiquadFilterNode[] = [];

    const rumbleSrc = this.createLoopingNoiseSource(this.brownBuffer!, isSummit ? 1.02 : 1.12 + Math.random() * 0.15);
    const rumbleFilter = ctx.createBiquadFilter();
    rumbleFilter.type = 'bandpass';
    rumbleFilter.frequency.value = isSummit ? 155 : 185;
    rumbleFilter.Q.value = 0.85;
    const rumbleGain = ctx.createGain();
    rumbleGain.gain.value = 0.0001;
    rumbleSrc.connect(rumbleFilter).connect(rumbleGain).connect(master);
    rumbleSrc.start(now + Math.random() * 0.4);
    sources.push(rumbleSrc);
    filters.push(rumbleFilter);

    const hissSrc = this.createLoopingNoiseSource(this.pinkBuffer!, isSummit ? 1.25 : 1.35);
    const hissFilter = ctx.createBiquadFilter();
    hissFilter.type = 'bandpass';
    hissFilter.frequency.value = isSummit ? 1950 : 2400;
    hissFilter.Q.value = 1.1;
    const hissGain = ctx.createGain();
    hissGain.gain.value = 0.0001;
    hissSrc.connect(hissFilter).connect(hissGain).connect(master);
    hissSrc.start(now + Math.random() * 0.4);
    sources.push(hissSrc);
    filters.push(hissFilter);

    return {
      key: `${Math.round(x * 2)}_${Math.round(z * 2)}`,
      panner,
      master,
      rumbleGain,
      hissGain,
      crackleTimer: 0.08 + Math.random() * 0.22,
      lastX: x,
      lastY: y,
      lastZ: z,
      sources,
      filters,
    };
  }

  private playFireCracklePop(dest: AudioNode, fuel: number): void {
    if (!this.ctx || this.activeOneShots >= 28) return;
    const now = this.ctx.currentTime;
    const isPop = Math.random() < 0.28;
    const vol = (isPop ? 0.42 : 0.22) * clamp(fuel, 0.3, 1.0);

    if (isPop) {
      const popFreq = 520 + Math.random() * 1450;
      this.oneShotTone(dest, now, 0.028 + Math.random() * 0.02, popFreq, popFreq * 0.35, 'triangle', vol);
      this.oneShotNoise(dest, now, 0.022, 'highpass', 2400 + Math.random() * 1800, 1.4, vol * 0.9, 0.002);
    } else {
      const freq = 1600 + Math.random() * 3400;
      this.oneShotNoise(dest, now, 0.018 + Math.random() * 0.028, 'bandpass', freq, 2.8, vol, 0.002);
    }
  }

  // ============================================================================
  // Wildlife Biophony (FM Birdsong, Crickets, Distant Owl) & Storm Lightning
  // ============================================================================

  private updateWildlifeAndWeatherAudio(
    dt: number,
    frame: AudioFrameState,
    underwater: boolean,
    sheltered: boolean
  ): void {
    const atmo = frame.atmosphere as AtmosphereState & {
      lightningFlash?: boolean;
      lightningDirX?: number;
      lightningDirZ?: number;
      lightningDistance?: number;
      lightningEvent?: { dirX: number; dirZ: number; distance: number; timestamp: number } | null;
    };
    const h = atmo.timeOfDay;
    const calmWeather = atmo.rainIntensity < 0.35 && atmo.weather !== 'storm' && atmo.weather !== 'snow';

    // 1. Daytime FM Birdsong (routed through wildlifeOcclusionFilter so shelter gently muffles exterior birds!)
    const isBirdHour = !atmo.isNight && h >= 5.2 && h <= 19.1 && calmWeather && !underwater;
    if (isBirdHour) {
      this.birdTimer -= dt;
      if (this.birdTimer <= 0) {
        const dawnBoost = h < 8.5 || h > 16.5 ? 0.55 : 1.0;
        this.birdTimer = (3.2 + Math.random() * 6.5) * dawnBoost;
        this.playSpatialFmBirdsong(frame.playerPos, sheltered ? 0.48 : 0.85);
      }
    } else {
      this.birdTimer = 1.8 + Math.random() * 3.0;
    }

    // 2. Night/Dusk Crickets & Alpine Katydids
    const isCricketHour = (atmo.isNight || h >= 18.8 || h < 5.6) && atmo.rainIntensity < 0.45 && atmo.weather !== 'snow' && !underwater;
    if (isCricketHour) {
      this.cricketTimer -= dt;
      if (this.cricketTimer <= 0) {
        this.cricketTimer = 1.4 + Math.random() * 2.8;
        this.playSpatialCricketChirp(frame.playerPos, sheltered ? 0.42 : 0.72);
      }
    } else {
      this.cricketTimer = 2.0;
    }

    // 3. Distant Mountain Owl
    const isOwlHour = (atmo.isNight || h >= 19.2 || h < 5.5) && atmo.rainIntensity < 0.5 && atmo.weather !== 'snow' && !underwater;
    if (isOwlHour) {
      this.owlTimer -= dt;
      if (this.owlTimer <= 0) {
        this.owlTimer = 18 + Math.random() * 24;
        this.playDistantOwl(frame.playerPos, sheltered ? 0.62 : 1.0);
      }
    }

    // 4. Synchronized Spatial Directional Delayed Thunder on Storm Lightning!
    // Responds directly to SkyWeatherSystem's visual lightning flashes (lightningEvent OR lightningFlash OR notifyLightningFlash)!
    if (!underwater) {
      // Path A: Explicit structured lightningEvent from SkyWeatherSystem (`lastLightningEvent`)
      const evt = atmo.lightningEvent;
      if (
        evt &&
        typeof evt.dirX === 'number' &&
        typeof evt.dirZ === 'number' &&
        typeof evt.timestamp === 'number' &&
        evt.timestamp !== this.lastLightningEventTimestamp
      ) {
        this.lastLightningEventTimestamp = evt.timestamp;
        this.notifyLightningFlash(evt.dirX, evt.dirZ, evt.distance || 240);
      }

      // Path B: Boolean rising-edge `lightningFlash` + dirX/dirZ/distance
      if (atmo.lightningFlash && !this.wasLightningFlashing) {
        this.wasLightningFlashing = true;
        const dx = atmo.lightningDirX ?? Math.cos(this.simTime * 1.7);
        const dz = atmo.lightningDirZ ?? Math.sin(this.simTime * 1.7);
        this.notifyLightningFlash(dx, dz, atmo.lightningDistance ?? 230);
      } else if (!atmo.lightningFlash) {
        this.wasLightningFlashing = false;
      }

      // Path C: Only fall back to random distant storm thunder if NO synced visual flash has arrived recently!
      if (atmo.weather === 'storm') {
        if (this.syncedLightningActiveTimer <= 0) {
          this.thunderTimer -= dt;
          if (this.thunderTimer <= 0) {
            this.thunderTimer = 7.5 + Math.random() * 11.5;
            const ang = Math.random() * Math.PI * 2;
            const dist = 150 + Math.random() * 320;
            const dx = Math.cos(ang);
            const dz = Math.sin(ang);
            atmo.lightningDirX = dx;
            atmo.lightningDirZ = dz;
            atmo.lightningDistance = dist;
            this.playSpatialThunder(dx, dz, dist, 0.62 + Math.random() * 0.42);
          }
        }
      } else if (atmo.weather === 'rain' && this.syncedLightningActiveTimer <= 0 && Math.random() < dt * 0.025) {
        const ang = Math.random() * Math.PI * 2;
        this.playSpatialThunder(Math.cos(ang), Math.sin(ang), 310 + Math.random() * 220, 0.4);
      }
    }
  }

  private randomSurroundPos(center: Vec3, minR: number, maxR: number, yOffset: number): Vec3 {
    const ang = Math.random() * Math.PI * 2;
    const r = minR + Math.random() * (maxR - minR);
    return {
      x: center.x + Math.cos(ang) * r,
      y: center.y + yOffset + (Math.random() - 0.3) * 6,
      z: center.z + Math.sin(ang) * r,
    };
  }

  private playSpatialFmBirdsong(center: Vec3, scale: number): void {
    if (!this.ctx || this.activeOneShots >= 24) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const pos = this.randomSurroundPos(center, 9, 26, 5.5);
    const out = this.createOneShotOutput(pos, 6, 42, 1.1, 0.42, this.wildlifeOcclusionFilter ?? this.ambientGain ?? undefined);
    if (!out) return;

    const notes = 2 + Math.floor(Math.random() * 3);
    const baseFreq = 2200 + Math.random() * 1500;
    const step = 0.14 + Math.random() * 0.08;
    const vol = 0.11 * scale;

    for (let i = 0; i < notes; i++) {
      const t0 = now + i * step;
      const dur = 0.085 + Math.random() * 0.09;
      const carrierFreq = baseFreq * (1 + (Math.random() - 0.35) * 0.28);
      const modFreq = 38 + Math.random() * 95;
      const modIndex = 180 + Math.random() * 420;

      const carrier = ctx.createOscillator();
      carrier.type = 'sine';
      carrier.frequency.setValueAtTime(carrierFreq * 0.92, t0);
      carrier.frequency.exponentialRampToValueAtTime(carrierFreq * 1.12, t0 + dur * 0.4);
      carrier.frequency.exponentialRampToValueAtTime(carrierFreq * 0.95, t0 + dur);

      const mod = ctx.createOscillator();
      mod.type = 'sine';
      mod.frequency.setValueAtTime(modFreq, t0);
      const modGain = ctx.createGain();
      modGain.gain.setValueAtTime(modIndex, t0);
      modGain.gain.exponentialRampToValueAtTime(10, t0 + dur);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(vol, t0 + 0.015);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

      mod.connect(modGain).connect(carrier.frequency);
      carrier.connect(env).connect(out.input);

      out.remaining += 1;
      this.trackOneShot(2);
      mod.start(t0);
      carrier.start(t0);
      mod.stop(t0 + dur + 0.01);
      carrier.stop(t0 + dur + 0.01);
      carrier.onended = () => {
        this.activeOneShots = Math.max(0, this.activeOneShots - 2);
        try {
          env.disconnect();
          modGain.disconnect();
        } catch {
          // ignore
        }
        this.finishOneShotVoice(out);
      };
    }
    this.releaseOneShotWhenDone(out);
  }

  private playSpatialCricketChirp(center: Vec3, scale: number): void {
    if (!this.ctx || this.activeOneShots >= 24) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const pos = this.randomSurroundPos(center, 4, 15, 0.2);
    const out = this.createOneShotOutput(pos, 3, 24, 1.4, 0.18, this.wildlifeOcclusionFilter ?? this.ambientGain ?? undefined);
    if (!out) return;

    const freq = 4250 + Math.random() * 700;
    const pulses = 3 + Math.floor(Math.random() * 3);
    const vol = 0.065 * scale;

    for (let i = 0; i < pulses; i++) {
      const t0 = now + i * 0.068;
      this.oneShotTone(out, t0, 0.036, freq, freq * 1.03, 'sine', vol, 0.008);
    }
    this.releaseOneShotWhenDone(out);
  }

  private playDistantOwl(center: Vec3, scale: number): void {
    if (!this.ctx || this.activeOneShots >= 24) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const pos = this.randomSurroundPos(center, 22, 44, 8);
    const out = this.createOneShotOutput(pos, 10, 70, 0.9, 0.72);
    if (!out) return;

    const vol = 0.22 * scale;
    const playHoot = (t0: number, dur: number, fStart: number, fEnd: number, gain: number) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(fStart, t0);
      osc.frequency.exponentialRampToValueAtTime(fEnd, t0 + dur);

      const harm = this.ctx.createOscillator();
      harm.type = 'triangle';
      harm.frequency.setValueAtTime(fStart * 2.02, t0);
      harm.frequency.exponentialRampToValueAtTime(fEnd * 2.0, t0 + dur);

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(gain, t0 + 0.06);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 620;

      osc.connect(lp);
      harm.connect(lp);
      lp.connect(env).connect(out.input);

      out.remaining += 1;
      this.trackOneShot(2);
      osc.start(t0);
      harm.start(t0);
      osc.stop(t0 + dur + 0.02);
      harm.stop(t0 + dur + 0.02);
      osc.onended = () => {
        this.activeOneShots = Math.max(0, this.activeOneShots - 2);
        try {
          env.disconnect();
          lp.disconnect();
        } catch {
          // ignore
        }
        this.finishOneShotVoice(out);
      };
    };

    playHoot(now, 0.34, 385, 330, vol);
    playHoot(now + 0.56, 0.16, 370, 348, vol * 0.85);
    playHoot(now + 0.78, 0.44, 355, 292, vol * 1.0);
    this.releaseOneShotWhenDone(out);
  }

  // ============================================================================
  // Physiological Body Audio (Heartbeat, Heavy Breathing, Cold Shivering)
  // ============================================================================

  private updateBodyAudio(dt: number, frame: AudioFrameState, underwater: boolean): void {
    const now = this.ctx!.currentTime;
    const warmth = frame.warmth;
    const stamina = frame.stamina;
    const health = frame.health;

    const stress = clamp(
      (health < 45 ? (45 - health) / 45 : 0) +
        (warmth < 28 ? (28 - warmth) / 32 : 0) +
        (stamina < 16 ? (16 - stamina) / 16 : 0) +
        (underwater ? 0.85 : 0),
      0,
      1.4
    );
    if (stress > 0.16) {
      const bpm = 66 + stress * 78;
      this.heartbeatTimer -= dt;
      if (this.heartbeatTimer <= 0) {
        this.heartbeatTimer = 60 / bpm;
        const vol = clamp(0.18 + stress * 0.42, 0.12, 0.72);
        this.playHeartbeat(now, vol);
      }
    } else {
      this.heartbeatTimer = 0.25;
    }

    const exertion = frame.isSprinting
      ? 1.0
      : stamina < 45
        ? clamp((45 - stamina) / 45, 0, 1)
        : frame.isMoving
          ? 0.25
          : 0.05;
    const breathCadence = underwater ? 0.45 : 0.24 + exertion * 0.72;
    this.breathPhase += dt * (1.0 + exertion * 1.85 + (underwater ? 0.7 : 0));
    this.breathTimer -= dt;

    if (this.breathTimer <= 0 && (exertion > 0.18 || underwater)) {
      this.breathTimer = 1 / breathCadence;
      this.playBreathCycle(now, underwater, clamp(exertion, 0.1, 1.0));
    }

    if (warmth < 28 && !underwater) {
      const cold = clamp((28 - warmth) / 28, 0, 1);
      this.shiverTimer -= dt;
      if (this.shiverTimer <= 0) {
        this.shiverTimer = 0.45 + Math.random() * 0.55;
        this.playColdShiver(now, cold);
      }
    } else {
      this.shiverTimer = 0.3;
    }
  }

  private playHeartbeat(now: number, vol: number): void {
    if (!this.bodyGain || this.activeOneShots >= 28) return;
    this.oneShotTone(this.bodyGain, now, 0.11, 62, 40, 'sine', vol);
    this.oneShotTone(this.bodyGain, now + 0.16, 0.13, 76, 48, 'sine', vol * 0.72);
    this.oneShotNoise(this.bodyGain, now, 0.05, 'lowpass', 140, 1.0, vol * 0.35, 0.008);
  }

  private playBreathCycle(now: number, underwater: boolean, exertion: number): void {
    if (!this.bodyGain || this.activeOneShots >= 28) return;
    if (underwater) {
      this.oneShotNoiseSweep(this.bodyGain, now, 0.42, 380, 240, 620, 2.2, 0.22, 'brown');
      this.oneShotTone(this.bodyGain, now + 0.08, 0.14, 140, 220, 'sine', 0.09);
    } else {
      const dur = 0.42 - exertion * 0.12;
      const vol = 0.12 + exertion * 0.24;
      this.oneShotNoiseSweep(
        this.bodyGain,
        now,
        dur,
        820 + exertion * 300,
        1250,
        740,
        1.9,
        vol * 0.75,
        'pink'
      );
      this.oneShotNoiseSweep(
        this.bodyGain,
        now + dur + 0.06,
        dur * 1.1,
        980,
        620,
        420,
        1.6,
        vol * 0.95,
        'pink'
      );
    }
  }

  private playColdShiver(now: number, coldFactor: number): void {
    if (!this.bodyGain || this.activeOneShots >= 28) return;
    const pulses = 4 + Math.floor(Math.random() * 4);
    const vol = 0.09 * coldFactor;
    for (let i = 0; i < pulses; i++) {
      const t0 = now + i * (0.11 + Math.random() * 0.02);
      this.oneShotNoise(this.bodyGain, t0, 0.045, 'bandpass', 1900 + Math.random() * 900, 2.2, vol, 0.01);
    }
  }

  private playUnderwaterBubble(): void {
    if (!this.ctx || !this.ambientGain || this.activeOneShots >= 24) return;
    const now = this.ctx.currentTime;
    const f = 320 + Math.random() * 580;
    this.oneShotTone(this.ambientGain, now, 0.09, f, f * 1.65, 'sine', 0.09, 0.015);
  }

  // ============================================================================
  // AAA Adaptive Breathing Alpine Wilderness Score
  // (Warm Plucked Acoustic Guitar/Harp Harmonics + Soft Airy Alpine Pad Swells)
  // ============================================================================

  private updateAdaptiveAlpineScore(dt: number, frame: AudioFrameState, underwater: boolean): void {
    if (!this.ctx || !this.musicGain) return;
    const atmo = frame.atmosphere;
    const h = atmo.timeOfDay;

    // Don't play ambient score while submerged underwater
    if (underwater) return;

    // Check nearest lit campfire distance (for warm night campfire glow score!)
    let nearestLitFireDist = 999;
    for (const f of frame.campfires) {
      if (!f.lit || f.fuel <= 0.05) continue;
      const d = Math.hypot(f.x - frame.playerPos.x, f.y - frame.playerPos.y, f.z - frame.playerPos.z);
      if (d < nearestLitFireDist) nearestLitFireDist = d;
    }

    // 1. DAWN SUNRISE ORGANIC ENTRANCE (05:25..07:50, clear or misty)
    const isDawnSunrise = !atmo.isNight && h >= 5.35 && h <= 7.85 && atmo.rainIntensity < 0.45;
    if (isDawnSunrise) {
      if (!this.dawnSessionPlayed) {
        this.dawnSessionPlayed = true;
        this.playAlpinePadChord(
          this.musicGain,
          CHORD_DAWN,
          this.ctx.currentTime + 0.2,
          2.4,
          5.2,
          5.0,
          0.14
        );
      }
      this.scoreNoteTimer -= dt;
      if (this.scoreNoteTimer <= 0) {
        this.scoreNoteTimer = 4.4 + Math.random() * 4.2;
        this.playDawnHarpPhrase();
      }
    } else if (h > 9.0 || h < 4.5) {
      this.dawnSessionPlayed = false;
    }

    // 2. WARM NIGHT CAMPFIRE GLOW (Dusk / Starry Night near a lit campfire < 9.5m!)
    const isWarmNightFire =
      (atmo.isNight || h >= 18.4 || h < 5.2) && nearestLitFireDist < 9.5 && atmo.rainIntensity < 0.85;
    if (isWarmNightFire) {
      if (!this.wasNightCampfire) {
        this.wasNightCampfire = true;
        // Gentle warm pad bloom as you settle beside the glowing hearth
        const chord = atmo.isNight ? CHORD_CAMPFIRE_NIGHT : CHORD_CAMPFIRE;
        this.playAlpinePadChord(this.musicGain, chord, this.ctx.currentTime + 0.25, 2.2, 6.0, 5.0, 0.13);
        this.scoreNoteTimer = 1.6;
      }
      this.scoreNoteTimer -= dt;
      if (this.scoreNoteTimer <= 0) {
        this.scoreNoteTimer = 3.6 + Math.random() * 4.4;
        this.playCampfireGuitarPhrase(atmo.isNight);
      }
    } else {
      this.wasNightCampfire = false;
    }

    // 3. GOLDEN HOUR / SERENE CLEAR ALPINE VALLEY (sparse, unhurried breathing notes)
    const isGoldenValley = !atmo.isNight && h >= 15.8 && h <= 18.5 && atmo.rainIntensity < 0.25 && !isWarmNightFire;
    if (isGoldenValley) {
      this.scoreNoteTimer -= dt;
      if (this.scoreNoteTimer <= 0) {
        this.scoreNoteTimer = 9.5 + Math.random() * 8.0;
        const idx = 3 + Math.floor(Math.random() * 6);
        const freq = SCALE_D_MAJ[Math.min(SCALE_D_MAJ.length - 1, idx)];
        this.playPluckedAlpineNote(this.musicGain, freq, this.ctx.currentTime + 0.05, 3.2, 0.095, 0.55);
      }
    }

    // 4. FROSTSPIRE SUMMIT BEACON SUBTLE MAJESTIC AURA
    if (this.summitBeaconFlag) {
      this.summitBeaconAuraTimer -= dt;
      if (this.summitBeaconAuraTimer <= 0) {
        this.summitBeaconAuraTimer = 11.0 + Math.random() * 6.0;
        const summitDist = Math.hypot(
          frame.playerPos.x - this.summitBeaconPos.x,
          frame.playerPos.z - this.summitBeaconPos.z
        );
        if (summitDist < 48) {
          const fade = clamp(1 - summitDist / 50, 0.25, 1.0);
          this.playAlpinePadChord(this.musicGain, CHORD_SUMMIT_DMAJ9.slice(2), this.ctx.currentTime + 0.1, 2.2, 4.5, 4.5, 0.11 * fade);
          this.playPluckedAlpineNote(this.musicGain, 587.33, this.ctx.currentTime + 0.6, 3.8, 0.1 * fade, 0.9);
        }
      }
    }
  }

  private playDawnHarpPhrase(): void {
    if (!this.ctx || !this.musicGain) return;
    const now = this.ctx.currentTime + 0.05;
    // Gentle unhurried rising alpine sunrise notes (D4, E4, F#4, A4, D5)
    const pool = [293.66, 329.63, 369.99, 440.0, 587.33];
    const base = Math.floor(Math.random() * 3);
    const n1 = pool[base];
    const n2 = pool[Math.min(pool.length - 1, base + 1 + Math.floor(Math.random() * 2))];
    this.playPluckedAlpineNote(this.musicGain, n1, now, 3.1, 0.11, 0.72);
    this.playPluckedAlpineNote(this.musicGain, n2, now + 0.55 + Math.random() * 0.35, 3.4, 0.095, 0.78);
  }

  private playCampfireGuitarPhrase(isNight: boolean): void {
    if (!this.ctx || !this.musicGain) return;
    const now = this.ctx.currentTime + 0.05;
    if (isNight) {
      // Tender starry-night acoustic fingerpicking in Bm7 / Dadd9
      const nightNotes = [146.83, 220.0, 293.66, 329.63, 440.0];
      const i = Math.floor(Math.random() * nightNotes.length);
      this.playPluckedAlpineNote(this.musicGain, nightNotes[i], now, 3.4, 0.12, 0.48);
      this.playPluckedAlpineNote(
        this.musicGain,
        nightNotes[(i + 2) % nightNotes.length],
        now + 0.68 + Math.random() * 0.45,
        3.2,
        0.095,
        0.56
      );
    } else {
      // Warm hearth Dmaj9 acoustic plucked harmonic pair
      const warmNotes = [220.0, 293.66, 369.99, 440.0, 587.33];
      const i = Math.floor(Math.random() * warmNotes.length);
      this.playPluckedAlpineNote(this.musicGain, warmNotes[i], now, 3.2, 0.125, 0.64);
      this.playPluckedAlpineNote(
        this.musicGain,
        warmNotes[(i + 1) % warmNotes.length],
        now + 0.46 + Math.random() * 0.38,
        3.0,
        0.1,
        0.7
      );
    }
  }

  /**
   * Warm, organic plucked acoustic guitar / alpine harp harmonic synthesizer
   * (fundamental + decaying warm overtones + subtle wooden fingertip pluck transient).
   */
  private playPluckedAlpineNote(
    dest: AudioNode | OneShotOutput,
    freq: number,
    t0: number,
    dur: number,
    vol: number,
    brightness: number
  ): void {
    if (!this.ctx || this.ctx.state === 'closed' || this.activeOneShots >= 28) return;
    const ctx = this.ctx;
    const target = this.resolveDest(dest);
    const safeDur = Math.max(0.6, dur);
    const safeVol = Math.max(0.01, vol);

    // Warm resonant body lowpass
    const bodyLp = ctx.createBiquadFilter();
    bodyLp.type = 'lowpass';
    bodyLp.frequency.setValueAtTime(clamp(freq * (2.6 + brightness * 4.2), 900, 6200), t0);
    bodyLp.frequency.exponentialRampToValueAtTime(Math.max(420, freq * 1.4), t0 + safeDur * 0.75);
    bodyLp.Q.value = 0.7;

    const noteOut = ctx.createGain();
    noteOut.gain.value = 1.0;
    noteOut.connect(bodyLp);
    bodyLp.connect(target);

    // 1. Warm fundamental plucked string
    const osc1 = ctx.createOscillator();
    osc1.type = 'triangle';
    osc1.frequency.setValueAtTime(freq * 1.002, t0);
    osc1.frequency.exponentialRampToValueAtTime(freq, t0 + 0.08);

    const env1 = ctx.createGain();
    env1.gain.setValueAtTime(0.0001, t0);
    env1.gain.linearRampToValueAtTime(safeVol, t0 + 0.012);
    env1.gain.exponentialRampToValueAtTime(0.0001, t0 + safeDur);

    osc1.connect(env1).connect(noteOut);

    // 2. Warm 2nd harmonic (subtle natural string shimmer)
    const osc2 = ctx.createOscillator();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(freq * 2.001, t0);
    const env2 = ctx.createGain();
    env2.gain.setValueAtTime(0.0001, t0);
    env2.gain.linearRampToValueAtTime(safeVol * (0.28 + brightness * 0.22), t0 + 0.008);
    env2.gain.exponentialRampToValueAtTime(0.0001, t0 + safeDur * 0.52);
    osc2.connect(env2).connect(noteOut);

    // 3. Delicate 3rd harmonic overtone
    const osc3 = ctx.createOscillator();
    osc3.type = 'sine';
    osc3.frequency.setValueAtTime(freq * 3.003, t0);
    const env3 = ctx.createGain();
    env3.gain.setValueAtTime(0.0001, t0);
    env3.gain.linearRampToValueAtTime(safeVol * 0.14 * brightness, t0 + 0.006);
    env3.gain.exponentialRampToValueAtTime(0.0001, t0 + safeDur * 0.28);
    osc3.connect(env3).connect(noteOut);

    // Subtle warm wooden fingertip pluck transient
    this.oneShotNoise(noteOut, t0, 0.022, 'bandpass', 1400 + freq * 1.1, 1.8, safeVol * 0.26, 0.002, 'pink');

    if ('input' in dest) dest.remaining += 1;
    this.trackOneShot(3);
    osc1.start(t0);
    osc2.start(t0);
    osc3.start(t0);
    osc1.stop(t0 + safeDur + 0.02);
    osc2.stop(t0 + safeDur * 0.55);
    osc3.stop(t0 + safeDur * 0.32);

    osc1.onended = () => {
      this.activeOneShots = Math.max(0, this.activeOneShots - 3);
      try {
        osc1.disconnect();
        osc2.disconnect();
        osc3.disconnect();
        env1.disconnect();
        env2.disconnect();
        env3.disconnect();
        bodyLp.disconnect();
        noteOut.disconnect();
      } catch {
        // ignore
      }
      if ('input' in dest) {
        this.finishOneShotVoice(dest);
      }
    };
  }

  /**
   * Airy, breathing alpine pad swell (dual subtly detuned warm oscillators through breathing lowpass).
   */
  private playAlpinePadChord(
    dest: AudioNode | OneShotOutput,
    freqs: number[],
    t0: number,
    attack: number,
    hold: number,
    release: number,
    vol: number
  ): void {
    if (!this.ctx || this.ctx.state === 'closed' || this.activeOneShots >= 24) return;
    const ctx = this.ctx;
    const target = this.resolveDest(dest);
    const totalDur = attack + hold + release;
    const voiceVol = vol / Math.sqrt(Math.max(1, freqs.length));

    const padFilter = ctx.createBiquadFilter();
    padFilter.type = 'lowpass';
    padFilter.frequency.setValueAtTime(520, t0);
    padFilter.frequency.linearRampToValueAtTime(1280, t0 + attack * 1.15);
    padFilter.frequency.linearRampToValueAtTime(640, t0 + totalDur);
    padFilter.Q.value = 0.65;

    const padEnv = ctx.createGain();
    padEnv.gain.setValueAtTime(0.0001, t0);
    padEnv.gain.linearRampToValueAtTime(vol, t0 + attack);
    padEnv.gain.setValueAtTime(vol * 0.92, t0 + attack + hold);
    padEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + totalDur);

    // Gentle breathing LFO amplitude modulation
    const breathLfo = ctx.createOscillator();
    breathLfo.type = 'sine';
    breathLfo.frequency.setValueAtTime(0.22, t0);
    const lfoGain = ctx.createGain();
    lfoGain.gain.setValueAtTime(vol * 0.14, t0);
    breathLfo.connect(lfoGain).connect(padEnv.gain);
    breathLfo.start(t0);
    breathLfo.stop(t0 + totalDur + 0.05);

    padFilter.connect(padEnv).connect(target);

    const oscs: OscillatorNode[] = [];
    for (let i = 0; i < freqs.length; i++) {
      const f = freqs[i];
      // Subtle detuned warm pair per chord tone
      const oA = ctx.createOscillator();
      oA.type = 'triangle';
      oA.frequency.setValueAtTime(f * 0.9985, t0);
      const gA = ctx.createGain();
      gA.gain.value = voiceVol * 0.68;
      oA.connect(gA).connect(padFilter);

      const oB = ctx.createOscillator();
      oB.type = 'sine';
      oB.frequency.setValueAtTime(f * 1.0018, t0);
      const gB = ctx.createGain();
      gB.gain.value = voiceVol * 0.58;
      oB.connect(gB).connect(padFilter);

      oscs.push(oA, oB);
      this.trackOneShot(2);
      oA.start(t0);
      oB.start(t0);
      oA.stop(t0 + totalDur + 0.05);
      oB.stop(t0 + totalDur + 0.05);
    }

    if (oscs.length > 0) {
      if ('input' in dest) dest.remaining += 1;
      let finished = 0;
      const totalOscs = oscs.length;
      const cleanupOne = () => {
        finished += 1;
        if (finished === totalOscs) {
          try {
            breathLfo.disconnect();
            lfoGain.disconnect();
            padFilter.disconnect();
            padEnv.disconnect();
          } catch {
            // ignore
          }
          if ('input' in dest) {
            this.finishOneShotVoice(dest);
          }
        }
      };
      for (const o of oscs) {
        o.onended = () => {
          this.activeOneShots = Math.max(0, this.activeOneShots - 1);
          try {
            o.disconnect();
          } catch {
            // ignore
          }
          cleanupOne();
        };
      }
    }
  }

  /**
   * Deep resonant cast-bronze alpine bell synthesizer with authentic inharmonic partials
   * (hum 0.5x, prime 1.0x, tierce 2.756x, quint 4.07x, nominal 5.404x) — for the 12s Summit Beacon Symphony & discovery chimes!
   */
  private playBronzeAlpineBell(
    dest: AudioNode | OneShotOutput,
    freq: number,
    t0: number,
    dur: number,
    vol: number
  ): void {
    if (!this.ctx || this.ctx.state === 'closed') return;
    const ctx = this.ctx;
    const target = this.resolveDest(dest);
    const safeDur = Math.max(0.8, dur);
    const safeVol = Math.max(0.01, vol);

    const partials: Array<{ ratio: number; amp: number; decayScale: number; type: OscillatorType }> = [
      { ratio: 0.5, amp: 0.34, decayScale: 1.0, type: 'sine' },
      { ratio: 1.0, amp: 0.56, decayScale: 0.92, type: 'triangle' },
      { ratio: 2.0, amp: 0.28, decayScale: 0.72, type: 'sine' },
      { ratio: 2.756, amp: 0.19, decayScale: 0.48, type: 'sine' }, // Classic bronze bell minor-third tierce
      { ratio: 4.07, amp: 0.11, decayScale: 0.32, type: 'sine' }, // Resonant bell quint
      { ratio: 5.404, amp: 0.06, decayScale: 0.2, type: 'sine' }, // Bell shimmer nominal
    ];

    const bellMaster = ctx.createGain();
    bellMaster.gain.value = 1.0;
    const bellLp = ctx.createBiquadFilter();
    bellLp.type = 'lowpass';
    bellLp.frequency.setValueAtTime(clamp(freq * 8.5, 1200, 6800), t0);
    bellLp.frequency.exponentialRampToValueAtTime(Math.max(360, freq * 1.8), t0 + safeDur * 0.85);
    bellLp.Q.value = 0.55;
    bellMaster.connect(bellLp).connect(target);

    if ('input' in dest) dest.remaining += 1;
    let remainingPartials = partials.length;

    for (const p of partials) {
      const pFreq = freq * p.ratio;
      if (pFreq > 14000) {
        remainingPartials -= 1;
        continue;
      }
      const pDur = Math.max(0.25, safeDur * p.decayScale);
      const osc = ctx.createOscillator();
      osc.type = p.type;
      osc.frequency.setValueAtTime(pFreq * 1.003, t0);
      osc.frequency.exponentialRampToValueAtTime(pFreq, t0 + 0.06);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(safeVol * p.amp, t0 + 0.014);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + pDur);

      osc.connect(env).connect(bellMaster);
      this.trackOneShot(1);
      osc.start(t0);
      osc.stop(t0 + pDur + 0.02);
      osc.onended = () => {
        this.activeOneShots = Math.max(0, this.activeOneShots - 1);
        try {
          osc.disconnect();
          env.disconnect();
        } catch {
          // ignore
        }
        remainingPartials -= 1;
        if (remainingPartials <= 0) {
          try {
            bellMaster.disconnect();
            bellLp.disconnect();
          } catch {
            // ignore
          }
          if ('input' in dest) this.finishOneShotVoice(dest);
        }
      };
    }
    if (remainingPartials <= 0) {
      if ('input' in dest) this.finishOneShotVoice(dest);
    }
  }

  /**
   * Soaring warm alpine brass / French horn swell with resonant horn-bell filter sweep!
   */
  private playAlpineBrassSwell(
    dest: AudioNode | OneShotOutput,
    freqs: number[],
    t0: number,
    attack: number,
    hold: number,
    release: number,
    vol: number
  ): void {
    if (!this.ctx || this.ctx.state === 'closed') return;
    const ctx = this.ctx;
    const target = this.resolveDest(dest);
    const totalDur = attack + hold + release;
    const voiceVol = vol / Math.sqrt(Math.max(1, freqs.length));

    // French horn formant-like sweeping lowpass + warm peak
    const hornFilter = ctx.createBiquadFilter();
    hornFilter.type = 'lowpass';
    hornFilter.frequency.setValueAtTime(190, t0);
    hornFilter.frequency.exponentialRampToValueAtTime(1480, t0 + attack * 1.1);
    hornFilter.frequency.exponentialRampToValueAtTime(320, t0 + totalDur);
    hornFilter.Q.value = 1.35;

    const hornEnv = ctx.createGain();
    hornEnv.gain.setValueAtTime(0.0001, t0);
    hornEnv.gain.linearRampToValueAtTime(vol, t0 + attack);
    hornEnv.gain.setValueAtTime(vol * 0.9, t0 + attack + hold);
    hornEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + totalDur);

    hornFilter.connect(hornEnv).connect(target);

    const oscs: OscillatorNode[] = [];
    for (let i = 0; i < freqs.length; i++) {
      const f = freqs[i];
      const oSaw = ctx.createOscillator();
      oSaw.type = 'sawtooth';
      oSaw.frequency.setValueAtTime(f * 0.998, t0);
      const gSaw = ctx.createGain();
      gSaw.gain.value = voiceVol * 0.34;
      oSaw.connect(gSaw).connect(hornFilter);

      const oTri = ctx.createOscillator();
      oTri.type = 'triangle';
      oTri.frequency.setValueAtTime(f * 1.002, t0);
      const gTri = ctx.createGain();
      gTri.gain.value = voiceVol * 0.72;
      oTri.connect(gTri).connect(hornFilter);

      oscs.push(oSaw, oTri);
      this.trackOneShot(2);
      oSaw.start(t0);
      oTri.start(t0);
      oSaw.stop(t0 + totalDur + 0.04);
      oTri.stop(t0 + totalDur + 0.04);
    }

    if (oscs.length > 0) {
      if ('input' in dest) dest.remaining += 1;
      let done = 0;
      for (const o of oscs) {
        o.onended = () => {
          this.activeOneShots = Math.max(0, this.activeOneShots - 1);
          try {
            o.disconnect();
          } catch {
            // ignore
          }
          done += 1;
          if (done === oscs.length) {
            try {
              hornFilter.disconnect();
              hornEnv.disconnect();
            } catch {
              // ignore
            }
            if ('input' in dest) this.finishOneShotVoice(dest);
          }
        };
      }
    }
  }

  // ============================================================================
  // All 24 ActionSoundId Procedural Effects (Rich Layered Foley, Leak-Free!)
  // ============================================================================

  private triggerActionSynth(
    id: ActionSoundId,
    pos: Vec3 | undefined,
    panPos: Vec3 | undefined,
    volume: number
  ): void {
    if (this.activeOneShots >= 28) return;
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const spatial = pos ?? panPos;
    const reverbAmt =
      id === 'discovery' || id === 'tree_fall' || id === 'fire_ignite' || id === 'bird_startle'
        ? 0.46
        : id === 'ui_click' || id === 'ui_open' || id === 'ui_close'
          ? 0.05
          : 0.16;
    const out = this.createOneShotOutput(spatial, 2.5, 44, 1.1, reverbAmt);
    if (!out) return;

    switch (id) {
      case 'chop_wood': {
        // Solid flint-bite into live alpine pine trunk + fibrous wood crack
        this.oneShotTone(out, now, 0.12, 132, 48, 'triangle', 0.68 * volume);
        this.oneShotNoise(out, now, 0.07, 'bandpass', 1680, 1.8, 0.62 * volume, 0.003);
        this.oneShotNoise(out, now + 0.022, 0.045, 'highpass', 3300, 1.4, 0.38 * volume, 0.003);
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'tree_fall': {
        // Progressive timber groan & splintering -> canopy whoosh -> earth-shaking slam!
        this.oneShotTone(out, now, 0.95, 146, 58, 'sawtooth', 0.22 * volume, 0.04);
        this.oneShotTone(out, now + 0.28, 0.85, 122, 50, 'sawtooth', 0.24 * volume, 0.04);
        this.oneShotNoiseSweep(out, now + 0.1, 1.35, 420, 1180, 460, 1.1, 0.42 * volume, 'pink');
        const crashT = now + 1.25;
        this.oneShotTone(out, crashT, 0.52, 78, 26, 'sine', 0.88 * volume);
        this.oneShotNoise(out, crashT, 0.58, 'lowpass', 940, 0.7, 0.78 * volume, 0.01, 'brown');
        this.oneShotNoise(out, crashT + 0.04, 0.75, 'bandpass', 1850, 0.85, 0.56 * volume, 0.02, 'pink');
        for (let k = 0; k < 5; k++) {
          this.oneShotNoise(out, crashT + 0.08 + k * 0.11, 0.055, 'bandpass', 1600 + k * 440, 2.1, 0.46 * volume, 0.004);
        }
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'wood_snap': {
        this.oneShotNoise(out, now, 0.048, 'bandpass', 1850, 2.2, 0.65 * volume, 0.002);
        this.oneShotTone(out, now, 0.07, 340, 130, 'triangle', 0.55 * volume);
        this.oneShotNoise(out, now + 0.055, 0.03, 'highpass', 2800, 1.5, 0.35 * volume, 0.003);
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'stone_pickup': {
        this.oneShotTone(out, now, 0.09, 1680, 1240, 'triangle', 0.44 * volume);
        this.oneShotTone(out, now + 0.035, 0.11, 2420, 1890, 'sine', 0.34 * volume);
        this.oneShotNoise(out, now, 0.05, 'bandpass', 3100, 2.5, 0.32 * volume, 0.002);
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'forage': {
        this.oneShotNoiseSweep(out, now, 0.16, 1100, 2400, 1700, 1.4, 0.38 * volume, 'pink');
        this.oneShotTone(out, now + 0.05, 0.06, 620, 940, 'sine', 0.26 * volume);
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'drink': {
        const gulpTimes = [0, 0.14, 0.29];
        gulpTimes.forEach((gt, idx) => {
          const f = 260 + idx * 65;
          this.oneShotTone(out, now + gt, 0.095, f, f * 1.55, 'sine', 0.52 * volume);
          this.oneShotNoise(out, now + gt + 0.02, 0.06, 'bandpass', 780 + idx * 180, 3.2, 0.26 * volume, 0.01);
        });
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'eat': {
        for (let k = 0; k < 3; k++) {
          this.oneShotNoise(out, now + k * 0.075, 0.055, 'bandpass', 1300 + k * 450, 2.1, 0.45 * volume, 0.004);
        }
        this.oneShotTone(out, now, 0.09, 165, 95, 'triangle', 0.36 * volume);
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'bow_draw': {
        this.oneShotTone(out, now, 0.28, 175, 315, 'triangle', 0.34 * volume);
        this.oneShotNoiseSweep(out, now, 0.25, 950, 1750, 1400, 3.2, 0.22 * volume, 'pink');
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'bow_shoot': {
        this.oneShotTone(out, now, 0.18, 245, 82, 'triangle', 0.65 * volume);
        this.oneShotTone(out, now, 0.11, 490, 175, 'sine', 0.35 * volume);
        this.oneShotNoiseSweep(out, now + 0.01, 0.22, 2400, 1350, 520, 2.4, 0.48 * volume);
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'arrow_hit': {
        // Guard against duplicate arrow-hit sound within 35ms
        const perfNow = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (perfNow - this.lastArrowHitPerfMs < 35) {
          out.remaining -= 1;
          this.finishOneShotVoice(out);
          break;
        }
        this.lastArrowHitPerfMs = perfNow;
        this.lastArrowHitKind = 'wood';
        // Rich wood/flesh arrow strike (also available directly via playArrowHit)
        this.oneShotTone(out, now, 0.095, 225, 76, 'triangle', 0.7 * volume);
        this.oneShotNoise(out, now, 0.055, 'bandpass', 2350, 2.1, 0.56 * volume, 0.003);
        this.oneShotTone(out, now + 0.03, 0.16, 740, 660, 'sine', 0.24 * volume);
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'flint_strike': {
        this.oneShotNoise(out, now, 0.055, 'bandpass', 5600, 3.0, 0.65 * volume, 0.002);
        this.oneShotTone(out, now, 0.04, 3400, 2200, 'triangle', 0.32 * volume);
        this.oneShotNoise(out, now + 0.11, 0.06, 'bandpass', 6400, 3.4, 0.72 * volume, 0.002);
        this.oneShotTone(out, now + 0.11, 0.05, 4100, 2500, 'triangle', 0.35 * volume);
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'fire_ignite': {
        this.oneShotNoise(out, now, 0.04, 'bandpass', 4800, 2.5, 0.45 * volume, 0.002);
        this.oneShotNoiseSweep(out, now + 0.08, 0.65, 180, 860, 320, 1.1, 0.72 * volume, 'pink');
        this.oneShotTone(out, now + 0.1, 0.45, 110, 165, 'sine', 0.35 * volume);
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'fire_stoke': {
        this.oneShotTone(out, now, 0.08, 150, 88, 'triangle', 0.42 * volume);
        this.oneShotNoiseSweep(out, now + 0.04, 0.45, 260, 980, 380, 1.2, 0.62 * volume, 'pink');
        this.oneShotNoise(out, now + 0.14, 0.03, 'highpass', 3200, 2.0, 0.45 * volume, 0.002);
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'craft': {
        this.oneShotTone(out, now, 0.08, 280, 195, 'triangle', 0.42 * volume);
        this.oneShotNoise(out, now + 0.05, 0.06, 'bandpass', 1400, 2.2, 0.32 * volume, 0.005);
        this.oneShotTone(out, now + 0.12, 0.16, 440, 440, 'sine', 0.28 * volume);
        this.oneShotTone(out, now + 0.12, 0.22, 587.3, 587.3, 'sine', 0.22 * volume);
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'build_place': {
        this.oneShotTone(out, now, 0.18, 115, 54, 'sine', 0.72 * volume);
        this.oneShotNoise(out, now, 0.15, 'bandpass', 820, 1.1, 0.55 * volume, 0.01);
        this.oneShotTone(out, now + 0.1, 0.14, 260, 180, 'triangle', 0.35 * volume);
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'splash': {
        this.oneShotNoiseSweep(out, now, 0.55, 420, 1950, 460, 0.9, 0.78 * volume);
        this.oneShotTone(out, now + 0.05, 0.16, 320, 680, 'sine', 0.35 * volume);
        this.oneShotTone(out, now + 0.14, 0.12, 540, 920, 'sine', 0.25 * volume);
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'jump_land': {
        this.oneShotTone(out, now, 0.11, 102, 48, 'sine', 0.64 * volume);
        this.oneShotNoise(out, now, 0.1, 'bandpass', 960, 1.2, 0.45 * volume, 0.008);
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'hurt': {
        // Visceral cliff fall / blunt trauma impact: deep dull thud + grit scuff + sharp breath exhale!
        this.oneShotTone(out, now, 0.24, 118, 32, 'sine', 0.92 * volume);
        this.oneShotTone(out, now + 0.015, 0.16, 240, 62, 'triangle', 0.62 * volume);
        this.oneShotNoise(out, now, 0.11, 'lowpass', 780, 1.0, 0.65 * volume, 0.004, 'brown');
        this.oneShotNoise(out, now + 0.03, 0.07, 'bandpass', 1650, 1.5, 0.42 * volume, 0.004);
        // Short strained exhale breath
        this.oneShotNoiseSweep(out, now + 0.12, 0.34, 880, 640, 420, 1.8, 0.36 * volume, 'pink');
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'bird_startle': {
        // Explosive fluttering alpine bird wingbeats + alarmed cry!
        for (let i = 0; i < 7; i++) {
          const wt = now + i * 0.062;
          this.oneShotTone(out, wt, 0.045, 145 + i * 8, 88, 'sine', 0.32 * volume);
          this.oneShotNoise(out, wt, 0.055, 'bandpass', 680 + i * 115, 1.4, 0.48 * volume, 0.008, 'pink');
        }
        this.oneShotTone(out, now + 0.02, 0.09, 2950, 4250, 'sine', 0.26 * volume);
        this.oneShotTone(out, now + 0.14, 0.11, 3950, 2750, 'sine', 0.22 * volume);
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'deer_step': {
        // Crisp alpine cloven double-tap hoofbeats + dry heather & pine-needle brush!
        const jitter = 0.9 + Math.random() * 0.22;
        this.oneShotTone(out, now, 0.065, 175 * jitter, 86 * jitter, 'triangle', 0.56 * volume);
        this.oneShotTone(out, now + 0.022, 0.055, 240 * jitter, 128 * jitter, 'sine', 0.42 * volume);
        this.oneShotNoise(out, now + 0.005, 0.11, 'bandpass', 1650 * jitter, 1.3, 0.46 * volume, 0.008, 'pink');
        this.oneShotNoise(out, now + 0.04, 0.035, 'highpass', 2950 * jitter, 2.0, 0.32 * volume, 0.004);
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'discovery': {
        // Delegate cleanly to warm chiming alpine harmonic triad playDiscoveryChord(pos)!
        out.remaining -= 1; // release unused shell before delegating
        this.finishOneShotVoice(out);
        this.playDiscoveryChord(spatial);
        break;
      }
      case 'ui_click': {
        this.oneShotTone(out, now, 0.045, 720, 540, 'triangle', 0.28 * volume);
        this.oneShotNoise(out, now, 0.025, 'bandpass', 2200, 2.5, 0.16 * volume, 0.002);
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'ui_open': {
        this.oneShotNoiseSweep(out, now, 0.16, 1400, 2600, 1900, 1.4, 0.22 * volume, 'pink');
        this.oneShotTone(out, now + 0.04, 0.1, 520, 640, 'sine', 0.22 * volume);
        this.releaseOneShotWhenDone(out);
        break;
      }
      case 'ui_close': {
        this.oneShotNoiseSweep(out, now, 0.13, 1900, 1300, 1100, 1.4, 0.2 * volume, 'pink');
        this.oneShotTone(out, now, 0.09, 560, 420, 'sine', 0.2 * volume);
        this.releaseOneShotWhenDone(out);
        break;
      }
    }
  }

  // ============================================================================
  // Low-Level One-Shot Synthesis Helpers (100% Leak-Free Cleanup!)
  // ============================================================================

  private createOneShotOutput(
    pos: Vec3 | undefined,
    refDist: number,
    maxDist: number,
    rolloff: number,
    reverbAmount = 0.14,
    customDest?: AudioNode
  ): OneShotOutput | null {
    const destNode = customDest ?? this.sfxGain;
    if (!this.ctx || !destNode) return null;
    const ctx = this.ctx;
    const input = ctx.createGain();
    input.gain.value = 1.0;
    let panner: PannerNode | null = null;
    let rGain: GainNode | null = null;

    if (pos) {
      panner = this.createSpatialPanner(pos, refDist, maxDist, rolloff);
      input.connect(panner);
      panner.connect(destNode);
      if (this.reverbSend && reverbAmount > 0.01) {
        rGain = ctx.createGain();
        rGain.gain.value = reverbAmount;
        panner.connect(rGain).connect(this.reverbSend);
      }
    } else {
      input.connect(destNode);
      if (this.reverbSend && reverbAmount > 0.01) {
        rGain = ctx.createGain();
        rGain.gain.value = reverbAmount;
        input.connect(rGain).connect(this.reverbSend);
      }
    }

    return { input, panner, rGain, remaining: 1 };
  }

  private releaseOneShotWhenDone(out: OneShotOutput): void {
    this.finishOneShotVoice(out);
  }

  private finishOneShotVoice(out: OneShotOutput): void {
    out.remaining -= 1;
    if (out.remaining > 0) return;
    try {
      out.input.disconnect();
      if (out.panner) out.panner.disconnect();
      if (out.rGain) out.rGain.disconnect();
    } catch {
      // ignore
    }
  }

  private resolveDest(dest: AudioNode | OneShotOutput): AudioNode {
    return 'input' in dest ? dest.input : dest;
  }

  private attachVoiceCleanup(
    dest: AudioNode | OneShotOutput,
    source: AudioScheduledSourceNode,
    extras: AudioNode[]
  ): void {
    if ('input' in dest) {
      dest.remaining += 1;
    }
    this.trackOneShot(1);
    source.onended = () => {
      this.activeOneShots = Math.max(0, this.activeOneShots - 1);
      try {
        source.disconnect();
        for (const node of extras) node.disconnect();
      } catch {
        // ignore
      }
      if ('input' in dest) {
        this.finishOneShotVoice(dest);
      }
    };
  }

  private trackOneShot(count: number): void {
    this.activeOneShots += count;
  }

  private oneShotTone(
    dest: AudioNode | OneShotOutput,
    t0: number,
    dur: number,
    fStart: number,
    fEnd: number,
    type: OscillatorType,
    peakGain: number,
    attack = 0.006
  ): void {
    if (!this.ctx || this.ctx.state === 'closed') return;
    const ctx = this.ctx;
    const target = this.resolveDest(dest);
    const end = t0 + Math.max(0.015, dur);

    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, fStart), t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, fEnd), end);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(Math.max(0.0002, peakGain), t0 + Math.min(attack, dur * 0.4));
    env.gain.exponentialRampToValueAtTime(0.0001, end);

    osc.connect(env).connect(target);
    this.attachVoiceCleanup(dest, osc, [env]);
    osc.start(t0);
    osc.stop(end + 0.01);
  }

  private oneShotNoise(
    dest: AudioNode | OneShotOutput,
    t0: number,
    dur: number,
    filterType: BiquadFilterType,
    freq: number,
    q: number,
    peakGain: number,
    attack = 0.006,
    bufKind: 'white' | 'pink' | 'brown' = 'white'
  ): void {
    if (!this.ctx || this.ctx.state === 'closed') return;
    const buf =
      bufKind === 'brown' ? this.brownBuffer : bufKind === 'pink' ? this.pinkBuffer : this.whiteBuffer;
    if (!buf) return;

    const ctx = this.ctx;
    const target = this.resolveDest(dest);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const offset = Math.random() * Math.max(0.05, buf.duration - dur - 0.05);

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(Math.max(30, freq), t0);
    filter.Q.value = Math.max(0.3, q);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(Math.max(0.0002, peakGain), t0 + Math.min(attack, dur * 0.4));
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    src.connect(filter).connect(env).connect(target);
    this.attachVoiceCleanup(dest, src, [filter, env]);
    src.start(t0, offset, dur + 0.02);
  }

  private oneShotNoiseSweep(
    dest: AudioNode | OneShotOutput,
    t0: number,
    dur: number,
    f0: number,
    fPeak: number,
    fEnd: number,
    q: number,
    peakGain: number,
    bufKind: 'white' | 'pink' | 'brown' = 'pink'
  ): void {
    if (!this.ctx || this.ctx.state === 'closed') return;
    const buf =
      bufKind === 'brown' ? this.brownBuffer : bufKind === 'white' ? this.whiteBuffer : this.pinkBuffer;
    if (!buf) return;

    const ctx = this.ctx;
    const target = this.resolveDest(dest);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const offset = Math.random() * Math.max(0.05, buf.duration - dur - 0.05);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(Math.max(30, f0), t0);
    filter.frequency.exponentialRampToValueAtTime(Math.max(30, fPeak), t0 + dur * 0.35);
    filter.frequency.exponentialRampToValueAtTime(Math.max(30, fEnd), t0 + dur);
    filter.Q.value = Math.max(0.35, q);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(Math.max(0.0002, peakGain), t0 + dur * 0.22);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    src.connect(filter).connect(env).connect(target);
    this.attachVoiceCleanup(dest, src, [filter, env]);
    src.start(t0, offset, dur + 0.02);
  }

  private findNearestCreekPointAndDistance(pos: Vec3): {
    x: number;
    y: number;
    z: number;
    dist: number;
    rapid: number;
    t: number;
  } {
    let bestDistSq = Infinity;
    let bestX: number = WORLD_CONFIG.CREEK_END.x;
    let bestY = 0.2;
    let bestZ: number = WORLD_CONFIG.CREEK_END.z;
    let bestT = 0;

    for (let i = 0; i < CREEK_SPLINE.length - 1; i++) {
      const a = CREEK_SPLINE[i];
      const b = CREEK_SPLINE[i + 1];
      const vx = b.x - a.x;
      const vz = b.z - a.z;
      const lenSq = vx * vx + vz * vz || 1;
      const t = clamp(((pos.x - a.x) * vx + (pos.z - a.z) * vz) / lenSq, 0, 1);
      const px = a.x + vx * t;
      const pz = a.z + vz * t;
      const dx = pos.x - px;
      const dz = pos.z - pz;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestX = px;
        bestZ = pz;
        bestY = a.y + (b.y - a.y) * t;
        bestT = (i + t) / (CREEK_SPLINE.length - 1);
      }
    }

    // Cascade rapids near t ~0.33 and t ~0.58
    const rapid = Math.exp(-Math.pow((bestT - 0.33) / 0.12, 2)) + Math.exp(-Math.pow((bestT - 0.58) / 0.12, 2));
    return { x: bestX, y: bestY, z: bestZ, dist: Math.sqrt(bestDistSq), rapid: clamp(rapid, 0, 1), t: bestT };
  }
}
