import type {
  ActionSoundId,
  AudioFrameState,
  GameSettings,
  SurfaceType,
  Vec3,
} from '../types/game';
import { WORLD_CONFIG } from '../types/game';

export interface IAudioEngine {
  init(): Promise<void>;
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
    maybeIntensity?: number
  ): void;
  playThunder(intensity?: number): void;
  dispose(): void;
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
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function safeExp(v: number): number {
  return Math.max(0.0001, v);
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
  private bodyGain: GainNode | null = null;
  private reverbSend: GainNode | null = null;
  private convolver: ConvolverNode | null = null;

  // Shared procedural noise buffers
  private whiteBuffer: AudioBuffer | null = null;
  private pinkBuffer: AudioBuffer | null = null;
  private brownBuffer: AudioBuffer | null = null;

  // Continuous ambient bed nodes
  private windLowGain: GainNode | null = null;
  private windLowFilter: BiquadFilterNode | null = null;
  private canopyGain: GainNode | null = null;
  private canopyFilter: BiquadFilterNode | null = null;

  private lakePanner: PannerNode | null = null;
  private lakeWaveGain: GainNode | null = null;
  private lakeWaveFilter: BiquadFilterNode | null = null;

  private creekPanner: PannerNode | null = null;
  private creekGain: GainNode | null = null;
  private creekFilter1: BiquadFilterNode | null = null;
  private creekFilter2: BiquadFilterNode | null = null;

  private rainOpenGain: GainNode | null = null;
  private rainOpenFilter: BiquadFilterNode | null = null;
  private rainRoofGain: GainNode | null = null;
  private rainRoofFilter: BiquadFilterNode | null = null;

  private underwaterDroneGain: GainNode | null = null;
  private underwaterBubbleTimer = 0;
  private windGustPhase = 0;

  // Spatial campfire voices (up to 4 nearest lit campfires)
  private campfireVoices: CampfireVoice[] = [];
  private readonly MAX_CAMPFIRE_VOICES = 4;

  // Schedulers for wildlife, thunder & physiological body audio
  private birdTimer = 2.5;
  private cricketTimer = 1.6;
  private owlTimer = 16.0;
  private thunderTimer = 9.0;
  private heartbeatTimer = 0;
  private breathPhase = 0;
  private breathTimer = 0;
  private shiverTimer = 0;
  private activeOneShots = 0;
  private simTime = 0;

  // Cached listener pose
  private listenerPos: Vec3 = { x: 0, y: 5, z: 0 };

  public async init(): Promise<void> {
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
      // Ignore browser autoplay rejection until next user gesture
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
    if (this.sfxGain) this.sfxGain.gain.setTargetAtTime(this.sfxVol, now, 0.05);
    if (this.bodyGain) {
      this.bodyGain.gain.setTargetAtTime(this.sfxVol * 0.72, now, 0.05);
    }
  }

  public update(dt: number, frame: AudioFrameState): void {
    if (!this.ctx || !this.initialized || this.disposed) return;
    if (this.ctx.state !== 'running') return;

    const clampedDt = clamp(dt, 0.001, 0.1);
    this.simTime += clampedDt;
    const now = this.ctx.currentTime;

    this.listenerPos.x = frame.playerPos.x;
    this.listenerPos.y = frame.playerPos.y;
    this.listenerPos.z = frame.playerPos.z;
    this.updateListenerPose(frame.playerPos, frame.forward, now);

    const atmo = frame.atmosphere;
    const underwater = frame.underwater || atmo.isUnderwater;
    const sheltered = frame.isSheltered;

    // 1. Underwater Low-Pass Submersion Filter across world & ambient buses
    if (this.submersionFilter && this.underwaterDroneGain) {
      const targetCutoff = underwater ? 340 : 19500;
      const targetQ = underwater ? 1.45 : 0.7;
      this.submersionFilter.frequency.setTargetAtTime(targetCutoff, now, 0.14);
      this.submersionFilter.Q.setTargetAtTime(targetQ, now, 0.14);
      this.underwaterDroneGain.gain.setTargetAtTime(underwater ? 0.24 : 0.0001, now, 0.18);
    }

    // 2. Dynamic Wind Canopy (valley low wind + pine needle rustle)
    this.windGustPhase += clampedDt * (0.42 + atmo.windSpeed * 0.65);
    const gust =
      0.68 +
      0.22 * Math.sin(this.windGustPhase * 0.73) +
      0.1 * Math.sin(this.windGustPhase * 1.93 + 1.1);
    const windAmt = clamp(atmo.windSpeed * gust, 0.05, 1.25);
    const shelterMuffle = sheltered ? 0.34 : 1.0;

    if (this.windLowGain && this.windLowFilter) {
      const lowTarget = (0.045 + windAmt * 0.28) * (sheltered ? 0.55 : 1.0);
      this.windLowGain.gain.setTargetAtTime(lowTarget, now, 0.22);
      this.windLowFilter.frequency.setTargetAtTime(
        120 + windAmt * (sheltered ? 160 : 380),
        now,
        0.25
      );
    }
    if (this.canopyGain && this.canopyFilter) {
      const canopyTarget = (0.015 + windAmt * 0.19) * shelterMuffle;
      this.canopyGain.gain.setTargetAtTime(canopyTarget, now, 0.22);
      this.canopyFilter.frequency.setTargetAtTime(920 + windAmt * 1450, now, 0.25);
    }

    // 3. Spatial Lake Shore Waves (HRTF panned toward Mirrorwater Tarn)
    if (this.lakePanner && this.lakeWaveGain && this.lakeWaveFilter) {
      this.setPannerPosition(
        this.lakePanner,
        WORLD_CONFIG.LAKE_CENTER.x,
        WORLD_CONFIG.LAKE_LEVEL,
        WORLD_CONFIG.LAKE_CENTER.z,
        now
      );
      const lakeDist = Math.max(0, frame.lakeDistance);
      const prox = 1 / (1 + Math.pow(lakeDist / 22, 1.65));
      const lapCycle = 0.62 + 0.38 * Math.sin(this.simTime * 1.05 + Math.sin(this.simTime * 0.37) * 0.8);
      const waveTarget = prox * lapCycle * (underwater ? 0.22 : sheltered ? 0.35 : 0.34);
      this.lakeWaveGain.gain.setTargetAtTime(waveTarget, now, 0.25);
      this.lakeWaveFilter.frequency.setTargetAtTime(
        underwater ? 420 : 340 + lapCycle * 780,
        now,
        0.2
      );
    }

    // 4. Spatial Mountain Creek Rush (HRTF panned toward creek)
    if (this.creekPanner && this.creekGain && this.creekFilter1 && this.creekFilter2) {
      const creekPt = this.findNearestCreekPoint(frame.playerPos);
      this.setPannerPosition(this.creekPanner, creekPt.x, creekPt.y, creekPt.z, now);
      const creekDist = Math.max(0, frame.creekDistance);
      const creekProx = 1 / (1 + Math.pow(creekDist / 16, 1.75));
      const babble = 0.84 + 0.16 * Math.sin(this.simTime * 4.7 + Math.cos(this.simTime * 2.1) * 1.2);
      const creekTarget = creekProx * babble * (underwater ? 0.28 : sheltered ? 0.4 : 0.38);
      this.creekGain.gain.setTargetAtTime(creekTarget, now, 0.2);
      this.creekFilter1.frequency.setTargetAtTime(1150 + Math.sin(this.simTime * 2.9) * 320, now, 0.18);
      this.creekFilter2.frequency.setTargetAtTime(3100 + Math.cos(this.simTime * 4.3) * 650, now, 0.18);
    }

    // 5. Rain & Shelter Roof Acoustics
    const rain = atmo.rainIntensity;
    if (this.rainOpenGain && this.rainOpenFilter && this.rainRoofGain && this.rainRoofFilter) {
      const openTarget = rain > 0.02 ? rain * (sheltered ? 0.14 : 0.36) : 0.0001;
      const roofTarget = rain > 0.02 && sheltered ? rain * 0.34 : 0.0001;
      this.rainOpenGain.gain.setTargetAtTime(openTarget, now, 0.25);
      this.rainOpenFilter.frequency.setTargetAtTime(sheltered ? 1200 : 3200 + rain * 2200, now, 0.25);
      this.rainRoofGain.gain.setTargetAtTime(roofTarget, now, 0.25);
      this.rainRoofFilter.frequency.setTargetAtTime(480 + rain * 420, now, 0.25);
    }

    // 6. Underwater subtle bubble resonance
    if (underwater) {
      this.underwaterBubbleTimer -= clampedDt;
      if (this.underwaterBubbleTimer <= 0) {
        this.underwaterBubbleTimer = 0.55 + Math.random() * 1.3;
        this.playUnderwaterBubble();
      }
    } else {
      this.underwaterBubbleTimer = 0.2;
    }

    // 7. True 3D HRTF Spatial Campfires (every lit campfire!)
    this.updateSpatialCampfires(clampedDt, frame.campfires, underwater, sheltered, now);

    // 8. Biophony & Storm Thunder Scheduler
    this.updateWildlifeAndWeatherAudio(clampedDt, frame, underwater, sheltered);

    // 9. Physiological Body Audio (Heartbeat, Heavy Breathing, Cold Shivering)
    this.updateBodyAudio(clampedDt, frame, underwater);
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
    maybeIntensity?: number
  ): void {
    if (!this.ctx || !this.initialized || this.disposed || this.ctx.state !== 'running') return;
    if (this.activeOneShots >= 26) return;

    let intensity = 0.65;
    let pos: Vec3 | undefined;
    if (typeof intensityOrPos === 'number') {
      intensity = clamp(intensityOrPos, 0.1, 1.2);
    } else if (intensityOrPos) {
      pos = intensityOrPos;
      intensity = clamp(maybeIntensity ?? 0.65, 0.1, 1.2);
    }

    const ctx = this.ctx;
    const now = ctx.currentTime;
    const out = this.createOneShotOutput(pos, 1.5, 28, 1.35);
    if (!out) return;

    const pitchJitter = 0.88 + Math.random() * 0.24;
    const vol = 0.28 * intensity;

    switch (surface) {
      case 'grass': {
        // Soft mossy alpine thud + gentle grass brush
        this.oneShotNoise(out, now, 0.11, 'bandpass', 1350 * pitchJitter, 1.1, vol * 0.9, 0.035);
        this.oneShotTone(out, now, 0.075, 98 * pitchJitter, 58 * pitchJitter, 'sine', vol * 0.75);
        break;
      }
      case 'forest': {
        // Pine needles crunch + tiny dry twig snap
        this.oneShotTone(out, now, 0.08, 112 * pitchJitter, 64 * pitchJitter, 'sine', vol * 0.8);
        this.oneShotNoise(out, now, 0.13, 'bandpass', 1900 * pitchJitter, 1.5, vol * 0.85, 0.03);
        if (Math.random() < 0.65) {
          this.oneShotNoise(out, now + 0.018, 0.032, 'highpass', 2900 * pitchJitter, 2.2, vol * 1.15, 0.005);
        }
        break;
      }
      case 'gravel': {
        // Gritty scree & pebble clicks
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
        // Firm granite heel strike + crisp grit scuff
        this.oneShotTone(out, now, 0.065, 185 * pitchJitter, 92 * pitchJitter, 'triangle', vol * 1.05);
        this.oneShotNoise(out, now, 0.09, 'bandpass', 2400 * pitchJitter, 1.8, vol * 0.85, 0.008);
        this.oneShotNoise(out, now + 0.025, 0.05, 'highpass', 3400 * pitchJitter, 1.0, vol * 0.4, 0.006);
        break;
      }
      case 'snow': {
        // Iconic squeaky crystalline alpine snowpack crunch!
        this.oneShotNoise(out, now, 0.15, 'bandpass', 1150 * pitchJitter, 3.6, vol * 1.15, 0.025);
        this.oneShotNoise(out, now + 0.035, 0.11, 'bandpass', 1650 * pitchJitter, 4.4, vol * 0.85, 0.02);
        this.oneShotTone(out, now, 0.08, 84 * pitchJitter, 48 * pitchJitter, 'sine', vol * 0.55);
        break;
      }
      case 'wood': {
        // Hollow timber plank knock inside shelter
        this.oneShotTone(out, now, 0.095, 148 * pitchJitter, 92 * pitchJitter, 'triangle', vol * 1.15);
        this.oneShotTone(out, now, 0.07, 295 * pitchJitter, 220 * pitchJitter, 'sine', vol * 0.55);
        this.oneShotNoise(out, now, 0.05, 'bandpass', 920 * pitchJitter, 2.5, vol * 0.55, 0.005);
        break;
      }
      case 'water': {
        // Shallow wade splash + liquid sweep + bubbly droplet ping
        this.oneShotNoiseSweep(out, now, 0.22, 650 * pitchJitter, 1650 * pitchJitter, 520 * pitchJitter, 1.4, vol * 1.25);
        this.oneShotTone(out, now + 0.05, 0.07, 480 * pitchJitter, 780 * pitchJitter, 'sine', vol * 0.45);
        break;
      }
    }
  }

  public playThunder(intensity = 0.9): void {
    if (!this.ctx || !this.initialized || this.disposed || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const vol = clamp(intensity, 0.2, 1.3);

    // Distant initial lightning crack (subtle if far) followed by rolling alpine mountain thunder!
    const out = this.createOneShotOutput(undefined, 1, 1, 1, 0.45);
    if (!out) return;

    this.oneShotNoise(out, now, 0.26, 'lowpass', 420, 0.8, 0.28 * vol, 0.01);
    // Rolling multi-peal rumble across valley peaks
    this.oneShotNoiseSweep(out, now + 0.14, 2.6, 150, 95, 42, 1.4, 0.72 * vol);
    this.oneShotNoiseSweep(out, now + 0.85, 2.1, 120, 78, 36, 1.8, 0.46 * vol);
    this.oneShotTone(out, now + 0.12, 1.65, 58, 30, 'sine', 0.44 * vol);
  }

  public dispose(): void {
    this.disposed = true;
    this.initialized = false;
    if (this.ctx) {
      for (const v of this.campfireVoices) {
        try {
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
  // Graph Construction & Procedural Impulse Response / Noise Buffers
  // ============================================================================

  private buildAudioGraph(): void {
    const ctx = this.ctx!;
    const sr = ctx.sampleRate;

    // Shared procedural noise buffers (3.5 seconds each, loopable cleanly)
    const len = Math.floor(sr * 3.5);
    this.whiteBuffer = ctx.createBuffer(1, len, sr);
    this.pinkBuffer = ctx.createBuffer(1, len, sr);
    this.brownBuffer = ctx.createBuffer(1, len, sr);

    const wData = this.whiteBuffer.getChannelData(0);
    const pData = this.pinkBuffer.getChannelData(0);
    const bData = this.brownBuffer.getChannelData(0);

    // Paul Kellet pink noise + smooth brown noise generators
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

    // Synthesized Stereo Alpine Valley Impulse Response for ConvolverNode
    const irDur = 2.75;
    const irLen = Math.floor(sr * irDur);
    const irBuffer = ctx.createBuffer(2, irLen, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = irBuffer.getChannelData(ch);
      let lp = 0;
      // Early mountain-slope / tree-line discrete reflections
      const taps =
        ch === 0
          ? [0.038, 0.082, 0.142, 0.235, 0.36]
          : [0.046, 0.096, 0.156, 0.258, 0.39];
      for (const tapSec of taps) {
        const idx = Math.floor(tapSec * sr);
        if (idx < irLen) {
          data[idx] += (0.26 + Math.random() * 0.14) * (Math.random() < 0.5 ? -1 : 1);
        }
      }
      // Diffuse air-absorbed alpine valley decay tail
      for (let i = 0; i < irLen; i++) {
        const t = i / irLen;
        const decay = Math.pow(1 - t, 3.15);
        const raw = (Math.random() * 2 - 1) * decay * 0.42;
        const alpha = 0.24 * (1 - t * 0.65);
        lp = lp + alpha * (raw - lp);
        data[i] += lp;
      }
    }

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.masterVol;

    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -14;
    this.compressor.knee.value = 14;
    this.compressor.ratio.value = 4;
    this.compressor.attack.value = 0.004;
    this.compressor.release.value = 0.18;

    // Submersion filter routes ambient + sfx + reverb -> masterGain
    this.submersionFilter = ctx.createBiquadFilter();
    this.submersionFilter.type = 'lowpass';
    this.submersionFilter.frequency.value = 19500;
    this.submersionFilter.Q.value = 0.7;

    this.submersionFilter.connect(this.masterGain);
    this.masterGain.connect(this.compressor);
    this.compressor.connect(ctx.destination);

    // Sub-buses
    this.ambientGain = ctx.createGain();
    this.ambientGain.gain.value = this.ambientVol;
    this.ambientGain.connect(this.submersionFilter);

    this.sfxGain = ctx.createGain();
    this.sfxGain.gain.value = this.sfxVol;
    this.sfxGain.connect(this.submersionFilter);

    // Physiological body bus (bypasses underwater world lowpass so heartbeat & breathing stay intimate!)
    this.bodyGain = ctx.createGain();
    this.bodyGain.gain.value = this.sfxVol * 0.72;
    this.bodyGain.connect(this.masterGain);

    // Valley Reverb ConvolverNode
    this.convolver = ctx.createConvolver();
    this.convolver.buffer = irBuffer;
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0.28;
    this.reverbSend.connect(this.convolver);
    this.convolver.connect(this.submersionFilter);

    this.buildContinuousAmbientLoops();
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

    // 1. Wind low alpine valley bed
    const windLowSrc = this.createLoopingNoiseSource(this.brownBuffer!, 0.9);
    this.windLowFilter = ctx.createBiquadFilter();
    this.windLowFilter.type = 'lowpass';
    this.windLowFilter.frequency.value = 240;
    this.windLowGain = ctx.createGain();
    this.windLowGain.gain.value = 0.08;
    windLowSrc.connect(this.windLowFilter).connect(this.windLowGain).connect(this.ambientGain!);
    windLowSrc.start(now);

    // 2. Conifer needle canopy rustle
    const canopySrc = this.createLoopingNoiseSource(this.pinkBuffer!, 1.05);
    this.canopyFilter = ctx.createBiquadFilter();
    this.canopyFilter.type = 'bandpass';
    this.canopyFilter.frequency.value = 1500;
    this.canopyFilter.Q.value = 1.1;
    this.canopyGain = ctx.createGain();
    this.canopyGain.gain.value = 0.04;
    canopySrc.connect(this.canopyFilter).connect(this.canopyGain).connect(this.ambientGain!);
    canopySrc.start(now);

    // 3. Spatial Lake Shore Waves (HRTF!)
    this.lakePanner = ctx.createPanner();
    this.lakePanner.panningModel = 'HRTF';
    this.lakePanner.distanceModel = 'inverse';
    this.lakePanner.refDistance = 10;
    this.lakePanner.maxDistance = 120;
    this.lakePanner.rolloffFactor = 1.15;
    this.setPannerPosition(
      this.lakePanner,
      WORLD_CONFIG.LAKE_CENTER.x,
      WORLD_CONFIG.LAKE_LEVEL,
      WORLD_CONFIG.LAKE_CENTER.z,
      now
    );
    const lakeSrc = this.createLoopingNoiseSource(this.pinkBuffer!, 0.72);
    this.lakeWaveFilter = ctx.createBiquadFilter();
    this.lakeWaveFilter.type = 'bandpass';
    this.lakeWaveFilter.frequency.value = 620;
    this.lakeWaveFilter.Q.value = 0.85;
    this.lakeWaveGain = ctx.createGain();
    this.lakeWaveGain.gain.value = 0.001;
    lakeSrc.connect(this.lakeWaveFilter).connect(this.lakeWaveGain).connect(this.lakePanner);
    this.lakePanner.connect(this.ambientGain!);
    lakeSrc.start(now);

    // 4. Spatial Mountain Creek Rush (HRTF!)
    this.creekPanner = ctx.createPanner();
    this.creekPanner.panningModel = 'HRTF';
    this.creekPanner.distanceModel = 'inverse';
    this.creekPanner.refDistance = 7;
    this.creekPanner.maxDistance = 85;
    this.creekPanner.rolloffFactor = 1.25;
    this.setPannerPosition(
      this.creekPanner,
      WORLD_CONFIG.CREEK_END.x,
      0.2,
      WORLD_CONFIG.CREEK_END.z,
      now
    );
    const creekSrc1 = this.createLoopingNoiseSource(this.whiteBuffer!, 0.95);
    this.creekFilter1 = ctx.createBiquadFilter();
    this.creekFilter1.type = 'bandpass';
    this.creekFilter1.frequency.value = 1450;
    this.creekFilter1.Q.value = 1.6;

    const creekSrc2 = this.createLoopingNoiseSource(this.pinkBuffer!, 1.25);
    this.creekFilter2 = ctx.createBiquadFilter();
    this.creekFilter2.type = 'bandpass';
    this.creekFilter2.frequency.value = 3200;
    this.creekFilter2.Q.value = 1.9;

    this.creekGain = ctx.createGain();
    this.creekGain.gain.value = 0.001;

    creekSrc1.connect(this.creekFilter1).connect(this.creekGain);
    creekSrc2.connect(this.creekFilter2).connect(this.creekGain);
    this.creekGain.connect(this.creekPanner);
    this.creekPanner.connect(this.ambientGain!);
    creekSrc1.start(now);
    creekSrc2.start(now);

    // 5. Open-air rain hiss
    const rainSrc = this.createLoopingNoiseSource(this.whiteBuffer!, 1.0);
    this.rainOpenFilter = ctx.createBiquadFilter();
    this.rainOpenFilter.type = 'bandpass';
    this.rainOpenFilter.frequency.value = 3800;
    this.rainOpenFilter.Q.value = 0.65;
    this.rainOpenGain = ctx.createGain();
    this.rainOpenGain.gain.value = 0.0001;
    rainSrc.connect(this.rainOpenFilter).connect(this.rainOpenGain).connect(this.ambientGain!);
    rainSrc.start(now);

    // 6. Shelter roof rain patter acoustics
    const roofSrc = this.createLoopingNoiseSource(this.pinkBuffer!, 0.85);
    this.rainRoofFilter = ctx.createBiquadFilter();
    this.rainRoofFilter.type = 'bandpass';
    this.rainRoofFilter.frequency.value = 640;
    this.rainRoofFilter.Q.value = 2.1;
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
  // Listener & 3D HRTF Spatial Positioning
  // ============================================================================

  private updateListenerPose(pos: Vec3, forward: Vec3, now: number): void {
    const ctx = this.ctx!;
    const listener = ctx.listener;
    const fLen = Math.hypot(forward.x, forward.y, forward.z) || 1;
    const fx = forward.x / fLen;
    const fy = forward.y / fLen;
    const fz = forward.z / fLen;

    // Stabilized orthogonal up vector
    let ux = 0;
    let uy = 1;
    let uz = 0;
    if (Math.abs(fy) > 0.98) {
      ux = 0;
      uy = 0;
      uz = -1;
    } else {
      // Gram-Schmidt up against forward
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
  // True 3D HRTF Spatial Campfires
  // ============================================================================

  private updateSpatialCampfires(
    dt: number,
    campfires: Array<{ x: number; y: number; z: number; lit: boolean; fuel: number }>,
    underwater: boolean,
    sheltered: boolean,
    now: number
  ): void {
    const litFires = campfires
      .filter((c) => c.lit && c.fuel > 0.01)
      .map((c, idx) => ({
        ...c,
        idx,
        dist: Math.hypot(c.x - this.listenerPos.x, c.y - this.listenerPos.y, c.z - this.listenerPos.z),
      }))
      .filter((c) => c.dist < 36)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, this.MAX_CAMPFIRE_VOICES);

    // Retire voices no longer active
    for (let i = this.campfireVoices.length - 1; i >= 0; i--) {
      const v = this.campfireVoices[i];
      const stillActive = litFires.some(
        (f) => Math.hypot(f.x - v.lastX, f.z - v.lastZ) < 0.4
      );
      if (!stillActive) {
        v.master.gain.setTargetAtTime(0.0001, now, 0.2);
        this.campfireVoices.splice(i, 1);
        try {
          setTimeout(() => {
            v.master.disconnect();
            v.panner.disconnect();
          }, 450);
        } catch {
          // ignore
        }
      }
    }

    // Spawn or update active 3D HRTF campfire voices
    for (const fire of litFires) {
      let voice = this.campfireVoices.find(
        (v) => Math.hypot(v.lastX - fire.x, v.lastZ - fire.z) < 0.4
      );
      if (!voice && this.campfireVoices.length < this.MAX_CAMPFIRE_VOICES) {
        voice = this.createCampfireVoice(fire.x, fire.y, fire.z);
        this.campfireVoices.push(voice);
      }
      if (!voice) continue;

      const fireVol = clamp(fire.fuel * 1.15, 0.15, 1.1) * (underwater ? 0.35 : sheltered ? 0.78 : 1.0);
      const flicker = 0.88 + 0.12 * Math.sin(this.simTime * 11.4 + fire.x);
      voice.master.gain.setTargetAtTime(fireVol * 0.42, now, 0.15);
      voice.rumbleGain.gain.setTargetAtTime((0.24 + 0.1 * flicker) * fire.fuel, now, 0.12);
      voice.hissGain.gain.setTargetAtTime(0.085 * flicker * fire.fuel, now, 0.1);

      // Stochastic 3D HRTF crackle & sap-pop impulses right at the fire's 3D coordinates!
      voice.crackleTimer -= dt;
      if (voice.crackleTimer <= 0) {
        const rate = 1.4 + Math.random() * 3.8;
        voice.crackleTimer = (1 / rate) / Math.max(0.25, fire.fuel);
        if (fire.dist < 22) {
          this.playFireCracklePop(voice.panner, fire.fuel);
        }
      }
    }
  }

  private createCampfireVoice(x: number, y: number, z: number): CampfireVoice {
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const panner = this.createSpatialPanner({ x, y: y + 0.25, z }, 2.2, 32, 1.35);
    const master = ctx.createGain();
    master.gain.value = 0.001;
    master.connect(panner);
    panner.connect(this.sfxGain!);
    // Subtle valley reverb send for campfire warmth
    panner.connect(this.reverbSend!);

    // Low hearth flame rumble
    const rumbleSrc = this.createLoopingNoiseSource(this.brownBuffer!, 1.12 + Math.random() * 0.15);
    const rumbleFilter = ctx.createBiquadFilter();
    rumbleFilter.type = 'bandpass';
    rumbleFilter.frequency.value = 185;
    rumbleFilter.Q.value = 0.9;
    const rumbleGain = ctx.createGain();
    rumbleGain.gain.value = 0.0001;
    rumbleSrc.connect(rumbleFilter).connect(rumbleGain).connect(master);
    rumbleSrc.start(now + Math.random() * 0.5);

    // Hot ember sizzle hiss
    const hissSrc = this.createLoopingNoiseSource(this.pinkBuffer!, 1.35);
    const hissFilter = ctx.createBiquadFilter();
    hissFilter.type = 'bandpass';
    hissFilter.frequency.value = 2400;
    hissFilter.Q.value = 1.2;
    const hissGain = ctx.createGain();
    hissGain.gain.value = 0.0001;
    hissSrc.connect(hissFilter).connect(hissGain).connect(master);
    hissSrc.start(now + Math.random() * 0.5);

    return {
      key: `${Math.round(x * 2)}_${Math.round(z * 2)}`,
      panner,
      master,
      rumbleGain,
      hissGain,
      crackleTimer: 0.1 + Math.random() * 0.25,
      lastX: x,
      lastY: y,
      lastZ: z,
    };
  }

  private playFireCracklePop(dest: AudioNode, fuel: number): void {
    if (!this.ctx || this.activeOneShots >= 26) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const isPop = Math.random() < 0.28;
    const vol = (isPop ? 0.42 : 0.22) * clamp(fuel, 0.3, 1.0);

    if (isPop) {
      // Sharp dry resinous wood sap pop!
      const popFreq = 520 + Math.random() * 1450;
      this.oneShotTone(dest, now, 0.028 + Math.random() * 0.02, popFreq, popFreq * 0.35, 'triangle', vol);
      this.oneShotNoise(dest, now, 0.022, 'highpass', 2400 + Math.random() * 1800, 1.4, vol * 0.9, 0.002);
    } else {
      // Crisp tiny ember snap crackle
      const freq = 1600 + Math.random() * 3400;
      this.oneShotNoise(dest, now, 0.018 + Math.random() * 0.028, 'bandpass', freq, 2.8, vol, 0.002);
    }
  }

  // ============================================================================
  // Wildlife Biophony (FM Birdsong, Crickets, Distant Owl) & Storm Thunder
  // ============================================================================

  private updateWildlifeAndWeatherAudio(
    dt: number,
    frame: AudioFrameState,
    underwater: boolean,
    sheltered: boolean
  ): void {
    const atmo = frame.atmosphere;
    const h = atmo.timeOfDay;
    const calmWeather = atmo.rainIntensity < 0.35 && atmo.weather !== 'storm';

    // 1. Daytime FM Birdsong (dawn, morning, midday, golden hour)
    const isBirdHour = !atmo.isNight && h >= 5.2 && h <= 19.1 && calmWeather && !underwater;
    if (isBirdHour) {
      this.birdTimer -= dt;
      if (this.birdTimer <= 0) {
        const dawnBoost = h < 8.5 || h > 16.5 ? 0.55 : 1.0;
        this.birdTimer = (3.2 + Math.random() * 6.5) * dawnBoost;
        this.playSpatialFmBirdsong(frame.playerPos, sheltered ? 0.45 : 0.85);
      }
    } else {
      this.birdTimer = 1.8 + Math.random() * 3.0;
    }

    // 2. Night/Dusk Crickets & Alpine Katydids
    const isCricketHour = (atmo.isNight || h >= 18.8 || h < 5.6) && atmo.rainIntensity < 0.45 && !underwater;
    if (isCricketHour) {
      this.cricketTimer -= dt;
      if (this.cricketTimer <= 0) {
        this.cricketTimer = 1.4 + Math.random() * 2.8;
        this.playSpatialCricketChirp(frame.playerPos, sheltered ? 0.4 : 0.72);
      }
    } else {
      this.cricketTimer = 2.0;
    }

    // 3. Distant Mountain Owl (dusk & starry night)
    const isOwlHour = (atmo.isNight || h >= 19.2 || h < 5.5) && atmo.rainIntensity < 0.5 && !underwater;
    if (isOwlHour) {
      this.owlTimer -= dt;
      if (this.owlTimer <= 0) {
        this.owlTimer = 18 + Math.random() * 24;
        this.playDistantOwl(frame.playerPos, sheltered ? 0.65 : 1.0);
      }
    }

    // 4. Storm Thunder (rolling peals echoing off alpine peaks!)
    if (atmo.weather === 'storm' && !underwater) {
      this.thunderTimer -= dt;
      if (this.thunderTimer <= 0) {
        this.thunderTimer = 7.5 + Math.random() * 14.0;
        const intensity = 0.55 + Math.random() * 0.55;
        this.playThunder(intensity);
      }
    } else if (atmo.weather === 'rain' && Math.random() < dt * 0.025 && !underwater) {
      this.playThunder(0.38);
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
    const out = this.createOneShotOutput(pos, 6, 42, 1.1, 0.35);
    if (!out) return;

    // Genuine FM-synthesized alpine thrush / chickadee song phrase (2-4 melodic chirps)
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
      carrier.connect(env).connect(out);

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
      };
    }
  }

  private playSpatialCricketChirp(center: Vec3, scale: number): void {
    if (!this.ctx || this.activeOneShots >= 24) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const pos = this.randomSurroundPos(center, 4, 15, 0.2);
    const out = this.createOneShotOutput(pos, 3, 24, 1.4, 0.15);
    if (!out) return;

    const freq = 4250 + Math.random() * 700;
    const pulses = 3 + Math.floor(Math.random() * 3);
    const vol = 0.065 * scale;

    for (let i = 0; i < pulses; i++) {
      const t0 = now + i * 0.068;
      this.oneShotTone(out, t0, 0.036, freq, freq * 1.03, 'sine', vol, 0.008);
    }
  }

  private playDistantOwl(center: Vec3, scale: number): void {
    if (!this.ctx || this.activeOneShots >= 24) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const pos = this.randomSurroundPos(center, 22, 44, 8);
    const out = this.createOneShotOutput(pos, 10, 70, 0.9, 0.65);
    if (!out) return;

    // Classic alpine owl call: "hoo ... hoo-hoo"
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
      lp.connect(env).connect(out);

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
      };
    };

    playHoot(now, 0.34, 385, 330, vol);
    playHoot(now + 0.56, 0.16, 370, 348, vol * 0.85);
    playHoot(now + 0.78, 0.44, 355, 292, vol * 1.0);
  }

  // ============================================================================
  // Physiological Body Audio (Heartbeat, Heavy Breathing, Shivering)
  // ============================================================================

  private updateBodyAudio(dt: number, frame: AudioFrameState, underwater: boolean): void {
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const warmth = frame.warmth;
    const stamina = frame.stamina;
    const health = frame.health;

    // 1. Heartbeat ("lub-dub") when cold, injured, exhausted, or underwater!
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

    // 2. Heavy Breathing (exertion / sprinting / underwater breath-hold)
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

    // 3. Cold Shivering when warmth < 28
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
    if (!this.bodyGain || this.activeOneShots >= 26) return;
    // Lub (S1) + Dub (S2)
    this.oneShotTone(this.bodyGain, now, 0.11, 62, 40, 'sine', vol);
    this.oneShotTone(this.bodyGain, now + 0.16, 0.13, 76, 48, 'sine', vol * 0.72);
    this.oneShotNoise(this.bodyGain, now, 0.05, 'lowpass', 140, 1.0, vol * 0.35, 0.008);
  }

  private playBreathCycle(now: number, underwater: boolean, exertion: number): void {
    if (!this.bodyGain || this.activeOneShots >= 26) return;
    if (underwater) {
      // Muffled underwater breath bubble exhale
      this.oneShotNoiseSweep(this.bodyGain, now, 0.42, 380, 240, 620, 2.2, 0.22, 'brown');
      this.oneShotTone(this.bodyGain, now + 0.08, 0.14, 140, 220, 'sine', 0.09);
    } else {
      // Heavy rhythmic inhale + exhale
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
    if (!this.bodyGain || this.activeOneShots >= 26) return;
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
  // All 24 ActionSoundId Procedural Effects
  // ============================================================================

  private triggerActionSynth(
    id: ActionSoundId,
    pos: Vec3 | undefined,
    panPos: Vec3 | undefined,
    volume: number
  ): void {
    if (this.activeOneShots >= 26) return;
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const spatial = pos ?? panPos;
    const out = this.createOneShotOutput(spatial, 2.5, 42, 1.1, id === 'discovery' || id === 'tree_fall' || id === 'fire_ignite' ? 0.48 : 0.14);
    if (!out) return;

    switch (id) {
      case 'chop_wood': {
        this.oneShotTone(out, now, 0.11, 128, 52, 'triangle', 0.65 * volume);
        this.oneShotNoise(out, now, 0.065, 'bandpass', 1650, 1.6, 0.55 * volume, 0.003);
        this.oneShotNoise(out, now + 0.02, 0.04, 'highpass', 3200, 1.2, 0.32 * volume, 0.003);
        break;
      }
      case 'tree_fall': {
        // Deep timber creak & splintering groan followed by canopy whoosh & earth-shaking crash!
        this.oneShotTone(out, now, 0.95, 142, 62, 'sawtooth', 0.22 * volume);
        this.oneShotTone(out, now + 0.25, 0.85, 118, 54, 'sawtooth', 0.24 * volume);
        this.oneShotNoiseSweep(out, now + 0.1, 1.35, 420, 1150, 480, 1.1, 0.38 * volume, 'pink');
        // Ground slam crash
        const crashT = now + 1.25;
        this.oneShotTone(out, crashT, 0.48, 78, 28, 'sine', 0.85 * volume);
        this.oneShotNoise(out, crashT, 0.55, 'lowpass', 920, 0.7, 0.75 * volume, 0.01, 'brown');
        this.oneShotNoise(out, crashT + 0.04, 0.72, 'bandpass', 1850, 0.85, 0.55 * volume, 0.02, 'pink');
        // Breaking branch snaps
        for (let k = 0; k < 4; k++) {
          this.oneShotNoise(out, crashT + 0.08 + k * 0.11, 0.05, 'bandpass', 1600 + k * 420, 2.0, 0.42 * volume, 0.004);
        }
        break;
      }
      case 'wood_snap': {
        this.oneShotNoise(out, now, 0.045, 'bandpass', 1850, 2.2, 0.65 * volume, 0.002);
        this.oneShotTone(out, now, 0.07, 340, 130, 'triangle', 0.55 * volume);
        this.oneShotNoise(out, now + 0.055, 0.03, 'highpass', 2800, 1.5, 0.35 * volume, 0.003);
        break;
      }
      case 'stone_pickup': {
        this.oneShotTone(out, now, 0.09, 1680, 1240, 'triangle', 0.42 * volume);
        this.oneShotTone(out, now + 0.035, 0.11, 2420, 1890, 'sine', 0.34 * volume);
        this.oneShotNoise(out, now, 0.05, 'bandpass', 3100, 2.5, 0.3 * volume, 0.002);
        break;
      }
      case 'forage': {
        this.oneShotNoiseSweep(out, now, 0.16, 1100, 2400, 1700, 1.4, 0.38 * volume, 'pink');
        this.oneShotTone(out, now + 0.05, 0.06, 620, 940, 'sine', 0.26 * volume);
        break;
      }
      case 'drink': {
        // Three natural resonant gulp pips
        const gulpTimes = [0, 0.14, 0.29];
        gulpTimes.forEach((gt, idx) => {
          const f = 260 + idx * 65;
          this.oneShotTone(out, now + gt, 0.095, f, f * 1.55, 'sine', 0.52 * volume);
          this.oneShotNoise(out, now + gt + 0.02, 0.06, 'bandpass', 780 + idx * 180, 3.2, 0.26 * volume, 0.01);
        });
        break;
      }
      case 'eat': {
        // Crisp natural bite crunch
        for (let k = 0; k < 3; k++) {
          this.oneShotNoise(out, now + k * 0.075, 0.055, 'bandpass', 1300 + k * 450, 2.1, 0.45 * volume, 0.004);
        }
        this.oneShotTone(out, now, 0.09, 165, 95, 'triangle', 0.36 * volume);
        break;
      }
      case 'bow_draw': {
        // Taut wood fibre creak & bowstring tension
        this.oneShotTone(out, now, 0.28, 175, 315, 'triangle', 0.34 * volume);
        this.oneShotNoiseSweep(out, now, 0.25, 950, 1750, 1400, 3.2, 0.22 * volume, 'pink');
        break;
      }
      case 'bow_shoot': {
        // Twanging bowstring release + whistling arrow flight whoosh!
        this.oneShotTone(out, now, 0.18, 245, 82, 'triangle', 0.65 * volume);
        this.oneShotTone(out, now, 0.11, 490, 175, 'sine', 0.35 * volume);
        this.oneShotNoiseSweep(out, now + 0.01, 0.22, 2400, 1350, 520, 2.4, 0.48 * volume);
        break;
      }
      case 'arrow_hit': {
        this.oneShotTone(out, now, 0.09, 210, 78, 'triangle', 0.68 * volume);
        this.oneShotNoise(out, now, 0.055, 'bandpass', 2300, 2.1, 0.52 * volume, 0.003);
        break;
      }
      case 'flint_strike': {
        // Crisp flint & steel sparking strikes!
        this.oneShotNoise(out, now, 0.055, 'bandpass', 5600, 3.0, 0.65 * volume, 0.002);
        this.oneShotTone(out, now, 0.04, 3400, 2200, 'triangle', 0.32 * volume);
        this.oneShotNoise(out, now + 0.11, 0.06, 'bandpass', 6400, 3.4, 0.72 * volume, 0.002);
        this.oneShotTone(out, now + 0.11, 0.05, 4100, 2500, 'triangle', 0.35 * volume);
        break;
      }
      case 'fire_ignite': {
        // Flint catch + airy flame whoosh bloom!
        this.oneShotNoise(out, now, 0.04, 'bandpass', 4800, 2.5, 0.45 * volume, 0.002);
        this.oneShotNoiseSweep(out, now + 0.08, 0.65, 180, 860, 320, 1.1, 0.72 * volume, 'pink');
        this.oneShotTone(out, now + 0.1, 0.45, 110, 165, 'sine', 0.35 * volume);
        break;
      }
      case 'fire_stoke': {
        this.oneShotTone(out, now, 0.08, 150, 88, 'triangle', 0.42 * volume);
        this.oneShotNoiseSweep(out, now + 0.04, 0.45, 260, 980, 380, 1.2, 0.62 * volume, 'pink');
        this.oneShotNoise(out, now + 0.14, 0.03, 'highpass', 3200, 2.0, 0.45 * volume, 0.002);
        break;
      }
      case 'craft': {
        // Tactile woodland crafting taps + warm wooden settle
        this.oneShotTone(out, now, 0.08, 280, 195, 'triangle', 0.42 * volume);
        this.oneShotNoise(out, now + 0.05, 0.06, 'bandpass', 1400, 2.2, 0.32 * volume, 0.005);
        this.oneShotTone(out, now + 0.12, 0.16, 440, 440, 'sine', 0.28 * volume);
        this.oneShotTone(out, now + 0.12, 0.22, 587.3, 587.3, 'sine', 0.22 * volume);
        break;
      }
      case 'build_place': {
        // Solid timber & stone placement thump + earth settle
        this.oneShotTone(out, now, 0.18, 115, 54, 'sine', 0.72 * volume);
        this.oneShotNoise(out, now, 0.15, 'bandpass', 820, 1.1, 0.55 * volume, 0.01);
        this.oneShotTone(out, now + 0.1, 0.14, 260, 180, 'triangle', 0.35 * volume);
        break;
      }
      case 'splash': {
        this.oneShotNoiseSweep(out, now, 0.55, 420, 1950, 460, 0.9, 0.78 * volume);
        this.oneShotTone(out, now + 0.05, 0.16, 320, 680, 'sine', 0.35 * volume);
        this.oneShotTone(out, now + 0.14, 0.12, 540, 920, 'sine', 0.25 * volume);
        break;
      }
      case 'jump_land': {
        this.oneShotTone(out, now, 0.11, 102, 48, 'sine', 0.62 * volume);
        this.oneShotNoise(out, now, 0.1, 'bandpass', 960, 1.2, 0.45 * volume, 0.008);
        break;
      }
      case 'hurt': {
        this.oneShotTone(out, now, 0.16, 95, 38, 'triangle', 0.78 * volume);
        this.oneShotNoise(out, now, 0.08, 'lowpass', 480, 1.0, 0.5 * volume, 0.004);
        break;
      }
      case 'bird_startle': {
        // Fluttering panicked wingbeats + quick startled chirp
        for (let i = 0; i < 5; i++) {
          this.oneShotNoise(out, now + i * 0.065, 0.05, 'bandpass', 680 + i * 90, 1.5, 0.42 * volume, 0.008);
        }
        this.oneShotTone(out, now, 0.09, 3100, 4100, 'sine', 0.22 * volume);
        break;
      }
      case 'deer_step': {
        this.oneShotTone(out, now, 0.08, 130, 74, 'triangle', 0.45 * volume);
        this.oneShotNoise(out, now, 0.12, 'bandpass', 1400, 1.2, 0.38 * volume, 0.01, 'pink');
        break;
      }
      case 'discovery': {
        // Serene, breathtaking Firewatch-style alpine harmonic chord swell (D4 + A4 + E5 + F#5)
        const chord = [293.66, 440.0, 659.25, 739.99];
        chord.forEach((freq, i) => {
          const t0 = now + i * 0.085;
          const dur = 2.6 - i * 0.18;
          const osc = ctx.createOscillator();
          osc.type = i === 0 ? 'triangle' : 'sine';
          osc.frequency.setValueAtTime(freq, t0);

          const env = ctx.createGain();
          env.gain.setValueAtTime(0.0001, t0);
          env.gain.linearRampToValueAtTime((0.22 - i * 0.03) * volume, t0 + 0.16);
          env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

          osc.connect(env).connect(out);
          this.trackOneShot(1);
          osc.start(t0);
          osc.stop(t0 + dur + 0.02);
          osc.onended = () => {
            this.activeOneShots = Math.max(0, this.activeOneShots - 1);
            try {
              env.disconnect();
            } catch {
              // ignore
            }
          };
        });
        break;
      }
      case 'ui_click': {
        this.oneShotTone(out, now, 0.045, 720, 540, 'triangle', 0.28 * volume);
        this.oneShotNoise(out, now, 0.025, 'bandpass', 2200, 2.5, 0.16 * volume, 0.002);
        break;
      }
      case 'ui_open': {
        this.oneShotNoiseSweep(out, now, 0.16, 1400, 2600, 1900, 1.4, 0.22 * volume, 'pink');
        this.oneShotTone(out, now + 0.04, 0.1, 520, 640, 'sine', 0.22 * volume);
        break;
      }
      case 'ui_close': {
        this.oneShotNoiseSweep(out, now, 0.13, 1900, 1300, 1100, 1.4, 0.2 * volume, 'pink');
        this.oneShotTone(out, now, 0.09, 560, 420, 'sine', 0.2 * volume);
        break;
      }
    }
  }

  // ============================================================================
  // Low-Level One-Shot Synthesis Helpers (Leak-Free)
  // ============================================================================

  private createOneShotOutput(
    pos: Vec3 | undefined,
    refDist: number,
    maxDist: number,
    rolloff: number,
    reverbAmount = 0.14
  ): AudioNode | null {
    if (!this.ctx || !this.sfxGain) return null;
    const ctx = this.ctx;
    const gain = ctx.createGain();
    gain.gain.value = 1.0;

    if (pos) {
      const panner = this.createSpatialPanner(pos, refDist, maxDist, rolloff);
      gain.connect(panner);
      panner.connect(this.sfxGain);
      if (this.reverbSend && reverbAmount > 0.01) {
        const rGain = ctx.createGain();
        rGain.gain.value = reverbAmount;
        panner.connect(rGain).connect(this.reverbSend);
      }
    } else {
      gain.connect(this.sfxGain);
      if (this.reverbSend && reverbAmount > 0.01) {
        const rGain = ctx.createGain();
        rGain.gain.value = reverbAmount;
        gain.connect(rGain).connect(this.reverbSend);
      }
    }
    return gain;
  }

  private trackOneShot(count: number): void {
    this.activeOneShots += count;
  }

  private oneShotTone(
    dest: AudioNode,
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
    const end = t0 + Math.max(0.015, dur);

    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, fStart), t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, fEnd), end);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(Math.max(0.0002, peakGain), t0 + Math.min(attack, dur * 0.4));
    env.gain.exponentialRampToValueAtTime(0.0001, end);

    osc.connect(env).connect(dest);
    this.trackOneShot(1);
    osc.start(t0);
    osc.stop(end + 0.01);
    osc.onended = () => {
      this.activeOneShots = Math.max(0, this.activeOneShots - 1);
      try {
        env.disconnect();
      } catch {
        // ignore
      }
    };
  }

  private oneShotNoise(
    dest: AudioNode,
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

    src.connect(filter).connect(env).connect(dest);
    this.trackOneShot(1);
    src.start(t0, offset, dur + 0.02);
    src.onended = () => {
      this.activeOneShots = Math.max(0, this.activeOneShots - 1);
      try {
        filter.disconnect();
        env.disconnect();
      } catch {
        // ignore
      }
    };
  }

  private oneShotNoiseSweep(
    dest: AudioNode,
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

    src.connect(filter).connect(env).connect(dest);
    this.trackOneShot(1);
    src.start(t0, offset, dur + 0.02);
    src.onended = () => {
      this.activeOneShots = Math.max(0, this.activeOneShots - 1);
      try {
        filter.disconnect();
        env.disconnect();
      } catch {
        // ignore
      }
    };
  }

  private findNearestCreekPoint(pos: Vec3): Vec3 {
    const ax = WORLD_CONFIG.CREEK_START.x;
    const az = WORLD_CONFIG.CREEK_START.z;
    const bx = WORLD_CONFIG.CREEK_END.x;
    const bz = WORLD_CONFIG.CREEK_END.z;
    const vx = bx - ax;
    const vz = bz - az;
    const lenSq = vx * vx + vz * vz || 1;
    const t = clamp(((pos.x - ax) * vx + (pos.z - az) * vz) / lenSq, 0, 1);
    return {
      x: ax + vx * t,
      y: 0.25 + (1 - t) * 2.8,
      z: az + vz * t,
    };
  }
}
