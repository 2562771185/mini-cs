import { WEAPONS, type WeaponId } from '../shared/weapons';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

const saturationCurveCache = new Map<number, Float32Array<ArrayBuffer>>();

function makeDistortionCurve(drive: number): Float32Array<ArrayBuffer> {
  const key = Math.round(drive * 100) / 100;
  let curve = saturationCurveCache.get(key);
  if (!curve) {
    const samples = 256;
    curve = new Float32Array(new ArrayBuffer(samples * 4));
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / samples - 1;
      curve[i] = ((3 + key) * x * 20 * (Math.PI / 180)) / (Math.PI + key * Math.abs(x));
    }
    saturationCurveCache.set(key, curve);
  }
  return curve;
}

/**
 * 100% procedural Web Audio API sound engine for Mini-CS LAN.
 * Zero external audio files — every weapon shot, hitmarker, reload, grenade,
 * footstep, and flashbang tinnitus ring is synthesized cleanly on the fly.
 */
export class AudioManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private activeTinnitusGain: GainNode | null = null;
  private activeTinnitusOscs: OscillatorNode[] = [];

  private masterVolume = 0.72;
  private muted = false;

  /**
   * Unlock or resume AudioContext on first user gesture.
   * Safe no-op if Web Audio is unavailable or already unlocked.
   */
  unlock(): void {
    try {
      if (!this.ctx) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;

        this.ctx = new AudioCtx();
        this.compressor = this.ctx.createDynamicsCompressor();
        this.compressor.threshold.value = -10;
        this.compressor.knee.value = 18;
        this.compressor.ratio.value = 6;
        this.compressor.attack.value = 0.003;
        this.compressor.release.value = 0.14;

        this.masterGain = this.ctx.createGain();
        this.syncMasterGain();

        this.compressor.connect(this.masterGain);
        this.masterGain.connect(this.ctx.destination);

        this.noiseBuffer = this.buildNoiseBuffer(this.ctx, 2.0);
      }

      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {
          // Ignore autoplay restriction rejections before user gesture
        });
      }
    } catch {
      // Gracefully disable audio in restricted/headless environments
    }
  }

  setMasterVolume(vol: number): void {
    this.masterVolume = clamp(Number.isFinite(vol) ? vol : 0.72, 0, 1);
    this.syncMasterGain();
  }

  getMasterVolume(): number {
    return this.masterVolume;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.syncMasterGain();
  }

  isMuted(): boolean {
    return this.muted;
  }

  private syncMasterGain(): void {
    if (!this.masterGain || !this.ctx) return;
    const target = this.muted ? 0 : this.masterVolume;
    this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015);
  }

  private ensureReady(): { ctx: AudioContext; out: AudioNode; noise: AudioBuffer } | null {
    if (this.muted || this.masterVolume <= 0.001) return null;
    if (!this.ctx || !this.compressor || !this.noiseBuffer) {
      this.unlock();
    }
    if (!this.ctx || !this.compressor || !this.noiseBuffer) return null;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
      return null;
    }
    return { ctx: this.ctx, out: this.compressor, noise: this.noiseBuffer };
  }

  private buildNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private resolvePannedOutput(ctx: AudioContext, out: AudioNode, pan?: number): AudioNode {
    if (pan === undefined || !Number.isFinite(pan)) return out;
    const clampedPan = clamp(pan, -1, 1);
    if (Math.abs(clampedPan) <= 0.01) return out;
    if (typeof ctx.createStereoPanner !== 'function') return out;
    try {
      const panner = ctx.createStereoPanner();
      panner.pan.value = clampedPan;
      panner.connect(out);
      return panner;
    } catch {
      return out;
    }
  }

  private distanceAttenuation(distance: number | undefined, refDist: number, maxDist: number): number {
    if (distance === undefined) return 1.0;
    if (distance <= 0.5) return 1.0;
    if (distance >= maxDist) return 0.0;
    const inv = 1 / (1 + Math.pow(distance / refDist, 1.55));
    const edgeFade = clamp(1 - (distance - maxDist * 0.72) / (maxDist * 0.28), 0, 1);
    return clamp(inv * edgeFade, 0, 1);
  }

  private playNoiseBurst(
    ctx: AudioContext,
    out: AudioNode,
    noise: AudioBuffer,
    startTime: number,
    duration: number,
    gainPeak: number,
    filterType: BiquadFilterType,
    freqStart: number,
    freqEnd: number,
    q = 1.0,
    drive = 0,
  ): void {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    const maxOffset = Math.max(0, noise.duration - duration - 0.02);
    const offset = Math.random() * maxOffset;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(Math.max(30, freqStart), startTime);
    filter.frequency.exponentialRampToValueAtTime(Math.max(30, freqEnd), startTime + duration);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(gainPeak, startTime + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    if (drive > 0) {
      const shaper = ctx.createWaveShaper();
      shaper.curve = makeDistortionCurve(drive);
      src.connect(filter);
      filter.connect(shaper);
      shaper.connect(gain);
    } else {
      src.connect(filter);
      filter.connect(gain);
    }
    gain.connect(out);

    src.start(startTime, offset, duration + 0.02);
    src.stop(startTime + duration + 0.03);
  }

  private playTone(
    ctx: AudioContext,
    out: AudioNode,
    type: OscillatorType,
    startTime: number,
    duration: number,
    freqStart: number,
    freqEnd: number,
    gainPeak: number,
    attack = 0.003,
  ): void {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freqStart), startTime);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), startTime + duration);
    }

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(gainPeak, startTime + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(out);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }

  playShot(weaponId: WeaponId, distance?: number, pan?: number): void {
    if (weaponId === 'he' || weaponId === 'flash' || weaponId === 'smoke') {
      this.playGrenadeThrow();
      return;
    }
    if (weaponId === 'c4') {
      return;
    }

    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out: masterOut, noise } = env;

    const isSuppressed = weaponId === 'usp' || weaponId === 'm4a1' || weaponId === 'mp5';
    const isShotgun = weaponId === 'nova' || weaponId === 'xm1014';
    const maxRange =
      weaponId === 'awp'
        ? 85
        : weaponId === 'knife'
          ? 14
          : isSuppressed
            ? 40
            : isShotgun
              ? 68
              : 62;
    const refDist =
      weaponId === 'awp'
        ? 18
        : weaponId === 'knife'
          ? 5
          : isSuppressed
            ? 8.5
            : isShotgun
              ? 14
              : 13;
    const vol = this.distanceAttenuation(distance, refDist, maxRange);
    if (vol <= 0.005) return;

    const out = this.resolvePannedOutput(ctx, masterOut, pan);
    const now = ctx.currentTime;
    const pitchJitter = 0.96 + Math.random() * 0.08;

    switch (weaponId) {
      case 'ak47': {
        // Punchy low chest thump + aggressive supersonic rifle crack
        this.playTone(ctx, out, 'triangle', now, 0.12, 185 * pitchJitter, 44, 0.58 * vol, 0.002);
        this.playNoiseBurst(ctx, out, noise, now, 0.16, 0.62 * vol, 'bandpass', 1500 * pitchJitter, 420, 0.85, 22);
        this.playNoiseBurst(ctx, out, noise, now, 0.065, 0.38 * vol, 'highpass', 2600, 1200, 0.7, 10);
        // Mechanical bolt metallic snap
        this.playTone(ctx, out, 'square', now + 0.012, 0.032, 920 * pitchJitter, 420, 0.1 * vol, 0.002);
        break;
      }

      case 'm4a1': {
        // Tight suppressed tactical snap (M4A1-S)
        this.playTone(ctx, out, 'sine', now, 0.075, 130 * pitchJitter, 58, 0.28 * vol, 0.002);
        this.playNoiseBurst(ctx, out, noise, now, 0.078, 0.36 * vol, 'bandpass', 2350 * pitchJitter, 1050, 1.35, 8);
        this.playNoiseBurst(ctx, out, noise, now, 0.04, 0.24 * vol, 'highpass', 3600, 1800, 0.9, 0);
        this.playTone(ctx, out, 'triangle', now + 0.01, 0.024, 1450 * pitchJitter, 820, 0.09 * vol, 0.001);
        break;
      }

      case 'mp5': {
        // High-frequency crisp suppressed SMG snap (MP5-SD)
        this.playTone(ctx, out, 'sine', now, 0.055, 160 * pitchJitter, 72, 0.22 * vol, 0.001);
        this.playNoiseBurst(ctx, out, noise, now, 0.062, 0.3 * vol, 'bandpass', 2750 * pitchJitter, 1350, 1.7, 5);
        this.playNoiseBurst(ctx, out, noise, now, 0.032, 0.2 * vol, 'highpass', 4100, 2100, 1.1, 0);
        this.playTone(ctx, out, 'triangle', now + 0.006, 0.02, 1820 * pitchJitter, 1050, 0.08 * vol, 0.001);
        break;
      }

      case 'p90': {
        // High-rate snappy high-pitched polymer PDW bark/buzz
        this.playTone(ctx, out, 'triangle', now, 0.07, 225 * pitchJitter, 82, 0.34 * vol, 0.001);
        this.playNoiseBurst(ctx, out, noise, now, 0.075, 0.44 * vol, 'bandpass', 2050 * pitchJitter, 880, 1.25, 14);
        this.playNoiseBurst(ctx, out, noise, now, 0.036, 0.28 * vol, 'highpass', 3300, 1750, 0.95, 6);
        this.playTone(ctx, out, 'sawtooth', now + 0.005, 0.026, 1350 * pitchJitter, 720, 0.1 * vol, 0.001);
        break;
      }

      case 'nova': {
        // Booming pump-action shotgun blast + delayed mechanical pump rack
        this.playTone(ctx, out, 'sine', now, 0.24, 138 * pitchJitter, 32, 0.78 * vol, 0.002);
        this.playTone(ctx, out, 'triangle', now, 0.16, 190 * pitchJitter, 48, 0.42 * vol, 0.002);
        this.playNoiseBurst(ctx, out, noise, now, 0.27, 0.76 * vol, 'lowpass', 2600 * pitchJitter, 240, 0.75, 32);
        this.playNoiseBurst(ctx, out, noise, now, 0.11, 0.52 * vol, 'bandpass', 1800 * pitchJitter, 620, 0.85, 18);

        if (distance === undefined || distance < 10) {
          const pumpVol = vol * 0.24;
          // Chunk-back + chunk-forward pump rack
          this.playNoiseBurst(ctx, out, noise, now + 0.28, 0.055, pumpVol, 'bandpass', 2100, 1350, 2.6);
          this.playTone(ctx, out, 'triangle', now + 0.29, 0.04, 880, 520, pumpVol * 0.75, 0.002);
          this.playNoiseBurst(ctx, out, noise, now + 0.43, 0.055, pumpVol, 'bandpass', 1950, 2850, 2.8);
          this.playTone(ctx, out, 'triangle', now + 0.44, 0.04, 680, 1280, pumpVol * 0.7, 0.002);
        }
        break;
      }

      case 'xm1014': {
        // Heavy rapid auto-shotgun thump + bolt clack
        this.playTone(ctx, out, 'sine', now, 0.19, 148 * pitchJitter, 38, 0.68 * vol, 0.002);
        this.playNoiseBurst(ctx, out, noise, now, 0.21, 0.72 * vol, 'lowpass', 2900 * pitchJitter, 320, 0.8, 28);
        this.playNoiseBurst(ctx, out, noise, now, 0.085, 0.46 * vol, 'bandpass', 2100 * pitchJitter, 720, 0.9, 16);
        this.playTone(ctx, out, 'square', now + 0.035, 0.03, 1080 * pitchJitter, 560, 0.12 * vol, 0.002);
        break;
      }

      case 'awp': {
        // Iconic cannon boom + echoing crack + delayed subtle bolt cycle
        this.playTone(ctx, out, 'sine', now, 0.38, 140 * pitchJitter, 28, 0.85 * vol, 0.002);
        this.playTone(ctx, out, 'sawtooth', now, 0.16, 110 * pitchJitter, 38, 0.34 * vol, 0.002);
        this.playNoiseBurst(ctx, out, noise, now, 0.42, 0.78 * vol, 'lowpass', 3800 * pitchJitter, 260, 0.7, 35);
        this.playNoiseBurst(ctx, out, noise, now, 0.11, 0.55 * vol, 'bandpass', 2200, 750, 0.9, 18);

        // Subtle metallic bolt-action pull & push for local or nearby listener
        if (distance === undefined || distance < 10) {
          const boltVol = vol * 0.22;
          this.playNoiseBurst(ctx, out, noise, now + 0.34, 0.055, boltVol, 'bandpass', 2800, 1900, 3.2);
          this.playTone(ctx, out, 'triangle', now + 0.35, 0.045, 1650, 1120, boltVol * 0.65, 0.002);
          this.playNoiseBurst(ctx, out, noise, now + 0.54, 0.05, boltVol, 'bandpass', 2400, 3200, 3.4);
          this.playTone(ctx, out, 'triangle', now + 0.55, 0.04, 1300, 1950, boltVol * 0.6, 0.002);
        }
        break;
      }

      case 'deagle': {
        // Sharp heavy hand-cannon bang
        this.playTone(ctx, out, 'triangle', now, 0.15, 230 * pitchJitter, 52, 0.62 * vol, 0.002);
        this.playNoiseBurst(ctx, out, noise, now, 0.2, 0.66 * vol, 'bandpass', 2100 * pitchJitter, 520, 0.9, 28);
        this.playNoiseBurst(ctx, out, noise, now, 0.07, 0.42 * vol, 'highpass', 3100, 1500, 0.8, 12);
        this.playTone(ctx, out, 'sine', now + 0.005, 0.08, 1180 * pitchJitter, 640, 0.14 * vol, 0.002);
        break;
      }

      case 'usp': {
        // Crisp quiet suppressed pop (USP-S)
        this.playTone(ctx, out, 'sine', now, 0.055, 165 * pitchJitter, 78, 0.2 * vol, 0.002);
        this.playNoiseBurst(ctx, out, noise, now, 0.055, 0.28 * vol, 'bandpass', 2900 * pitchJitter, 1450, 1.6, 4);
        this.playTone(ctx, out, 'triangle', now + 0.008, 0.02, 2100 * pitchJitter, 1200, 0.08 * vol, 0.001);
        break;
      }

      case 'knife': {
        // Metallic air slash swish
        this.playNoiseBurst(ctx, out, noise, now, 0.14, 0.24 * vol, 'bandpass', 3200 * pitchJitter, 820, 2.2);
        this.playTone(ctx, out, 'sine', now + 0.015, 0.09, 2400 * pitchJitter, 1400, 0.06 * vol, 0.005);
        break;
      }
    }
  }

  playReload(weaponId: WeaponId): void {
    const reloadDur = WEAPONS[weaponId]?.reloadTimeSec ?? 0;
    if (reloadDur <= 0) {
      return;
    }
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out, noise } = env;
    const now = ctx.currentTime;

    const isHeavy = weaponId === 'awp' || weaponId === 'ak47' || weaponId === 'nova' || weaponId === 'xm1014';

    // 1. Mag latch release + mag slide out (scaled to weapon reloadTimeSec)
    const tLatch = now + Math.min(0.12, reloadDur * 0.04);
    const tOut = now + Math.min(0.24, reloadDur * 0.1);
    this.playTone(ctx, out, 'triangle', tLatch, 0.035, 1600, 900, 0.14, 0.002);
    this.playNoiseBurst(ctx, out, noise, tOut, 0.09, 0.12, 'bandpass', 2200, 1100, 2.4);

    // 2. Mag tap insert — aligned cleanly with viewmodel magTap peak (p ≈ 0.56)
    const tIn = now + reloadDur * 0.56;
    this.playTone(ctx, out, 'triangle', tIn, 0.05, isHeavy ? 520 : 760, 240, 0.22, 0.002);
    this.playNoiseBurst(ctx, out, noise, tIn, 0.06, 0.16, 'bandpass', 1800, 900, 2.0);

    // 3. Bolt / slide rack clack (~0.80 of reload duration, finishes cleanly before ready)
    const tRack = now + Math.min(Math.max(reloadDur * 0.72, reloadDur - 0.18), reloadDur * 0.8);
    this.playNoiseBurst(ctx, out, noise, tRack, 0.065, 0.18, 'bandpass', 2700, 1800, 3.0);
    this.playTone(ctx, out, 'square', tRack + 0.06, 0.04, isHeavy ? 1150 : 1650, 720, 0.13, 0.002);
  }

  playDryFire(): void {
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out, noise } = env;
    const now = ctx.currentTime;

    this.playTone(ctx, out, 'triangle', now, 0.024, 2400, 1100, 0.18, 0.001);
    this.playNoiseBurst(ctx, out, noise, now, 0.02, 0.14, 'highpass', 3000, 2000, 1.5);
  }

  playFootstep(distance?: number, pan?: number): void {
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out: masterOut, noise } = env;

    const vol = this.distanceAttenuation(distance, 4.5, 19);
    if (vol <= 0.01) return;

    const out = this.resolvePannedOutput(ctx, masterOut, pan);
    const now = ctx.currentTime;
    const jitter = 0.88 + Math.random() * 0.24;
    this.playTone(ctx, out, 'sine', now, 0.055, 105 * jitter, 46, 0.14 * vol, 0.003);
    this.playNoiseBurst(ctx, out, noise, now, 0.06, 0.12 * vol, 'bandpass', 950 * jitter, 420, 1.2);
  }

  playHitmarker(headshot: boolean): void {
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out, noise } = env;
    const now = ctx.currentTime;

    if (headshot) {
      // Unmistakable CS metallic "dink!" helmet ping
      this.playTone(ctx, out, 'triangle', now, 0.17, 2720, 2460, 0.32, 0.001);
      this.playTone(ctx, out, 'sine', now, 0.19, 4180, 3890, 0.24, 0.001);
      this.playTone(ctx, out, 'sine', now, 0.09, 5900, 5200, 0.12, 0.001);
      this.playNoiseBurst(ctx, out, noise, now, 0.032, 0.26, 'highpass', 3400, 2400, 1.2);
    } else {
      // Crisp body hit tick
      this.playTone(ctx, out, 'triangle', now, 0.042, 1320, 680, 0.24, 0.001);
      this.playNoiseBurst(ctx, out, noise, now, 0.026, 0.18, 'bandpass', 2400, 1300, 1.6);
    }
  }

  playKill(headshot = false): void {
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out } = env;
    const now = ctx.currentTime;

    const base = headshot ? 987.77 : 783.99; // B5 or G5
    const second = headshot ? 1479.98 : 1174.66; // F#6 or D6
    this.playTone(ctx, out, 'sine', now, 0.11, base, base * 1.01, 0.14, 0.004);
    this.playTone(ctx, out, 'sine', now + 0.065, 0.18, second, second, 0.16, 0.005);
  }

  playHurt(): void {
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out, noise } = env;
    const now = ctx.currentTime;

    this.playTone(ctx, out, 'sine', now, 0.14, 150, 44, 0.42, 0.003);
    this.playNoiseBurst(ctx, out, noise, now, 0.1, 0.24, 'lowpass', 720, 180, 0.8);
  }

  playGrenadeThrow(): void {
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out, noise } = env;
    const now = ctx.currentTime;

    // Arm whoosh + faint pin/lever clink
    this.playNoiseBurst(ctx, out, noise, now, 0.14, 0.22, 'bandpass', 520, 1650, 1.4);
    this.playTone(ctx, out, 'sine', now + 0.02, 0.05, 2900, 2200, 0.07, 0.002);
  }

  playGrenadeBounce(distance?: number, pan?: number): void {
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out: masterOut, noise } = env;

    const vol = this.distanceAttenuation(distance, 6, 26);
    if (vol <= 0.008) return;

    const out = this.resolvePannedOutput(ctx, masterOut, pan);
    const now = ctx.currentTime;
    const jitter = 0.92 + Math.random() * 0.16;
    this.playTone(ctx, out, 'triangle', now, 0.065, 980 * jitter, 760 * jitter, 0.2 * vol, 0.001);
    this.playTone(ctx, out, 'sine', now, 0.08, 1920 * jitter, 1580 * jitter, 0.14 * vol, 0.001);
    this.playNoiseBurst(ctx, out, noise, now, 0.03, 0.15 * vol, 'bandpass', 2200, 1200, 2.0);
  }

  playExplosion(distance?: number, pan?: number): void {
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out: masterOut, noise } = env;

    const vol = this.distanceAttenuation(distance, 16, 75);
    if (vol <= 0.008) return;

    const out = this.resolvePannedOutput(ctx, masterOut, pan);
    const now = ctx.currentTime;
    // Deep filtered sub-bass rumble
    this.playTone(ctx, out, 'sine', now, 0.9, 105, 22, 0.88 * vol, 0.004);
    this.playTone(ctx, out, 'sawtooth', now, 0.42, 74, 26, 0.36 * vol, 0.004);
    // Initial shock crack + booming lowpass blast roar
    this.playNoiseBurst(ctx, out, noise, now, 0.12, 0.72 * vol, 'highpass', 1800, 600, 0.7, 30);
    this.playNoiseBurst(ctx, out, noise, now, 0.95, 0.84 * vol, 'lowpass', 2400, 140, 0.9, 28);
    // Debris crackle tail
    this.playNoiseBurst(ctx, out, noise, now + 0.14, 0.55, 0.25 * vol, 'bandpass', 1400, 380, 1.3);
  }

  playFlashbang(blindIntensity: number, distance?: number, pan?: number): void {
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out, noise } = env;

    const clampedBlind = clamp(blindIntensity, 0, 1);
    const popVol = Math.max(
      this.distanceAttenuation(distance, 12, 55),
      clampedBlind * 0.9,
    );
    if (popVol <= 0.008 && clampedBlind <= 0.02) return;

    const now = ctx.currentTime;

    // Sharp concussive flashbang pop (panned spatially; tinnitus stays centered)
    if (popVol > 0.008) {
      const popOut = this.resolvePannedOutput(ctx, out, pan);
      this.playTone(ctx, popOut, 'triangle', now, 0.12, 260, 65, 0.52 * popVol, 0.001);
      this.playNoiseBurst(ctx, popOut, noise, now, 0.18, 0.68 * popVol, 'bandpass', 3200, 620, 0.85, 22);
      this.playNoiseBurst(ctx, popOut, noise, now, 0.06, 0.48 * popVol, 'highpass', 4000, 2200, 0.8, 12);
    }

    // Fading high-pitched tinnitus ring proportional to blindIntensity
    if (clampedBlind > 0.05) {
      this.stopActiveTinnitus(now);

      const duration = 0.9 + clampedBlind * 2.4;
      const ringGain = ctx.createGain();
      const peak = 0.04 + clampedBlind * 0.17;
      ringGain.gain.setValueAtTime(0.0001, now);
      ringGain.gain.linearRampToValueAtTime(peak, now + 0.04);
      ringGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      ringGain.connect(out);

      const osc1 = ctx.createOscillator();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(3680, now);
      osc1.frequency.linearRampToValueAtTime(3520, now + duration);

      const osc2 = ctx.createOscillator();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(5520, now);
      osc2.frequency.linearRampToValueAtTime(5300, now + duration);

      const harmonicGain = ctx.createGain();
      harmonicGain.gain.value = 0.25;

      osc1.connect(ringGain);
      osc2.connect(harmonicGain);
      harmonicGain.connect(ringGain);

      osc1.start(now);
      osc2.start(now);
      osc1.stop(now + duration + 0.05);
      osc2.stop(now + duration + 0.05);

      this.activeTinnitusGain = ringGain;
      this.activeTinnitusOscs = [osc1, osc2];
    }
  }

  private stopActiveTinnitus(now: number): void {
    if (this.activeTinnitusGain) {
      try {
        this.activeTinnitusGain.gain.cancelScheduledValues(now);
        this.activeTinnitusGain.gain.setTargetAtTime(0.0001, now, 0.03);
      } catch {
        // Ignore already finished nodes
      }
      this.activeTinnitusGain = null;
    }
    for (const osc of this.activeTinnitusOscs) {
      try {
        osc.stop(now + 0.08);
      } catch {
        // Ignore already stopped oscillators
      }
    }
    this.activeTinnitusOscs = [];
  }

  playScopeToggle(): void {
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out } = env;
    const now = ctx.currentTime;

    this.playTone(ctx, out, 'sine', now, 0.028, 1850, 2600, 0.14, 0.001);
    this.playTone(ctx, out, 'triangle', now + 0.018, 0.025, 2950, 2200, 0.1, 0.001);
  }

  playSmokeDeploy(distance?: number, pan?: number): void {
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out: masterOut, noise } = env;

    const vol = this.distanceAttenuation(distance, 12, 46);
    if (vol <= 0.008) return;

    const out = this.resolvePannedOutput(ctx, masterOut, pan);
    const now = ctx.currentTime;
    // Initial pressurized canister pop + sustained hissing gas plume
    this.playTone(ctx, out, 'triangle', now, 0.07, 290, 88, 0.3 * vol, 0.002);
    this.playNoiseBurst(ctx, out, noise, now, 0.12, 0.34 * vol, 'bandpass', 2600, 1400, 1.4);
    this.playNoiseBurst(ctx, out, noise, now + 0.04, 1.35, 0.28 * vol, 'bandpass', 3200, 1150, 1.15);
    this.playNoiseBurst(ctx, out, noise, now + 0.08, 1.15, 0.18 * vol, 'highpass', 3800, 2100, 0.8);
  }

  playC4Beep(distance?: number, urgency = 0, pan?: number): void {
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out: masterOut } = env;

    const clampedUrgency = clamp(urgency, 0, 1);
    const vol = this.distanceAttenuation(distance, 14, 55);
    if (vol <= 0.008) return;

    const out = this.resolvePannedOutput(ctx, masterOut, pan);
    const now = ctx.currentTime;
    const freq = 2820 + clampedUrgency * 360;
    const dur = 0.082 - clampedUrgency * 0.022;
    this.playTone(ctx, out, 'sine', now, dur, freq, freq, 0.24 * vol, 0.002);
    this.playTone(ctx, out, 'square', now, dur * 0.85, freq, freq, 0.06 * vol, 0.002);
    this.playTone(ctx, out, 'sine', now, dur * 0.7, freq * 2, freq * 2, 0.05 * vol, 0.002);
  }

  /** Short crisp keypad tap cue when starting to hold E to plant C4. */
  playC4PlantStart(): void {
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out } = env;
    const now = ctx.currentTime;

    this.playTone(ctx, out, 'triangle', now, 0.036, 1620, 1620, 0.13, 0.002);
    this.playTone(ctx, out, 'triangle', now + 0.048, 0.04, 1980, 1980, 0.14, 0.002);
  }

  playC4Plant(): void {
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out } = env;
    const now = ctx.currentTime;

    // Rapid keypad entry tones + armed confirmation chirp
    const notes = [1520, 1780, 2040, 2480];
    for (let i = 0; i < notes.length; i++) {
      this.playTone(ctx, out, 'triangle', now + i * 0.055, 0.045, notes[i], notes[i], 0.14, 0.002);
    }
    this.playTone(ctx, out, 'sine', now + 0.25, 0.14, 2880, 2880, 0.22, 0.003);
  }

  /** Short metallic latch/snip click when starting to hold E to defuse C4. */
  playC4DefuseStart(): void {
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out, noise } = env;
    const now = ctx.currentTime;

    this.playNoiseBurst(ctx, out, noise, now, 0.028, 0.18, 'highpass', 3100, 1950, 1.9);
    this.playTone(ctx, out, 'triangle', now + 0.01, 0.045, 2150, 1380, 0.15, 0.001);
  }

  playC4Defuse(): void {
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out, noise } = env;
    const now = ctx.currentTime;

    // Wire snip click + calm reassuring ascending disarm confirmation
    this.playNoiseBurst(ctx, out, noise, now, 0.035, 0.2, 'highpass', 3200, 1900, 1.8);
    this.playTone(ctx, out, 'sine', now + 0.045, 0.14, 659.25, 659.25, 0.18, 0.004); // E5
    this.playTone(ctx, out, 'sine', now + 0.13, 0.16, 880.0, 880.0, 0.2, 0.004); // A5
    this.playTone(ctx, out, 'sine', now + 0.22, 0.28, 1318.5, 1318.5, 0.22, 0.005); // E6
  }

  playC4Explode(distance?: number, pan?: number): void {
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out: masterOut, noise } = env;

    const vol = this.distanceAttenuation(distance, 26, 120);
    if (vol <= 0.008) return;

    const out = this.resolvePannedOutput(ctx, masterOut, pan);
    const now = ctx.currentTime;
    // Massive earth-shaking C4 blast: sub-bass tremor + colossal shockwave + rubble tail
    this.playTone(ctx, out, 'sine', now, 1.75, 88, 18, 0.95 * vol, 0.004);
    this.playTone(ctx, out, 'sawtooth', now, 0.85, 66, 22, 0.45 * vol, 0.004);
    this.playNoiseBurst(ctx, out, noise, now, 0.18, 0.88 * vol, 'highpass', 1600, 420, 0.65, 38);
    this.playNoiseBurst(ctx, out, noise, now, 1.7, 0.92 * vol, 'lowpass', 2800, 95, 0.85, 35);
    this.playNoiseBurst(ctx, out, noise, now + 0.25, 1.25, 0.34 * vol, 'bandpass', 1100, 260, 1.1, 14);
  }

  playMultiKill(streak: number): void {
    if (streak < 2) return;
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out } = env;
    const now = ctx.currentTime;

    const clamped = Math.min(5, Math.floor(streak));
    const chordMap: Record<number, number[]> = {
      2: [523.25, 783.99], // C5 -> G5 (Double Kill)
      3: [587.33, 739.99, 880.0], // D5 -> F#5 -> A5 (Triple Kill)
      4: [659.25, 830.61, 987.77, 1318.51], // E5 -> G#5 -> B5 -> E6 (Quad Kill)
      5: [698.46, 880.0, 1046.5, 1318.51, 1396.91], // F5 -> A5 -> C6 -> E6 -> F6 (ACE!)
    };

    const notes = chordMap[clamped] ?? chordMap[2];
    for (let i = 0; i < notes.length; i++) {
      const start = now + i * 0.068;
      const isLast = i === notes.length - 1;
      const dur = isLast ? 0.34 : 0.14;
      const gain = isLast ? 0.2 : 0.15;
      this.playTone(ctx, out, 'triangle', start, dur, notes[i], notes[i], gain, 0.005);
      this.playTone(ctx, out, 'sine', start, dur * 1.1, notes[i] * 2, notes[i] * 2, gain * 0.32, 0.006);
    }
  }

  playRadio(): void {
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out, noise } = env;
    const now = ctx.currentTime;

    // Walkie-talkie squelch static + short tactical two-pip chirp
    this.playNoiseBurst(ctx, out, noise, now, 0.055, 0.15, 'bandpass', 2400, 1700, 2.2);
    this.playTone(ctx, out, 'sine', now + 0.03, 0.045, 1480, 1480, 0.12, 0.002);
    this.playTone(ctx, out, 'sine', now + 0.085, 0.05, 1860, 1860, 0.13, 0.002);
  }

  playBuy(): void {
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out, noise } = env;
    const now = ctx.currentTime;

    // Crisp metallic gear click + cash/equip chime
    this.playNoiseBurst(ctx, out, noise, now, 0.04, 0.16, 'bandpass', 2800, 1600, 2.4);
    this.playTone(ctx, out, 'triangle', now + 0.015, 0.055, 1280, 960, 0.14, 0.002);
    this.playTone(ctx, out, 'sine', now + 0.055, 0.13, 1760, 2093, 0.16, 0.003);
  }

  playLevelUp(): void {
    const env = this.ensureReady();
    if (!env) return;
    const { ctx, out, noise } = env;
    const now = ctx.currentTime;

    // GunGame weapon tier promotion fanfare + metallic chamber click
    const notes = [523.25, 659.25, 783.99, 1046.5];
    for (let i = 0; i < notes.length; i++) {
      this.playTone(ctx, out, 'triangle', now + i * 0.055, i === 3 ? 0.24 : 0.1, notes[i], notes[i], 0.16, 0.003);
    }
    this.playNoiseBurst(ctx, out, noise, now + 0.18, 0.05, 0.14, 'bandpass', 2600, 1800, 2.6);
  }

  dispose(): void {
    if (this.ctx) {
      this.stopActiveTinnitus(this.ctx.currentTime);
      void this.ctx.close().catch(() => {});
      this.ctx = null;
      this.masterGain = null;
      this.compressor = null;
      this.noiseBuffer = null;
    }
  }
}
