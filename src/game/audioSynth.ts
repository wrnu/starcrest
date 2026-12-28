/**
 * Starcrest v4 — Studio-Grade Deterministic Multi-Layer PCM Sound Bank (STARCREST-016)
 *
 * Synthesizes an in-memory bank of layered, micro-varied AudioBuffers (3–4 round-robin
 * variants per kinetic/combat sound) plus the stereo Mistfall Valley Alpine Canyon
 * Impulse Response (< 35ms build time, zero external network dependencies).
 */

export type SoundKey =
  | 'fire_discus'
  | 'discus_ready'
  | 'fire_chaingun'
  | 'fire_grenade'
  | 'weapon_switch_discus'
  | 'weapon_switch_chaingun'
  | 'weapon_switch_grenade'
  | 'dry_fire'
  | 'explode_discus'
  | 'explode_grenade'
  | 'impact_bullet_metal'
  | 'impact_bullet_rock'
  | 'impact_bullet_snow'
  | 'bounce_snow'
  | 'bounce_rock'
  | 'bounce_metal'
  | 'whiz_by'
  | 'jump_push'
  | 'ski_catch_bite'
  | 'land_snow'
  | 'land_rock'
  | 'land_metal'
  | 'footstep_snow'
  | 'footstep_rock'
  | 'footstep_metal'
  | 'jet_ignite'
  | 'jet_stop'
  | 'low_energy_pulse'
  | 'damage_hit'
  | 'death_flatline'
  | 'respawn_whoosh'
  | 'hitmarker'
  | 'kill_confirm'
  | 'skyshot_chime'
  | 'flag_grab_ally'
  | 'flag_grab_enemy'
  | 'flag_return'
  | 'flag_capture'
  | 'flag_drop'
  | 'comms_squelch'
  | 'countdown_tick'
  | 'ski_snow_loop'
  | 'ski_rock_loop'
  | 'ski_metal_loop'
  | 'wind_alpine_loop'
  | 'jet_loop'
  | 'chaingun_spin_loop'
  | 'repair_heal_loop'
  | 'proj_discus_loop'
  | 'proj_grenade_loop'
  | 'beacon_repair_loop'
  | 'beacon_flag_loop'
  | 'fire_laser'
  | 'fire_plasma'
  | 'fire_mortar'
  | 'explode_mortar'
  | 'explode_plasma'
  | 'pack_energy_surge'
  | 'pack_shield_activate'
  | 'pack_shield_hit'
  | 'pack_repair_loop'
  | 'weapon_switch_heavy'
  | 'blue_plate_chime'
  | 'elf_zap'
  | 'blaster_fire'
  | 'blaster_ricochet'
  | 'targeter_paint'
  | 'mine_throw'
  | 'mine_arm'
  | 'mine_disc_boom'
  | 'beacon_place'
  | 'deploy_place'
  | 'repair_kit'
  | 'drop_pickup'
  | 'crater_thud'
  | 'turret_link'
  | 'vehicle_spawn'
  | 'vehicle_board'
  | 'vehicle_eject'
  | 'vehicle_hover_loop'
  | 'outpost_capture'
  | 'sensor_jammer_on'
  | 'forcefield_pass'
  | 'missile_lock_warn'
  | 'music_menu_loop'
  | 'music_overtime_loop'
  | 'music_victory'
  | 'music_defeat';

export interface SoundBank {
  buffers: Map<SoundKey, AudioBuffer[]>;
  impulseResponse: AudioBuffer;
  buildTimeMs: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function softClip(x: number, drive = 1.6): number {
  return Math.tanh(x * drive) / Math.tanh(drive);
}

/** Simple 1-pole lowpass + highpass helpers for crisp offline PCM shaping. */
function makeLP(cutoffHz: number, sr: number): (x: number) => number {
  const alpha = 1 - Math.exp((-2 * Math.PI * clamp(cutoffHz, 20, sr * 0.45)) / sr);
  let y = 0;
  return (x: number) => {
    y += alpha * (x - y);
    return y;
  };
}

function makeBP(centerHz: number, q: number, sr: number): (x: number) => number {
  const w0 = (2 * Math.PI * clamp(centerHz, 40, sr * 0.45)) / sr;
  const sinW = Math.sin(w0);
  const cosW = Math.cos(w0);
  const alpha = sinW / (2 * Math.max(0.3, q));
  const b0 = alpha;
  const b2 = -alpha;
  const a0 = 1 + alpha;
  const a1 = -2 * cosW;
  const a2 = 1 - alpha;
  const nb0 = b0 / a0;
  const nb2 = b2 / a0;
  const na1 = a1 / a0;
  const na2 = a2 / a0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  return (x: number) => {
    const y = nb0 * x + nb2 * x2 - na1 * y1 - na2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    return y;
  };
}

function normalizePeak(data: Float32Array, targetPeak = 0.92): void {
  let maxAbs = 0;
  for (let i = 0; i < data.length; i++) {
    const a = Math.abs(data[i]);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs > 1e-5) {
    const scale = targetPeak / maxAbs;
    for (let i = 0; i < data.length; i++) {
      data[i] *= scale;
    }
  }
}

function crossfadeLoop(data: Float32Array, fadeSamples: number): void {
  const n = data.length;
  const f = Math.min(fadeSamples, Math.floor(n / 4));
  for (let i = 0; i < f; i++) {
    const t = i / f;
    const a = Math.cos(t * Math.PI * 0.5);
    const b = Math.sin(t * Math.PI * 0.5);
    const tailIdx = n - f + i;
    const blended = data[i] * b + data[tailIdx] * a;
    data[i] = blended;
    data[tailIdx] = data[tailIdx] * b + data[i] * a;
  }
}

function createMono(ctx: BaseAudioContext, durSec: number, fill: (out: Float32Array, sr: number) => void): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.max(64, Math.floor(durSec * sr));
  const buf = ctx.createBuffer(1, len, sr);
  fill(buf.getChannelData(0), sr);
  return buf;
}

function createStereo(
  ctx: BaseAudioContext,
  durSec: number,
  fill: (left: Float32Array, right: Float32Array, sr: number) => void
): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.max(64, Math.floor(durSec * sr));
  const buf = ctx.createBuffer(2, len, sr);
  fill(buf.getChannelData(0), buf.getChannelData(1), sr);
  return buf;
}

/**
 * Stereo 2.0s Mistfall Valley Alpine Canyon Impulse Response (v8):
 * Asymmetric left/right mountain-ridge early reflections (28ms, 59ms, 104ms, 178ms + diffuse
 * secondary canyon walls) and a smoothly damped cold-air stereo-decorrelated tail (5.2kHz -> 550Hz).
 */
function buildAlpineImpulseResponse(ctx: BaseAudioContext): AudioBuffer {
  const sr = ctx.sampleRate;
  const dur = 2.0;
  const len = Math.floor(sr * dur);
  const buf = ctx.createBuffer(2, len, sr);
  const left = buf.getChannelData(0);
  const right = buf.getChannelData(1);

  const rngL = mulberry32(10101);
  const rngR = mulberry32(20202);

  // Direct impulse floor (wet send handles dry/wet balance)
  left[0] = 0.0;
  right[0] = 0.0;

  // Asymmetric Mistfall Valley ridge early reflections (28ms, 59ms, 104ms, 178ms + diffuse far walls)
  const taps: Array<{ msL: number; msR: number; gL: number; gR: number; width: number }> = [
    { msL: 28, msR: 34, gL: 0.44, gR: 0.15, width: 14 },
    { msL: 64, msR: 59, gL: 0.16, gR: 0.40, width: 20 },
    { msL: 104, msR: 112, gL: 0.30, gR: 0.24, width: 28 },
    { msL: 185, msR: 178, gL: 0.20, gR: 0.27, width: 38 },
    { msL: 248, msR: 262, gL: 0.14, gR: 0.13, width: 48 },
  ];
  for (const tap of taps) {
    const startL = Math.floor((tap.msL / 1000) * sr);
    const startR = Math.floor((tap.msR / 1000) * sr);
    let smoothL = 0;
    let smoothR = 0;
    for (let k = 0; k < tap.width; k++) {
      const env = Math.sin(((k + 0.5) / tap.width) * Math.PI);
      smoothL = smoothL * 0.45 + (rngL() * 2 - 1) * 0.55;
      smoothR = smoothR * 0.45 + (rngR() * 2 - 1) * 0.55;
      if (startL + k < len) left[startL + k] += smoothL * tap.gL * env;
      if (startR + k < len) right[startR + k] += smoothR * tap.gR * env;
    }
  }

  // Exponentially decaying stereo-decorrelated cold-air tail with smooth 2-pole HF damping
  let pinkL0 = 0, pinkL1 = 0, pinkL2 = 0;
  let pinkR0 = 0, pinkR1 = 0, pinkR2 = 0;
  let lpL1 = 0, lpL2 = 0;
  let lpR1 = 0, lpR2 = 0;
  const preDelay = Math.floor(0.024 * sr);
  const fadeOutSamples = Math.floor(0.18 * sr);

  for (let i = preDelay; i < len; i++) {
    const t = (i - preDelay) / sr;
    const tailFade = i > len - fadeOutSamples ? Math.cos(((i - (len - fadeOutSamples)) / fadeOutSamples) * Math.PI * 0.5) : 1.0;
    const decay = Math.exp(-t / 0.54) * (1 - Math.exp(-t / 0.032)) * tailFade;
    const cutoff = 5200 * Math.pow(550 / 5200, Math.min(1, t / 1.8));
    const alpha = 1 - Math.exp((-2 * Math.PI * cutoff) / sr);

    const wL = rngL() * 2 - 1;
    pinkL0 = 0.997 * pinkL0 + wL * 0.029;
    pinkL1 = 0.985 * pinkL1 + wL * 0.032;
    pinkL2 = 0.950 * pinkL2 + wL * 0.048;
    const pL = (pinkL0 + pinkL1 + pinkL2 + wL * 0.11) * 0.56;
    lpL1 += alpha * (pL - lpL1);
    lpL2 += alpha * (lpL1 - lpL2);

    const wR = rngR() * 2 - 1;
    pinkR0 = 0.997 * pinkR0 + wR * 0.029;
    pinkR1 = 0.985 * pinkR1 + wR * 0.032;
    pinkR2 = 0.950 * pinkR2 + wR * 0.048;
    const pR = (pinkR0 + pinkR1 + pinkR2 + wR * 0.11) * 0.56;
    lpR1 += alpha * (pR - lpR1);
    lpR2 += alpha * (lpR1 - lpR2);

    left[i] += lpL2 * decay * 0.54;
    right[i] += lpR2 * decay * 0.54;
  }

  normalizePeak(left, 0.72);
  normalizePeak(right, 0.72);
  return buf;
}

function makeVariants(
  ctx: BaseAudioContext,
  count: number,
  durSec: number,
  seedBase: number,
  synth: (out: Float32Array, sr: number, rng: () => number, variant: number) => void
): AudioBuffer[] {
  const list: AudioBuffer[] = [];
  for (let v = 0; v < count; v++) {
    const rng = mulberry32(seedBase + v * 7919);
    list.push(
      createMono(ctx, durSec, (out, sr) => {
        synth(out, sr, rng, v);
      })
    );
  }
  return list;
}

export function buildSoundBank(ctx: BaseAudioContext): SoundBank {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const buffers = new Map<SoundKey, AudioBuffer[]>();

  // 1. Arc Discus launch (3 variants): sub-thump + FM plasma-coil zap + metallic ring + breech snap
  buffers.set(
    'fire_discus',
    makeVariants(ctx, 3, 0.34, 1101, (out, sr, rng, v) => {
      const pitchJit = 0.97 + v * 0.03;
      const bp = makeBP(2400 * pitchJit, 2.5, sr);
      let phaseSub = 0;
      let phaseCar = 0;
      let phaseMod = 0;
      let phaseRing = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const subF = (165 * Math.pow(42 / 165, Math.min(1, t / 0.17))) * pitchJit;
        phaseSub += (2 * Math.PI * subF) / sr;
        const sub = Math.sin(phaseSub) * Math.exp(-t * 14) * 0.85;

        const modF = (310 * Math.pow(0.65, t / 0.22)) * pitchJit;
        const carF = (920 * Math.pow(0.48, t / 0.24)) * pitchJit;
        phaseMod += (2 * Math.PI * modF) / sr;
        phaseCar += (2 * Math.PI * (carF + Math.sin(phaseMod) * 420 * Math.exp(-t * 11))) / sr;
        const fm = Math.sin(phaseCar) * Math.exp(-t * 11.5) * 0.52;

        phaseRing += (2 * Math.PI * 1840 * pitchJit) / sr;
        const ring = Math.sin(phaseRing) * Math.exp(-t * 18) * 0.22;

        const snap = bp((rng() * 2 - 1) * Math.exp(-t * 75)) * 1.4;
        out[i] = softClip(sub + fm + ring + snap, 1.45);
      }
      normalizePeak(out, 0.92);
    })
  );

  // Arc Discus magnetic capacitor ready chime
  buffers.set(
    'discus_ready',
    makeVariants(ctx, 1, 0.18, 1120, (out, sr) => {
      let p1 = 0;
      let p2 = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const env = Math.sin(Math.min(1, t / 0.012) * Math.PI * 0.5) * Math.exp(-t * 20);
        p1 += (2 * Math.PI * (1180 + t * 1400)) / sr;
        p2 += (2 * Math.PI * 2360) / sr;
        out[i] = (Math.sin(p1) * 0.7 + Math.sin(p2) * 0.3) * env * 0.5;
      }
      normalizePeak(out, 0.65);
    })
  );

  // 2. Chaingun ballistic fire (4 variants): tight transient snap + 180->65Hz body + 2.4kHz crack + 45ms brass ping
  buffers.set(
    'fire_chaingun',
    makeVariants(ctx, 4, 0.14, 1201, (out, sr, rng, v) => {
      const jit = 0.96 + v * 0.025;
      const bpCrack = makeBP(2400 * jit, 1.5, sr);
      const bpBody = makeBP(420 * jit, 1.2, sr);
      let phaseBody = 0;
      let phasePing = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const noise = rng() * 2 - 1;
        const transient = noise * Math.exp(-t * 140) * 1.3;
        const bodyF = (180 * Math.pow(65 / 180, Math.min(1, t / 0.045))) * jit;
        phaseBody += (2 * Math.PI * bodyF) / sr;
        const body = Math.sin(phaseBody) * Math.exp(-t * 48) * 0.72 + bpBody(noise * Math.exp(-t * 55)) * 0.55;
        const crack = bpCrack(noise * Math.exp(-t * 62)) * 1.15;

        let brass = 0;
        if (t > 0.045) {
          const tb = t - 0.045;
          phasePing += (2 * Math.PI * (5200 + v * 190)) / sr;
          brass = Math.sin(phasePing) * Math.exp(-tb * 42) * 0.11;
        }
        out[i] = softClip(transient + body + crack + brass, 2.2);
      }
      normalizePeak(out, 0.90);
    })
  );

  // 3. Grenade launcher hollow pneumatic thump + metallic drum click + puff (3 variants)
  buffers.set(
    'fire_grenade',
    makeVariants(ctx, 3, 0.30, 1301, (out, sr, rng, v) => {
      const jit = 0.97 + v * 0.03;
      const bpTube = makeBP(360 * jit, 2.4, sr);
      const bpPuff = makeBP(1100, 1.2, sr);
      let pThump = 0;
      let pClick = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const f = (230 * Math.pow(52 / 230, Math.min(1, t / 0.14))) * jit;
        pThump += (2 * Math.PI * f) / sr;
        const thump = Math.sin(pThump) * Math.exp(-t * 15) * 0.95;
        const tube = bpTube((rng() * 2 - 1) * Math.exp(-t * 28)) * 0.85;
        const puff = bpPuff((rng() * 2 - 1) * Math.exp(-t * 18)) * 0.38;
        pClick += (2 * Math.PI * 1950 * jit) / sr;
        const click = t < 0.03 ? Math.sin(pClick) * Math.exp(-t * 110) * 0.35 : 0;
        out[i] = softClip(thump + tube + puff + click, 1.5);
      }
      normalizePeak(out, 0.92);
    })
  );

  // Weapon switches & dry fire
  const switchSpecs: Array<[SoundKey, number, number]> = [
    ['weapon_switch_discus', 1380, 1410],
    ['weapon_switch_chaingun', 680, 1420],
    ['weapon_switch_grenade', 920, 1430],
  ];
  for (const [key, baseHz, seed] of switchSpecs) {
    buffers.set(
      key,
      makeVariants(ctx, 2, 0.14, seed, (out, sr, rng) => {
        const bp = makeBP(baseHz * 1.4, 3.0, sr);
        for (let i = 0; i < out.length; i++) {
          const t = i / sr;
          const c1 = Math.sin(2 * Math.PI * baseHz * t) * Math.exp(-t * 70) * 0.5;
          const c2 = t > 0.042 ? Math.sin(2 * Math.PI * (baseHz * 1.35) * (t - 0.042)) * Math.exp(-(t - 0.042) * 55) * 0.45 : 0;
          const slide = bp((rng() * 2 - 1) * Math.exp(-t * 32)) * 0.5;
          out[i] = softClip(c1 + c2 + slide, 1.2);
        }
        normalizePeak(out, 0.72);
      })
    );
  }

  buffers.set(
    'dry_fire',
    makeVariants(ctx, 1, 0.08, 1450, (out, sr, rng) => {
      const bp = makeBP(2800, 3.5, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        out[i] = (Math.sin(2 * Math.PI * 1900 * t) * 0.4 + bp(rng() * 2 - 1) * 0.8) * Math.exp(-t * 95);
      }
      normalizePeak(out, 0.75);
    })
  );

  // 4. Explosions: Arc Discus (plasma crack + 105->26Hz sub + ionized tail + scatter)
  buffers.set(
    'explode_discus',
    makeVariants(ctx, 3, 0.72, 2101, (out, sr, rng, v) => {
      const jit = 0.96 + v * 0.04;
      const lp = makeLP(1400, sr);
      const bpIon = makeBP(1950 * jit, 2.2, sr);
      let pSub = 0;
      let pIon = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const fSub = (105 * Math.pow(26 / 105, Math.min(1, t / 0.34))) * jit;
        pSub += (2 * Math.PI * fSub) / sr;
        const sub = Math.sin(pSub) * Math.exp(-t * 5.8) * 1.05;

        const crack = (rng() * 2 - 1) * Math.exp(-t * 52) * 1.2;
        const rumble = lp((rng() * 2 - 1) * Math.exp(-t * 4.5)) * 0.8;

        const fIon = (640 * Math.pow(0.32, t / 0.55)) * jit;
        pIon += (2 * Math.PI * fIon) / sr;
        const ion = (Math.sin(pIon) * 0.25 + bpIon(rng() * 2 - 1) * 0.55) * Math.exp(-t * 6.5);

        const sparkle = rng() > 0.992 ? (rng() * 2 - 1) * Math.exp(-t * 3.5) * 0.45 : 0;
        out[i] = softClip(sub + crack + rumble + ion + sparkle, 1.9);
      }
      normalizePeak(out, 0.95);
    })
  );

  // Grenade explosion (heavy 78->20Hz sub-boom + shockwave crack + 0.65s velvet shrapnel debris)
  buffers.set(
    'explode_grenade',
    makeVariants(ctx, 3, 0.95, 2201, (out, sr, rng, v) => {
      const jit = 0.95 + v * 0.05;
      const lpBoom = makeLP(620, sr);
      const bpDebris = makeBP(1450 * jit, 1.1, sr);
      let pSub = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const fSub = (78 * Math.pow(20 / 78, Math.min(1, t / 0.45))) * jit;
        pSub += (2 * Math.PI * fSub) / sr;
        const sub = Math.sin(pSub) * Math.exp(-t * 4.2) * 1.25;
        const shock = (rng() * 2 - 1) * Math.exp(-t * 40) * 1.35;
        const roar = lpBoom((rng() * 2 - 1) * Math.exp(-t * 3.1)) * 1.05;
        const velvet = rng() > 0.965 ? (rng() * 2 - 1) * 1.8 : 0;
        const debris = bpDebris(velvet + (rng() * 2 - 1) * 0.25) * Math.exp(-Math.max(0, t - 0.04) * 3.8) * 0.65;
        out[i] = softClip(sub + shock + roar + debris, 2.3);
      }
      normalizePeak(out, 0.96);
    })
  );

  // Bullet impacts (metal ricochet, rock chip, snow puff)
  buffers.set(
    'impact_bullet_metal',
    makeVariants(ctx, 3, 0.16, 2301, (out, sr, rng, v) => {
      const f = 1950 + v * 340;
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const ping = Math.sin(2 * Math.PI * (f - t * 2400) * t) * Math.exp(-t * 28) * 0.7;
        const clink = (rng() * 2 - 1) * Math.exp(-t * 95) * 0.6;
        out[i] = softClip(ping + clink, 1.5);
      }
      normalizePeak(out, 0.84);
    })
  );
  buffers.set(
    'impact_bullet_rock',
    makeVariants(ctx, 3, 0.14, 2321, (out, sr, rng, v) => {
      const bp = makeBP(1200 + v * 220, 1.6, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        out[i] = softClip(bp((rng() * 2 - 1) * Math.exp(-t * 48)) * 1.5, 1.6);
      }
      normalizePeak(out, 0.82);
    })
  );
  buffers.set(
    'impact_bullet_snow',
    makeVariants(ctx, 3, 0.14, 2341, (out, sr, rng) => {
      const lp = makeLP(850, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        out[i] = lp((rng() * 2 - 1) * Math.exp(-t * 32)) * 1.4;
      }
      normalizePeak(out, 0.78);
    })
  );

  // Grenade bounces by surface (3 variants each)
  buffers.set(
    'bounce_metal',
    makeVariants(ctx, 3, 0.22, 2401, (out, sr, rng, v) => {
      const f1 = 680 + v * 85;
      const f2 = f1 * 1.63;
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const m = (Math.sin(2 * Math.PI * f1 * t) * 0.65 + Math.sin(2 * Math.PI * f2 * t) * 0.35) * Math.exp(-t * 16);
        const hit = (rng() * 2 - 1) * Math.exp(-t * 95) * 0.35;
        out[i] = softClip(m + hit, 1.4);
      }
      normalizePeak(out, 0.85);
    })
  );
  buffers.set(
    'bounce_rock',
    makeVariants(ctx, 3, 0.14, 2421, (out, sr, rng, v) => {
      const bp = makeBP(840 + v * 120, 2.8, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const clack = bp((rng() * 2 - 1) * Math.exp(-t * 55)) * 1.5 + Math.sin(2 * Math.PI * (340 + v * 40) * t) * Math.exp(-t * 42) * 0.45;
        out[i] = softClip(clack, 1.4);
      }
      normalizePeak(out, 0.82);
    })
  );
  buffers.set(
    'bounce_snow',
    makeVariants(ctx, 3, 0.15, 2441, (out, sr, rng, v) => {
      const lp = makeLP(480 + v * 60, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const thud = Math.sin(2 * Math.PI * (140 - t * 240) * t) * Math.exp(-t * 28) * 0.7;
        const cr = lp((rng() * 2 - 1) * Math.exp(-t * 30)) * 0.9;
        out[i] = thud + cr;
      }
      normalizePeak(out, 0.78);
    })
  );

  // Close-pass projectile whiz-by (2 variants, 2200->380Hz swept bandpass, 0.24s)
  buffers.set(
    'whiz_by',
    makeVariants(ctx, 2, 0.24, 2501, (out, sr, rng, v) => {
      let lp = 0;
      let prev = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const u = t / 0.24;
        const env = Math.sin(u * Math.PI);
        const f = (2200 + v * 250) * Math.pow(380 / 2200, u);
        const a = 1 - Math.exp((-2 * Math.PI * f) / sr);
        const n = rng() * 2 - 1;
        lp += a * (n - lp);
        const hp = lp - prev * 0.88;
        prev = lp;
        const tone = Math.sin(2 * Math.PI * (f * 0.45) * t) * 0.18;
        out[i] = (hp * 2.2 + tone) * env * env;
      }
      normalizePeak(out, 0.88);
    })
  );

  // 5. Movement & Foley (jump, ski catch edge-bite, landings, footsteps, jetpack, vitals)
  buffers.set(
    'jump_push',
    makeVariants(ctx, 2, 0.14, 3101, (out, sr, rng) => {
      const bp = makeBP(520, 1.4, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const lift = Math.sin(2 * Math.PI * (120 + t * 420) * t) * Math.exp(-t * 24) * 0.55;
        const push = bp((rng() * 2 - 1) * Math.exp(-t * 30)) * 0.9;
        out[i] = lift + push;
      }
      normalizePeak(out, 0.78);
    })
  );

  buffers.set(
    'ski_catch_bite',
    makeVariants(ctx, 3, 0.16, 3121, (out, sr, rng, v) => {
      const bp = makeBP(1850 + v * 260, 1.9, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const edge = bp((rng() * 2 - 1) * Math.exp(-t * 22)) * 1.4;
        const shing = Math.sin(2 * Math.PI * (2400 - t * 4200) * t) * Math.exp(-t * 32) * 0.24;
        out[i] = softClip(edge + shing, 1.3);
      }
      normalizePeak(out, 0.82);
    })
  );

  buffers.set(
    'land_snow',
    makeVariants(ctx, 3, 0.24, 3201, (out, sr, rng) => {
      const lp = makeLP(720, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const thump = Math.sin(2 * Math.PI * (95 * Math.pow(0.45, t / 0.16)) * t) * Math.exp(-t * 16) * 0.8;
        const crunch = lp((rng() * 2 - 1) * Math.exp(-t * 14)) * 0.95;
        out[i] = softClip(thump + crunch, 1.4);
      }
      normalizePeak(out, 0.88);
    })
  );
  buffers.set(
    'land_rock',
    makeVariants(ctx, 3, 0.22, 3221, (out, sr, rng) => {
      const bp = makeBP(620, 1.5, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const thump = Math.sin(2 * Math.PI * (125 * Math.pow(0.4, t / 0.14)) * t) * Math.exp(-t * 20) * 0.85;
        const grit = bp((rng() * 2 - 1) * Math.exp(-t * 24)) * 1.1;
        out[i] = softClip(thump + grit, 1.5);
      }
      normalizePeak(out, 0.88);
    })
  );
  buffers.set(
    'land_metal',
    makeVariants(ctx, 3, 0.26, 3241, (out, sr, rng, v) => {
      const f = 310 + v * 35;
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const clang = (Math.sin(2 * Math.PI * f * t) * 0.6 + Math.sin(2 * Math.PI * (f * 2.17) * t) * 0.35) * Math.exp(-t * 13);
        const boot = (rng() * 2 - 1) * Math.exp(-t * 50) * 0.6;
        out[i] = softClip(clang + boot, 1.6);
      }
      normalizePeak(out, 0.90);
    })
  );

  // Footsteps (3 variants each)
  buffers.set(
    'footstep_snow',
    makeVariants(ctx, 3, 0.13, 3301, (out, sr, rng) => {
      const bp = makeBP(950, 0.9, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const env = Math.sin(Math.min(1, t / 0.025) * Math.PI * 0.5) * Math.exp(-t * 26);
        out[i] = bp(rng() * 2 - 1) * env * 1.5;
      }
      normalizePeak(out, 0.72);
    })
  );
  buffers.set(
    'footstep_rock',
    makeVariants(ctx, 3, 0.10, 3321, (out, sr, rng) => {
      const bp = makeBP(1150, 1.8, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        out[i] = (bp(rng() * 2 - 1) * 1.2 + Math.sin(2 * Math.PI * 190 * t) * 0.3) * Math.exp(-t * 42);
      }
      normalizePeak(out, 0.72);
    })
  );
  buffers.set(
    'footstep_metal',
    makeVariants(ctx, 3, 0.13, 3341, (out, sr, rng, v) => {
      const f = 430 + v * 50;
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        out[i] = (Math.sin(2 * Math.PI * f * t) * 0.5 + (rng() * 2 - 1) * 0.35) * Math.exp(-t * 34);
      }
      normalizePeak(out, 0.74);
    })
  );

  // Jetpack ignite / stop / low-energy pulse
  buffers.set(
    'jet_ignite',
    makeVariants(ctx, 2, 0.24, 3401, (out, sr, rng) => {
      const lp = makeLP(680, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const whoomph = Math.sin(2 * Math.PI * (140 - t * 280) * t) * Math.exp(-t * 12) * 0.65;
        const burst = lp((rng() * 2 - 1) * Math.exp(-t * 10)) * 1.1;
        out[i] = softClip(whoomph + burst, 1.5);
      }
      normalizePeak(out, 0.85);
    })
  );
  buffers.set(
    'jet_stop',
    makeVariants(ctx, 1, 0.16, 3415, (out, sr, rng) => {
      const bp = makeBP(1600, 1.4, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        out[i] = bp(rng() * 2 - 1) * Math.exp(-t * 22);
      }
      normalizePeak(out, 0.65);
    })
  );
  buffers.set(
    'low_energy_pulse',
    makeVariants(ctx, 1, 0.10, 3425, (out, sr) => {
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const env = Math.sin(Math.min(1, t / 0.008) * Math.PI * 0.5) * Math.exp(-t * 28);
        out[i] = Math.sin(2 * Math.PI * 1080 * t) * env;
      }
      normalizePeak(out, 0.55);
    })
  );

  // Damage hit, death, respawn
  buffers.set(
    'damage_hit',
    makeVariants(ctx, 3, 0.22, 3501, (out, sr, rng) => {
      const lp = makeLP(460, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const thud = Math.sin(2 * Math.PI * (115 * Math.pow(0.4, t / 0.18)) * t) * Math.exp(-t * 16) * 0.9;
        const crunch = lp((rng() * 2 - 1) * Math.exp(-t * 22)) * 0.9;
        out[i] = softClip(thud + crunch, 1.9);
      }
      normalizePeak(out, 0.92);
    })
  );
  buffers.set(
    'death_flatline',
    makeVariants(ctx, 1, 0.65, 3520, (out, sr, rng) => {
      const lp = makeLP(380, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const tone = Math.sin(2 * Math.PI * (340 * Math.pow(0.42, t / 0.6)) * t) * Math.exp(-t * 3.2) * 0.55;
        const staticDrop = lp(rng() * 2 - 1) * Math.exp(-t * 5) * 0.5;
        out[i] = tone + staticDrop;
      }
      normalizePeak(out, 0.85);
    })
  );
  buffers.set(
    'respawn_whoosh',
    makeVariants(ctx, 1, 0.42, 3530, (out, sr, rng) => {
      const bp = makeBP(980, 1.6, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const rise = Math.sin(2 * Math.PI * (240 + t * 920) * t) * Math.sin((t / 0.42) * Math.PI) * 0.45;
        const air = bp(rng() * 2 - 1) * Math.sin((t / 0.42) * Math.PI) * 0.65;
        out[i] = rise + air;
      }
      normalizePeak(out, 0.78);
    })
  );

  // 6. Combat & CTF UI cues (v8 polished harmonics & crisp attack envelopes)
  buffers.set(
    'hitmarker',
    makeVariants(ctx, 2, 0.07, 4101, (out, sr, rng, v) => {
      const f = 1820 + v * 150;
      const bp = makeBP(3900 + v * 260, 2.6, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const atk = Math.sin(Math.min(1, t / 0.0018) * Math.PI * 0.5);
        const body =
          (Math.sin(2 * Math.PI * f * t) * 0.62 +
            Math.sin(2 * Math.PI * (f * 2.02) * t) * 0.24) *
          Math.exp(-t * 76);
        const snap = bp(rng() * 2 - 1) * Math.exp(-t * 115) * 0.72;
        out[i] = softClip((body + snap) * atk, 1.35);
      }
      normalizePeak(out, 0.86);
    })
  );

  buffers.set(
    'kill_confirm',
    makeVariants(ctx, 1, 0.24, 4120, (out, sr) => {
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const atk1 = Math.sin(Math.min(1, t / 0.003) * Math.PI * 0.5);
        const s1 =
          (Math.sin(2 * Math.PI * 1318.51 * t) * 0.68 +
            Math.sin(2 * Math.PI * 2637.02 * t) * 0.24) *
          atk1 *
          Math.exp(-t * 38);
        let s2 = 0;
        if (t > 0.052) {
          const dt = t - 0.052;
          const atk2 = Math.sin(Math.min(1, dt / 0.004) * Math.PI * 0.5);
          s2 =
            (Math.sin(2 * Math.PI * 1975.53 * dt) * 0.70 +
              Math.sin(2 * Math.PI * 2637.02 * dt) * 0.34 +
              Math.sin(2 * Math.PI * 3951.07 * dt) * 0.16) *
            atk2 *
            Math.exp(-dt * 16.5);
        }
        out[i] = softClip(s1 + s2, 1.25);
      }
      normalizePeak(out, 0.90);
    })
  );

  // Skyshot: shimmering 4-note A5-C#6-E6-A6 chord + detuned crystalline overtone + warm sub-boom
  buffers.set(
    'skyshot_chime',
    makeVariants(ctx, 1, 0.88, 4130, (out, sr) => {
      const notes = [880, 1108.73, 1318.51, 1760];
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const subAtk = Math.sin(Math.min(1, t / 0.004) * Math.PI * 0.5);
        let sample =
          Math.sin(2 * Math.PI * (112 * Math.pow(0.48, t / 0.28)) * t) *
          subAtk *
          Math.exp(-t * 8.5) *
          0.44;
        for (let n = 0; n < notes.length; n++) {
          const dt = t - n * 0.044;
          if (dt >= 0) {
            const env = Math.sin(Math.min(1, dt / 0.006) * Math.PI * 0.5) * Math.exp(-dt * 3.9);
            const shimmer = 0.92 + 0.08 * Math.sin(2 * Math.PI * (6.2 + n * 1.1) * dt);
            sample +=
              (Math.sin(2 * Math.PI * notes[n] * dt) * 0.56 +
                Math.sin(2 * Math.PI * notes[n] * 2.0 * dt) * 0.22 +
                Math.sin(2 * Math.PI * notes[n] * 3.004 * dt) * 0.10) *
              shimmer *
              env *
              0.36;
          }
        }
        out[i] = softClip(sample, 1.22);
      }
      normalizePeak(out, 0.92);
    })
  );

  // Brass/chime CTF cues with warm sub-anchor, fifth/octave shimmer & crisp attack envelopes
  const makeChordCue = (
    freqs: number[],
    step: number,
    dur: number,
    seed: number,
    urgent = false,
    radiant = false
  ): AudioBuffer[] =>
    makeVariants(ctx, 1, dur, seed, (out, sr) => {
      const root = freqs[0] * 0.5;
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        let s =
          Math.sin(2 * Math.PI * root * t) *
          Math.sin(Math.min(1, t / 0.008) * Math.PI * 0.5) *
          Math.exp(-t * (urgent ? 5.2 : 3.6)) *
          (radiant ? 0.26 : 0.18);
        for (let n = 0; n < freqs.length; n++) {
          const dt = t - n * step;
          if (dt >= 0) {
            const f = freqs[n];
            const decayRate = urgent ? 6.2 : radiant ? 3.8 : 4.6;
            const env = Math.sin(Math.min(1, dt / 0.007) * Math.PI * 0.5) * Math.exp(-dt * decayRate);
            const detune = urgent ? 1.006 : 1.0025;
            const brass =
              Math.sin(2 * Math.PI * f * dt) * 0.56 +
              Math.sin(2 * Math.PI * (f * detune) * dt) * 0.18 +
              Math.sin(2 * Math.PI * f * 2 * dt) * (urgent ? 0.34 : 0.24) +
              Math.sin(2 * Math.PI * f * 3 * dt) * (urgent ? 0.18 : 0.10);
            const bell = radiant ? Math.sin(2 * Math.PI * f * 4 * dt) * Math.exp(-dt * 12) * 0.12 : 0;
            s += (brass + bell) * env * 0.40;
          }
        }
        out[i] = softClip(s, 1.28);
      }
      normalizePeak(out, 0.89);
    });

  buffers.set('flag_grab_ally', makeChordCue([523.25, 659.25, 783.99], 0.06, 0.54, 4201, false, true));
  buffers.set('flag_grab_enemy', makeChordCue([440, 415.3, 311.13], 0.075, 0.58, 4211, true, false));
  buffers.set('flag_return', makeChordCue([659.25, 783.99, 523.25], 0.06, 0.44, 4221, false, true));
  buffers.set('flag_capture', makeChordCue([523.25, 659.25, 783.99, 1046.5, 1174.66], 0.068, 0.90, 4231, false, true));
  buffers.set('flag_drop', makeChordCue([493.88, 392.0], 0.068, 0.38, 4241, false, false));

  buffers.set(
    'comms_squelch',
    makeVariants(ctx, 1, 0.18, 4251, (out, sr, rng) => {
      const bp = makeBP(1850, 2.5, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const chirp = (t < 0.06 ? Math.sin(2 * Math.PI * 980 * t) : Math.sin(2 * Math.PI * 1320 * t)) * Math.exp(-t * 16) * 0.55;
        const radio = bp(rng() * 2 - 1) * Math.exp(-t * 28) * 0.45;
        out[i] = chirp + radio;
      }
      normalizePeak(out, 0.78);
    })
  );

  buffers.set(
    'countdown_tick',
    makeVariants(ctx, 1, 0.12, 4261, (out, sr) => {
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        out[i] = Math.sin(2 * Math.PI * 880 * t) * Math.exp(-t * 34);
      }
      normalizePeak(out, 0.75);
    })
  );

  // 7. Seamless crossfaded continuous loops (2.4s)
  const loopDur = 2.4;
  const fadeSamples = Math.floor(ctx.sampleRate * 0.14);

  buffers.set('ski_snow_loop', [
    createMono(ctx, loopDur, (out, sr) => {
      const rng = mulberry32(5101);
      const bp1 = makeBP(1450, 0.9, sr);
      const bp2 = makeBP(3600, 1.3, sr);
      for (let i = 0; i < out.length; i++) {
        const n = rng() * 2 - 1;
        const mod = 0.8 + 0.2 * Math.sin((2 * Math.PI * 3.5 * i) / sr);
        out[i] = (bp1(n) * 0.85 + bp2(n) * 0.45) * mod;
      }
      crossfadeLoop(out, fadeSamples);
      normalizePeak(out, 0.82);
    }),
  ]);

  buffers.set('ski_rock_loop', [
    createMono(ctx, loopDur, (out, sr) => {
      const rng = mulberry32(5121);
      const bp = makeBP(920, 1.6, sr);
      for (let i = 0; i < out.length; i++) {
        const grit = rng() > 0.94 ? (rng() * 2 - 1) * 1.9 : (rng() * 2 - 1) * 0.65;
        out[i] = softClip(bp(grit) * 1.4, 1.5);
      }
      crossfadeLoop(out, fadeSamples);
      normalizePeak(out, 0.82);
    }),
  ]);

  buffers.set('ski_metal_loop', [
    createMono(ctx, loopDur, (out, sr) => {
      const rng = mulberry32(5141);
      const bp = makeBP(2650, 3.2, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const ring = Math.sin(2 * Math.PI * 1920 * t) * 0.14 + Math.sin(2 * Math.PI * 3140 * t) * 0.08;
        out[i] = bp(rng() * 2 - 1) * 1.3 + ring;
      }
      crossfadeLoop(out, fadeSamples);
      normalizePeak(out, 0.82);
    }),
  ]);

  // Stereo dual-band alpine mountain wind bed
  {
    const sr = ctx.sampleRate;
    const len = Math.floor(3.2 * sr);
    const windBuf = ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = windBuf.getChannelData(ch);
      const rng = mulberry32(5201 + ch * 977);
      const lpLow = makeLP(280, sr);
      const bpHigh = makeBP(760 + ch * 90, 2.0, sr);
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const n = rng() * 2 - 1;
        const gust = 0.72 + 0.28 * Math.sin(2 * Math.PI * (0.3125 * t + ch * 0.25));
        data[i] = (lpLow(n) * 1.2 + bpHigh(n) * 0.55) * gust;
      }
      crossfadeLoop(data, Math.floor(sr * 0.25));
      normalizePeak(data, 0.72);
    }
    buffers.set('wind_alpine_loop', [windBuf]);
  }

  buffers.set('jet_loop', [
    createMono(ctx, loopDur, (out, sr) => {
      const rng = mulberry32(5301);
      const lp = makeLP(560, sr);
      const bp = makeBP(1150, 1.4, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const n = rng() * 2 - 1;
        const turbine = Math.sin(2 * Math.PI * 82 * t) * 0.30 + Math.sin(2 * Math.PI * 164 * t) * 0.16;
        out[i] = softClip(lp(n) * 1.25 + bp(n) * 0.42 + turbine, 1.45);
      }
      crossfadeLoop(out, fadeSamples);
      normalizePeak(out, 0.86);
    }),
  ]);

  buffers.set('chaingun_spin_loop', [
    createMono(ctx, 1.2, (out, sr) => {
      const rng = mulberry32(5401);
      const bp = makeBP(420, 3.0, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const motor =
          Math.sin(2 * Math.PI * 120 * t) * 0.45 +
          Math.sin(2 * Math.PI * 240 * t) * 0.30 +
          Math.sin(2 * Math.PI * 480 * t) * 0.16;
        out[i] = motor + bp(rng() * 2 - 1) * 0.4;
      }
      crossfadeLoop(out, Math.floor(sr * 0.08));
      normalizePeak(out, 0.78);
    }),
  ]);

  buffers.set('repair_heal_loop', [
    createMono(ctx, 1.6, (out, sr) => {
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const shimmer = 0.72 + 0.28 * Math.sin(2 * Math.PI * 2.5 * t);
        out[i] =
          (Math.sin(2 * Math.PI * 392 * t) * 0.45 +
            Math.sin(2 * Math.PI * 587.33 * t) * 0.32 +
            Math.sin(2 * Math.PI * 783.99 * t) * 0.22) *
          shimmer;
      }
      crossfadeLoop(out, Math.floor(sr * 0.1));
      normalizePeak(out, 0.65);
    }),
  ]);

  // Airborne projectile continuous 3D Doppler loops
  buffers.set('proj_discus_loop', [
    createMono(ctx, 1.0, (out, sr) => {
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const pulse = 0.8 + 0.2 * Math.sin(2 * Math.PI * 18 * t);
        out[i] = (Math.sin(2 * Math.PI * 440 * t) * 0.55 + Math.sin(2 * Math.PI * 880 * t) * 0.28 + Math.sin(2 * Math.PI * 1320 * t) * 0.12) * pulse;
      }
      crossfadeLoop(out, Math.floor(sr * 0.06));
      normalizePeak(out, 0.75);
    }),
  ]);

  buffers.set('proj_grenade_loop', [
    createMono(ctx, 1.0, (out, sr) => {
      const rng = mulberry32(5501);
      const bp = makeBP(920, 4.0, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        out[i] = bp(rng() * 2 - 1) * 1.1 + Math.sin(2 * Math.PI * 760 * t) * 0.22;
      }
      crossfadeLoop(out, Math.floor(sr * 0.06));
      normalizePeak(out, 0.72);
    }),
  ]);

  // World beacons (repair pad crystalline hum + flag pulse)
  buffers.set('beacon_repair_loop', [
    createMono(ctx, 2.0, (out, sr) => {
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const pulse = 0.7 + 0.3 * Math.sin(2 * Math.PI * 1.5 * t);
        out[i] = (Math.sin(2 * Math.PI * 293.66 * t) * 0.5 + Math.sin(2 * Math.PI * 440 * t) * 0.35 + Math.sin(2 * Math.PI * 587.33 * t) * 0.15) * pulse;
      }
      crossfadeLoop(out, Math.floor(sr * 0.1));
      normalizePeak(out, 0.62);
    }),
  ]);

  buffers.set('beacon_flag_loop', [
    createMono(ctx, 2.0, (out, sr) => {
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const pingEnv = Math.pow(Math.max(0, Math.sin(Math.PI * (t % 1.0))), 6);
        out[i] = (Math.sin(2 * Math.PI * 660 * t) * 0.65 + Math.sin(2 * Math.PI * 990 * t) * 0.35) * (0.15 + 0.85 * pingEnv);
      }
      crossfadeLoop(out, Math.floor(sr * 0.08));
      normalizePeak(out, 0.68);
    }),
  ]);

  // --- Starcrest v11 Weapon, Pack & Blue Plate Procedural Fallbacks (STARCREST-055) ---
  buffers.set(
    'fire_laser',
    [0, 1, 2].map((v) =>
      createMono(ctx, 0.52, (out, sr) => {
        const rng = mulberry32(6101 + v * 37);
        const bp = makeBP(3200 + v * 140, 2.2, sr);
        let phase = 0;
        for (let i = 0; i < out.length; i++) {
          const t = i / sr;
          const crack = Math.exp(-t * 42) * bp(rng() * 2 - 1) * 1.4;
          const freq = 3400 * Math.exp(-t * 6.5) + 620 + v * 35;
          phase += (2 * Math.PI * freq) / sr;
          const beam = Math.sin(phase) * Math.exp(-t * 9.5) * 0.55;
          const punch = Math.sin(2 * Math.PI * 185 * t) * Math.exp(-t * 28) * 0.35;
          out[i] = softClip(crack + beam + punch, 1.55);
        }
        normalizePeak(out, 0.9);
      })
    )
  );

  buffers.set(
    'fire_plasma',
    [0, 1, 2].map((v) =>
      createMono(ctx, 0.42, (out, sr) => {
        const rng = mulberry32(6201 + v * 41);
        const bp = makeBP(2600 + v * 120, 1.8, sr);
        let phase = 0;
        for (let i = 0; i < out.length; i++) {
          const t = i / sr;
          const freq = 260 * Math.exp(-t * 14) + 92 + v * 8;
          phase += (2 * Math.PI * freq) / sr;
          const thump = Math.sin(phase) * Math.exp(-t * 13) * 0.72;
          const sizzle = bp(rng() * 2 - 1) * Math.exp(-t * 9.5) * 0.85;
          out[i] = softClip(thump + sizzle, 1.5);
        }
        normalizePeak(out, 0.88);
      })
    )
  );

  buffers.set(
    'fire_mortar',
    [0, 1, 2].map((v) =>
      createMono(ctx, 0.78, (out, sr) => {
        const rng = mulberry32(6301 + v * 43);
        const lp = makeLP(420, sr);
        let phase = 0;
        for (let i = 0; i < out.length; i++) {
          const t = i / sr;
          const freq = 148 * Math.exp(-t * 8.5) + 42 + v * 3;
          phase += (2 * Math.PI * freq) / sr;
          const thoomp = Math.sin(phase) * Math.exp(-t * 5.2) * 0.95;
          const breach = lp(rng() * 2 - 1) * Math.exp(-t * 9.0) * 0.7;
          const tubeRing = Math.sin(2 * Math.PI * (310 + v * 12) * t) * Math.exp(-t * 11) * 0.22;
          out[i] = softClip(thoomp + breach + tubeRing, 1.7);
        }
        normalizePeak(out, 0.94);
      })
    )
  );

  buffers.set(
    'explode_mortar',
    [0, 1, 2].map((v) =>
      createMono(ctx, 1.6, (out, sr) => {
        const rng = mulberry32(6401 + v * 53);
        const lp = makeLP(280, sr);
        const mid = makeBP(1150, 1.1, sr);
        let phase = 0;
        for (let i = 0; i < out.length; i++) {
          const t = i / sr;
          const n = rng() * 2 - 1;
          const freq = 86 * Math.exp(-t * 3.8) + 24;
          phase += (2 * Math.PI * freq) / sr;
          const sub = Math.sin(phase) * Math.exp(-t * 2.1) * 0.95;
          const rumble = lp(n) * Math.exp(-t * 2.3) * 1.15;
          const debris = mid(n) * Math.exp(-t * 4.8) * 0.55;
          out[i] = softClip(sub + rumble + debris, 1.75);
        }
        normalizePeak(out, 0.96);
      })
    )
  );

  buffers.set(
    'explode_plasma',
    [0, 1, 2].map((v) =>
      createMono(ctx, 0.66, (out, sr) => {
        const rng = mulberry32(6501 + v * 47);
        const lp = makeLP(520, sr);
        const bp = makeBP(3100 + v * 160, 1.5, sr);
        for (let i = 0; i < out.length; i++) {
          const t = i / sr;
          const n = rng() * 2 - 1;
          const pop = Math.sin(2 * Math.PI * (165 * Math.exp(-t * 10) + 55) * t) * Math.exp(-t * 7.5) * 0.72;
          const sizzle = bp(n) * Math.exp(-t * 5.8) * 0.9 + lp(n) * Math.exp(-t * 8.0) * 0.55;
          out[i] = softClip(pop + sizzle, 1.55);
        }
        normalizePeak(out, 0.9);
      })
    )
  );

  buffers.set(
    'pack_energy_surge',
    [0, 1].map((v) =>
      createMono(ctx, 0.6, (out, sr) => {
        let phase = 0;
        for (let i = 0; i < out.length; i++) {
          const t = i / sr;
          const env = Math.min(1, t / 0.04) * Math.exp(-t * 4.2);
          const freq = 260 + 1180 * Math.min(1, t / 0.35) + v * 35;
          phase += (2 * Math.PI * freq) / sr;
          out[i] = softClip((Math.sin(phase) * 0.65 + Math.sin(phase * 2) * 0.28) * env, 1.35);
        }
        normalizePeak(out, 0.84);
      })
    )
  );

  buffers.set(
    'pack_shield_activate',
    [0, 1].map((v) =>
      createMono(ctx, 0.6, (out, sr) => {
        const base = 330 + v * 18;
        for (let i = 0; i < out.length; i++) {
          const t = i / sr;
          const env = Math.min(1, t / 0.05) * Math.exp(-t * 4.4);
          const chord =
            Math.sin(2 * Math.PI * base * t) * 0.45 +
            Math.sin(2 * Math.PI * base * 1.5 * t) * 0.35 +
            Math.sin(2 * Math.PI * base * 2.0 * t) * 0.25 +
            Math.sin(2 * Math.PI * base * 3.0 * t) * 0.14;
          out[i] = softClip(chord * env, 1.3);
        }
        normalizePeak(out, 0.82);
      })
    )
  );

  buffers.set(
    'pack_shield_hit',
    [0, 1].map((v) =>
      createMono(ctx, 0.32, (out, sr) => {
        const rng = mulberry32(6601 + v * 31);
        const bp = makeBP(3600 + v * 200, 2.4, sr);
        for (let i = 0; i < out.length; i++) {
          const t = i / sr;
          const zap = bp(rng() * 2 - 1) * Math.exp(-t * 16) * 1.1;
          const ping =
            (Math.sin(2 * Math.PI * (1920 + v * 90) * t) * 0.5 +
              Math.sin(2 * Math.PI * (2880 + v * 120) * t) * 0.3) *
            Math.exp(-t * 14);
          out[i] = softClip(zap + ping, 1.45);
        }
        normalizePeak(out, 0.86);
      })
    )
  );

  buffers.set('pack_repair_loop', [
    createMono(ctx, 2.2, (out, sr) => {
      const rng = mulberry32(6701);
      const bp = makeBP(1450, 2.8, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const pulse = 0.78 + 0.22 * Math.sin(2 * Math.PI * 5.0 * t);
        const hum =
          Math.sin(2 * Math.PI * 220 * t) * 0.42 +
          Math.sin(2 * Math.PI * 440 * t) * 0.30 +
          Math.sin(2 * Math.PI * 660 * t) * 0.18;
        const arc = bp(rng() * 2 - 1) * 0.26;
        out[i] = softClip((hum + arc) * pulse, 1.3);
      }
      crossfadeLoop(out, Math.floor(sr * 0.12));
      normalizePeak(out, 0.72);
    }),
  ]);

  buffers.set('weapon_switch_heavy', [
    createMono(ctx, 0.3, (out, sr) => {
      const rng = mulberry32(6801);
      const bp = makeBP(1350, 2.0, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const clack1 = Math.exp(-t * 48) * (bp(rng() * 2 - 1) * 0.9 + Math.sin(2 * Math.PI * 320 * t) * 0.5);
        const dt2 = Math.max(0, t - 0.11);
        const clack2 =
          t >= 0.11
            ? Math.exp(-dt2 * 52) * (bp(rng() * 2 - 1) * 0.8 + Math.sin(2 * Math.PI * 520 * dt2) * 0.55)
            : 0;
        out[i] = softClip(clack1 + clack2, 1.45);
      }
      normalizePeak(out, 0.82);
    }),
  ]);

  buffers.set(
    'blue_plate_chime',
    [0, 1].map((v) =>
      createMono(ctx, 0.72, (out, sr) => {
        const shift = v === 0 ? 1.0 : 1.03;
        for (let i = 0; i < out.length; i++) {
          const t = i / sr;
          const strike = Math.min(1, t / 0.004);
          const bell =
            Math.sin(2 * Math.PI * 1046.5 * shift * t) * Math.exp(-t * 5.2) * 0.45 +
            Math.sin(2 * Math.PI * 1567.98 * shift * t) * Math.exp(-t * 6.0) * 0.36 +
            Math.sin(2 * Math.PI * 2093.0 * shift * t) * Math.exp(-t * 7.2) * 0.28 +
            Math.sin(2 * Math.PI * 3135.96 * shift * t) * Math.exp(-t * 9.5) * 0.18;
          const shimmer = 0.88 + 0.12 * Math.sin(2 * Math.PI * 14 * t);
          out[i] = softClip(bell * strike * shimmer, 1.25);
        }
        normalizePeak(out, 0.92);
      })
    )
  );

  // v12A procedural tactical WebAudio cues (zero extra public/ disk bytes)
  buffers.set('elf_zap', [
    createMono(ctx, 0.16, (out, sr) => {
      const rng = mulberry32(7101);
      const bp = makeBP(2200, 3.0, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const buzz = Math.sin(2 * Math.PI * (140 + 480 * Math.sin(t * 95)) * t) * 0.45;
        const crackle = bp(rng() * 2 - 1) * (Math.sin(t * 210) > 0.2 ? 0.9 : 0.25);
        out[i] = softClip((buzz + crackle) * Math.exp(-t * 7), 1.4);
      }
      normalizePeak(out, 0.85);
    }),
  ]);

  buffers.set('blaster_fire', [
    createMono(ctx, 0.19, (out, sr) => {
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const freq = 1480 * Math.exp(-t * 18) + 210;
        const env = Math.exp(-t * 19);
        out[i] = softClip((Math.sin(2 * Math.PI * freq * t) * 0.7 + Math.sin(2 * Math.PI * freq * 1.5 * t) * 0.3) * env, 1.5);
      }
      normalizePeak(out, 0.88);
    }),
  ]);

  buffers.set('blaster_ricochet', [
    createMono(ctx, 0.22, (out, sr) => {
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const freq = 2600 - 1500 * Math.min(1, t * 5) + 280 * Math.sin(t * 70);
        out[i] = softClip(Math.sin(2 * Math.PI * freq * t) * Math.exp(-t * 14), 1.3);
      }
      normalizePeak(out, 0.82);
    }),
  ]);

  buffers.set('targeter_paint', [
    createMono(ctx, 0.14, (out, sr) => {
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const ping = Math.sin(2 * Math.PI * 1920 * t) * Math.exp(-t * 24);
        out[i] = softClip(ping * 0.65, 1.1);
      }
      normalizePeak(out, 0.7);
    }),
  ]);

  buffers.set('mine_throw', [
    createMono(ctx, 0.18, (out, sr) => {
      const rng = mulberry32(7201);
      const bp = makeBP(900, 1.8, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const clink = Math.sin(2 * Math.PI * (420 + 260 * t) * t) * Math.exp(-t * 20);
        out[i] = softClip((clink * 0.6 + bp(rng() * 2 - 1) * Math.exp(-t * 26) * 0.6), 1.3);
      }
      normalizePeak(out, 0.8);
    }),
  ]);

  buffers.set('mine_arm', [
    createMono(ctx, 0.22, (out, sr) => {
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const b1 = t < 0.08 ? Math.sin(2 * Math.PI * 1120 * t) * Math.exp(-t * 32) : 0;
        const b2 = t >= 0.09 ? Math.sin(2 * Math.PI * 1680 * (t - 0.09)) * Math.exp(-(t - 0.09) * 28) : 0;
        out[i] = softClip((b1 + b2) * 0.8, 1.2);
      }
      normalizePeak(out, 0.78);
    }),
  ]);

  buffers.set('mine_disc_boom', [
    createMono(ctx, 0.68, (out, sr) => {
      const rng = mulberry32(7301);
      const lp = makeLP(420, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const sub = Math.sin(2 * Math.PI * (110 * Math.exp(-t * 5) + 32) * t) * Math.exp(-t * 4.5);
        const roar = lp(rng() * 2 - 1) * Math.exp(-t * 5.2);
        const snap = Math.sin(2 * Math.PI * 980 * t) * Math.exp(-t * 38) * 0.55;
        out[i] = softClip(sub * 0.85 + roar * 0.75 + snap, 1.5);
      }
      normalizePeak(out, 0.96);
    }),
  ]);

  buffers.set('beacon_place', [
    createMono(ctx, 0.28, (out, sr) => {
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const f = 680 + 820 * Math.min(1, t * 4);
        out[i] = softClip(Math.sin(2 * Math.PI * f * t) * Math.exp(-t * 10), 1.2);
      }
      normalizePeak(out, 0.8);
    }),
  ]);

  buffers.set('deploy_place', [
    createMono(ctx, 0.36, (out, sr) => {
      const rng = mulberry32(7401);
      const bp = makeBP(780, 1.6, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const thump = Math.sin(2 * Math.PI * 165 * Math.exp(-t * 8) * t) * Math.exp(-t * 14);
        const lock = t > 0.14 ? Math.sin(2 * Math.PI * 860 * (t - 0.14)) * Math.exp(-(t - 0.14) * 22) * 0.5 : 0;
        out[i] = softClip(thump * 0.8 + bp(rng() * 2 - 1) * Math.exp(-t * 18) * 0.5 + lock, 1.35);
      }
      normalizePeak(out, 0.88);
    }),
  ]);

  buffers.set('repair_kit', [
    createMono(ctx, 0.42, (out, sr) => {
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const tone1 = Math.sin(2 * Math.PI * (520 + 280 * t) * t) * Math.exp(-t * 5.5);
        const tone2 = Math.sin(2 * Math.PI * (780 + 360 * t) * t) * Math.exp(-t * 6.5) * 0.5;
        out[i] = softClip((tone1 + tone2) * 0.7, 1.2);
      }
      normalizePeak(out, 0.8);
    }),
  ]);

  buffers.set('drop_pickup', [
    createMono(ctx, 0.22, (out, sr) => {
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const n1 = t < 0.08 ? Math.sin(2 * Math.PI * 660 * t) * Math.exp(-t * 20) : 0;
        const n2 = t >= 0.07 ? Math.sin(2 * Math.PI * 990 * (t - 0.07)) * Math.exp(-(t - 0.07) * 18) : 0;
        out[i] = softClip((n1 + n2) * 0.75, 1.2);
      }
      normalizePeak(out, 0.82);
    }),
  ]);

  buffers.set('crater_thud', [
    createMono(ctx, 0.38, (out, sr) => {
      const rng = mulberry32(7501);
      const lp = makeLP(260, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const sub = Math.sin(2 * Math.PI * (95 * Math.exp(-t * 9) + 28) * t) * Math.exp(-t * 7.5);
        const crunch = lp(rng() * 2 - 1) * Math.exp(-t * 11);
        out[i] = softClip(sub * 0.9 + crunch * 0.7, 1.5);
      }
      normalizePeak(out, 0.94);
    }),
  ]);

  buffers.set('turret_link', [
    createMono(ctx, 0.32, (out, sr) => {
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const sweep = Math.sin(2 * Math.PI * (440 + 660 * Math.min(1, t * 3.5)) * t) * Math.exp(-t * 8.5);
        out[i] = softClip(sweep * 0.75, 1.2);
      }
      normalizePeak(out, 0.8);
    }),
  ]);

  // --- v14 / v15 Vehicles, Outpost, ECM, Force-Field & Missile Lock (STARCREST-096) ---
  buffers.set('vehicle_spawn', [
    createMono(ctx, 0.72, (out, sr) => {
      const rng = mulberry32(8101);
      const bp = makeBP(620, 1.4, sr);
      let phase = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const freq = 140 + 420 * Math.min(1, t / 0.55);
        phase += (2 * Math.PI * freq) / sr;
        const env = Math.min(1, t * 14) * Math.exp(-Math.max(0, t - 0.18) * 3.8);
        const harm = Math.sin(phase) * 0.55 + Math.sin(phase * 2.0) * 0.25 + Math.sin(phase * 1.5) * 0.2;
        const air = bp(rng() * 2 - 1) * 0.35;
        out[i] = softClip((harm + air) * env, 1.3);
      }
      normalizePeak(out, 0.88);
    }),
  ]);

  buffers.set('vehicle_board', [
    createMono(ctx, 0.42, (out, sr) => {
      const rng = mulberry32(8111);
      const lp = makeLP(1400, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const seal = lp(rng() * 2 - 1) * Math.exp(-t * 16) * 0.5;
        const chime =
          t > 0.08
            ? (Math.sin(2 * Math.PI * 520 * (t - 0.08)) * 0.5 +
                Math.sin(2 * Math.PI * 780 * (t - 0.08)) * 0.35) *
              Math.exp(-(t - 0.08) * 9.5)
            : 0;
        out[i] = softClip(seal + chime, 1.25);
      }
      normalizePeak(out, 0.82);
    }),
  ]);

  buffers.set('vehicle_eject', [
    createMono(ctx, 0.44, (out, sr) => {
      const rng = mulberry32(8123);
      const bp = makeBP(1150, 1.1, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const pop = Math.sin(2 * Math.PI * (190 * Math.exp(-t * 10) + 48) * t) * Math.exp(-t * 11);
        const hiss = bp(rng() * 2 - 1) * Math.exp(-t * 7.5) * 0.7;
        out[i] = softClip(pop * 0.85 + hiss, 1.45);
      }
      normalizePeak(out, 0.9);
    }),
  ]);

  buffers.set('vehicle_hover_loop', [
    createMono(ctx, 2.0, (out, sr) => {
      const rng = mulberry32(8147);
      const lp = makeLP(420, sr);
      const bp = makeBP(860, 1.8, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const lfo = 1 + 0.06 * Math.sin(2 * Math.PI * 2.5 * t);
        const hum =
          Math.sin(2 * Math.PI * 92 * t) * 0.48 +
          Math.sin(2 * Math.PI * 184 * t) * 0.28 +
          Math.sin(2 * Math.PI * 276 * t) * 0.14;
        const air = lp(rng() * 2 - 1) * 0.45 + bp(rng() * 2 - 1) * 0.18;
        out[i] = softClip((hum * lfo + air) * 0.75, 1.2);
      }
      crossfadeLoop(out, Math.floor(sr * 0.18));
      normalizePeak(out, 0.76);
    }),
  ]);

  buffers.set('outpost_capture', [
    createMono(ctx, 0.78, (out, sr) => {
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const env = Math.min(1, t * 22) * Math.exp(-t * 3.4);
        const c1 = Math.sin(2 * Math.PI * 330 * t) * 0.45;
        const c2 = Math.sin(2 * Math.PI * 495 * t) * 0.35;
        const c3 = t > 0.12 ? Math.sin(2 * Math.PI * 660 * (t - 0.12)) * Math.exp(-(t - 0.12) * 4.0) * 0.45 : 0;
        const c4 = t > 0.22 ? Math.sin(2 * Math.PI * 990 * (t - 0.22)) * Math.exp(-(t - 0.22) * 4.8) * 0.35 : 0;
        out[i] = softClip((c1 + c2) * env + c3 + c4, 1.25);
      }
      normalizePeak(out, 0.86);
    }),
  ]);

  buffers.set('sensor_jammer_on', [
    createMono(ctx, 0.38, (out, sr) => {
      const rng = mulberry32(8171);
      const bp = makeBP(1850, 2.2, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const sweep = Math.sin(2 * Math.PI * (980 - 520 * Math.min(1, t * 3.2)) * t);
        const mod = 0.5 + 0.5 * Math.sin(2 * Math.PI * 42 * t);
        const staticBurst = bp(rng() * 2 - 1) * 0.4;
        out[i] = softClip((sweep * mod * 0.65 + staticBurst) * Math.exp(-t * 6.5), 1.3);
      }
      normalizePeak(out, 0.82);
    }),
  ]);

  buffers.set('forcefield_pass', [
    createMono(ctx, 0.36, (out, sr) => {
      const rng = mulberry32(8191);
      const bp = makeBP(2400, 2.6, sr);
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const env = Math.sin(Math.min(1, t / 0.36) * Math.PI);
        const shimmer =
          Math.sin(2 * Math.PI * 1120 * t) * 0.32 +
          Math.sin(2 * Math.PI * 1680 * t) * 0.24 +
          bp(rng() * 2 - 1) * 0.45;
        out[i] = softClip(shimmer * env * 0.85, 1.2);
      }
      normalizePeak(out, 0.78);
    }),
  ]);

  buffers.set('missile_lock_warn', [
    createMono(ctx, 0.26, (out, sr) => {
      for (let i = 0; i < out.length; i++) {
        const t = i / sr;
        const p1 = t < 0.09 ? Math.sin(2 * Math.PI * 1760 * t) * Math.exp(-t * 14) : 0;
        const p2 = t >= 0.12 && t < 0.24 ? Math.sin(2 * Math.PI * 2240 * (t - 0.12)) * Math.exp(-(t - 0.12) * 14) : 0;
        out[i] = softClip((p1 + p2) * 0.85, 1.25);
      }
      normalizePeak(out, 0.88);
    }),
  ]);

  // --- Dynamic Music & Match Stings (4 lightweight stereo procedural fallbacks; studio MP3s hot-swap in browsers) ---
  buffers.set('music_menu_loop', [
    createStereo(ctx, 1.6, (left, right, sr) => {
      const invSr = 1 / sr;
      const twoPi = 2 * Math.PI;
      const d1 = twoPi * 146.83 * invSr;
      const d2 = twoPi * 220.0 * invSr;
      const d3 = twoPi * 329.63 * invSr;
      const dBass = twoPi * 73.42 * invSr;
      const dLfo = twoPi * 0.625 * invSr;
      let p1 = 0;
      let p2 = 0.5;
      let p3 = 1.1;
      let pB = 0;
      let pLfo = 0;
      for (let i = 0; i < left.length; i++) {
        const padEnv = 0.72 + 0.28 * Math.sin(pLfo);
        const s1 = Math.sin(p1) * 0.26;
        const s2 = Math.sin(p2) * 0.21;
        const s3 = Math.sin(p3) * 0.16;
        const bass = Math.sin(pB) * 0.28;
        left[i] = softClip(((s1 + s2 + s3) * padEnv + bass) * 0.75, 1.15);
        right[i] = softClip(((s1 + s2 * 0.92 + Math.cos(p3) * 0.16) * padEnv + bass) * 0.75, 1.15);
        p1 += d1;
        p2 += d2;
        p3 += d3;
        pB += dBass;
        pLfo += dLfo;
      }
      crossfadeLoop(left, Math.floor(sr * 0.2));
      crossfadeLoop(right, Math.floor(sr * 0.2));
      normalizePeak(left, 0.65);
      normalizePeak(right, 0.65);
    }),
  ]);

  buffers.set('music_overtime_loop', [
    createStereo(ctx, 1.0, (left, right, sr) => {
      const invSr = 1 / sr;
      const twoPi = 2 * Math.PI;
      const dL = twoPi * 329.63 * invSr;
      const dR = twoPi * 392.0 * invSr;
      const dB1 = twoPi * 82.41 * invSr;
      const dB2 = twoPi * 98.0 * invSr;
      let pL = 0;
      let pR = 0;
      let pB = 0;
      for (let i = 0; i < left.length; i++) {
        const t = i * invSr;
        const beat = (t * 4.0) % 1.0;
        const kickEnv = Math.exp(-beat * 12);
        const kick = Math.sin(twoPi * (90 * kickEnv + 42) * beat) * kickEnv * 0.42;
        const bass = Math.sin(pB) * Math.exp(-beat * 6) * 0.34;
        const synthL = Math.sin(pL) * Math.exp(-((t * 8) % 1) * 9) * 0.24;
        const synthR = Math.sin(pR) * Math.exp(-(((t + 0.0625) * 8) % 1) * 9) * 0.24;
        left[i] = softClip(kick + bass + synthL, 1.25);
        right[i] = softClip(kick + bass + synthR, 1.25);
        pL += dL;
        pR += dR;
        pB += beat < 0.5 ? dB1 : dB2;
      }
      crossfadeLoop(left, Math.floor(sr * 0.08));
      crossfadeLoop(right, Math.floor(sr * 0.08));
      normalizePeak(left, 0.75);
      normalizePeak(right, 0.75);
    }),
  ]);

  buffers.set('music_victory', [
    createStereo(ctx, 1.8, (left, right, sr) => {
      const invSr = 1 / sr;
      const twoPi = 2 * Math.PI;
      const notes = [
        { s0: 0, df: twoPi * 293.66 * invSr, invD: 1 / 0.35 },
        { s0: Math.floor(0.22 * sr), df: twoPi * 369.99 * invSr, invD: 1 / 0.35 },
        { s0: Math.floor(0.44 * sr), df: twoPi * 440.0 * invSr, invD: 1 / 0.45 },
        { s0: Math.floor(0.68 * sr), df: twoPi * 587.33 * invSr, invD: 1 / 0.95 },
      ];
      for (let n = 0; n < notes.length; n++) {
        const { s0, df, invD } = notes[n];
        let ph = 0;
        let ph5 = 0;
        const df5 = df * 1.5;
        for (let i = s0; i < left.length; i++) {
          const nt = (i - s0) * invSr;
          const env = (nt < 0.04 ? nt * 25 : 1) * Math.exp(-nt * invD) * 0.35;
          const base = Math.sin(ph);
          const fifth = Math.sin(ph5) * 0.35;
          left[i] += (base + fifth) * env;
          right[i] += (base + Math.cos(ph5) * 0.35) * env;
          ph += df;
          ph5 += df5;
        }
      }
      for (let i = 0; i < left.length; i++) {
        left[i] = softClip(left[i], 1.2);
        right[i] = softClip(right[i], 1.2);
      }
      normalizePeak(left, 0.84);
      normalizePeak(right, 0.84);
    }),
  ]);

  buffers.set('music_defeat', [
    createStereo(ctx, 1.8, (left, right, sr) => {
      const invSr = 1 / sr;
      const twoPi = 2 * Math.PI;
      const notes = [
        { s0: 0, df: twoPi * 293.66 * invSr, invD: 1 / 0.45 },
        { s0: Math.floor(0.35 * sr), df: twoPi * 261.63 * invSr, invD: 1 / 0.5 },
        { s0: Math.floor(0.72 * sr), df: twoPi * 220.0 * invSr, invD: 1 / 0.95 },
      ];
      for (let n = 0; n < notes.length; n++) {
        const { s0, df, invD } = notes[n];
        let ph = 0;
        let phSub = 0;
        const dfSub = df * 0.5;
        for (let i = s0; i < left.length; i++) {
          const nt = (i - s0) * invSr;
          const env = (nt < 0.06 ? nt / 0.06 : 1) * Math.exp(-nt * invD) * 0.38;
          const base = Math.sin(ph);
          const sub = Math.sin(phSub) * 0.4;
          left[i] += (base + sub) * env;
          right[i] += (Math.sin(ph + 0.12) + sub) * env;
          ph += df;
          phSub += dfSub;
        }
      }
      for (let i = 0; i < left.length; i++) {
        left[i] = softClip(left[i], 1.2);
        right[i] = softClip(right[i], 1.2);
      }
      normalizePeak(left, 0.8);
      normalizePeak(right, 0.8);
    }),
  ]);

  const impulseResponse = buildAlpineImpulseResponse(ctx);
  const buildTimeMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;

  return {
    buffers,
    impulseResponse,
    buildTimeMs,
  };
}
