import type { Vec3, WeaponId } from './types';

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private skiGain: GainNode | null = null;
  private skiFilter: BiquadFilterNode | null = null;
  private jetGain: GainNode | null = null;
  private jetOscGain: GainNode | null = null;

  private muted = false;

  /**
   * Must be called inside a user gesture (Play/Resume click) to satisfy browser autoplay rules.
   */
  unlock(): void {
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!this.ctx) {
      try {
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.muted ? 0 : 0.42;
        this.masterGain.connect(this.ctx.destination);
        this.noiseBuffer = this.createNoiseBuffer(this.ctx);
        this.setupContinuousLoops(this.ctx);
      } catch {
        this.ctx = null;
      }
    }

    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = ctx.sampleRate * 2;
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.06 * white) / 1.06;
      data[i] = last * 2.5 + white * 0.35;
    }
    return buffer;
  }

  private setupContinuousLoops(ctx: AudioContext): void {
    if (!this.masterGain || !this.noiseBuffer) return;

    // Ski wind hiss loop
    const skiSrc = ctx.createBufferSource();
    skiSrc.buffer = this.noiseBuffer;
    skiSrc.loop = true;

    this.skiFilter = ctx.createBiquadFilter();
    this.skiFilter.type = 'bandpass';
    this.skiFilter.frequency.value = 600;
    this.skiFilter.Q.value = 1.4;

    this.skiGain = ctx.createGain();
    this.skiGain.gain.value = 0;

    skiSrc.connect(this.skiFilter);
    this.skiFilter.connect(this.skiGain);
    this.skiGain.connect(this.masterGain);
    skiSrc.start();

    // Jetpack thruster loop (filtered noise + low thruster tone)
    const jetSrc = ctx.createBufferSource();
    jetSrc.buffer = this.noiseBuffer;
    jetSrc.loop = true;

    const jetFilter = ctx.createBiquadFilter();
    jetFilter.type = 'lowpass';
    jetFilter.frequency.value = 460;

    this.jetGain = ctx.createGain();
    this.jetGain.gain.value = 0;

    jetSrc.connect(jetFilter);
    jetFilter.connect(this.jetGain);
    this.jetGain.connect(this.masterGain);
    jetSrc.start();

    const jetOsc = ctx.createOscillator();
    jetOsc.type = 'sawtooth';
    jetOsc.frequency.value = 78;
    const oscFilter = ctx.createBiquadFilter();
    oscFilter.type = 'lowpass';
    oscFilter.frequency.value = 210;
    this.jetOscGain = ctx.createGain();
    this.jetOscGain.gain.value = 0;

    jetOsc.connect(oscFilter);
    oscFilter.connect(this.jetOscGain);
    this.jetOscGain.connect(this.masterGain);
    jetOsc.start();
  }

  isMuted(): boolean {
    return this.muted;
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.42, this.ctx.currentTime, 0.02);
    }
    return this.muted;
  }

  updateMovementLoops(skiing: boolean, jetting: boolean, speedMs: number, paused: boolean): void {
    if (!this.ctx || !this.skiGain || !this.skiFilter || !this.jetGain || !this.jetOscGain) {
      return;
    }
    const now = this.ctx.currentTime;
    const speedFactor = Math.max(0, Math.min(1, speedMs / 65));

    const targetSki = paused ? 0 : skiing ? 0.04 + speedFactor * 0.22 : speedFactor * 0.05;
    this.skiGain.gain.setTargetAtTime(targetSki, now, 0.05);
    this.skiFilter.frequency.setTargetAtTime(420 + speedFactor * 1650, now, 0.06);

    const targetJet = !paused && jetting ? 0.28 : 0;
    this.jetGain.gain.setTargetAtTime(targetJet, now, 0.04);
    this.jetOscGain.gain.setTargetAtTime(targetJet * 0.25, now, 0.04);
  }

  private distanceAttenuation(sourcePos: Vec3, listenerPos: Vec3, maxDist = 170): number {
    const d = Math.hypot(
      sourcePos.x - listenerPos.x,
      sourcePos.y - listenerPos.y,
      sourcePos.z - listenerPos.z
    );
    if (d >= maxDist) return 0;
    const norm = 1 - d / maxDist;
    return norm * norm;
  }

  playWeaponFire(weapon: WeaponId, pos: Vec3, listenerPos: Vec3, isLocal: boolean): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const atten = isLocal ? 1.0 : this.distanceAttenuation(pos, listenerPos, 150) * 0.55;
    if (atten <= 0.02) return;

    const now = this.ctx.currentTime;

    if (weapon === 'discus') {
      // Resonant Arc Discus energy thump + high-pitched disc whirr
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(340, now);
      osc.frequency.exponentialRampToValueAtTime(75, now + 0.16);
      gain.gain.setValueAtTime(0.42 * atten, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.23);

      const ring = this.ctx.createOscillator();
      const ringGain = this.ctx.createGain();
      ring.type = 'sine';
      ring.frequency.setValueAtTime(1180, now);
      ring.frequency.exponentialRampToValueAtTime(620, now + 0.18);
      ringGain.gain.setValueAtTime(0.16 * atten, now);
      ringGain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
      ring.connect(ringGain);
      ringGain.connect(this.masterGain);
      ring.start(now);
      ring.stop(now + 0.21);
    } else if (weapon === 'chaingun') {
      if (this.noiseBuffer) {
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        const filter = this.ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.value = 1450;
        filter.Q.value = 1.8;
        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(0.24 * atten, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
        src.connect(filter);
        filter.connect(gain);
        gain.connect(this.masterGain);
        src.start(now);
        src.stop(now + 0.06);
      }
    } else {
      // Grenade launcher hollow thonk
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(210, now);
      osc.frequency.exponentialRampToValueAtTime(58, now + 0.17);
      gain.gain.setValueAtTime(0.45 * atten, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.21);
    }
  }

  playExplosion(pos: Vec3, listenerPos: Vec3, heavy = false): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const atten = this.distanceAttenuation(pos, listenerPos, 210);
    if (atten <= 0.02) return;
    const now = this.ctx.currentTime;
    const dur = heavy ? 0.55 : 0.36;

    const osc = this.ctx.createOscillator();
    const oscGain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(heavy ? 110 : 140, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + dur);
    oscGain.gain.setValueAtTime((heavy ? 0.55 : 0.42) * atten, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(oscGain);
    oscGain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + dur + 0.02);

    if (this.noiseBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(950, now);
      filter.frequency.exponentialRampToValueAtTime(160, now + dur);
      const nGain = this.ctx.createGain();
      nGain.gain.setValueAtTime((heavy ? 0.48 : 0.34) * atten, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + dur);
      src.connect(filter);
      filter.connect(nGain);
      nGain.connect(this.masterGain);
      src.start(now);
      src.stop(now + dur + 0.02);
    }
  }

  playBounce(pos: Vec3, listenerPos: Vec3): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const atten = this.distanceAttenuation(pos, listenerPos, 90);
    if (atten <= 0.03) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(260, now + 0.08);
    gain.gain.setValueAtTime(0.2 * atten, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  playHitmarker(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(1550, now);
    osc.frequency.exponentialRampToValueAtTime(980, now + 0.05);
    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.065);
  }

  playAirshotChime(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const freqs = [880, 1318.5, 1760];
    freqs.forEach((f, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const t = now + idx * 0.055;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, t);
      gain.gain.setValueAtTime(0.24, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.42);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.45);
    });
  }

  playFlagCue(kind: 'grab' | 'capture' | 'return' | 'comms'): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const patterns: Record<typeof kind, number[]> = {
      grab: [523.25, 659.25],
      capture: [523.25, 659.25, 783.99, 1046.5],
      return: [659.25, 523.25],
      comms: [740, 880],
    };
    const notes = patterns[kind];
    notes.forEach((freq, i) => {
      if (!this.ctx || !this.masterGain) return;
      const t = now + i * 0.08;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = kind === 'comms' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.2, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.24);
    });
  }
}
