/**
 * Sound: a procedural street/subway bed with a little reverb, plus the whispered voice of each presented story.
 * No audio files for the bed: it is synthesised (brown/pink noise, slow modulation, an occasional passing train).
 * Everything tunable by ear is a named constant here. The browser only lets audio start after a user gesture:
 * `unlock()` is called from the gate click / the mute button / first key press.
 */
export const MUTE_KEY = 'elton.muted.v1';
export const VOLUME_KEY = 'elton.volume.v1';
export const MIX_KEY = 'elton.mix.v1';
export type Bus = 'bed' | 'voice';

const MASTER = 0.9;
const BED_LEVEL = 0.13;          // overall level of the street/subway bed
const RUMBLE = 1.0;              // low brown-noise rumble (subway tunnel / distant traffic)
const HISS = 0.45;               // mid band hiss (tyres, ventilation)
const TRAIN_EVERY_S: [number, number] = [35, 80];    // a train passes every 35-80 seconds
const TRAIN_LEVEL = 10;  // bandpassed brown noise is quiet; this is makeup gain
// The real bed: three recorded loops (web/public/ambience/, built by web/tools/make_ambience.py from the owner's recordings).
// Each file is RMS-normalised, so these are relative levels. The synthetic bed below is only the fallback if they cannot load.
const FILE_BED_LEVEL = 1.5;
const LAYERS: { file: string; level: number }[] = [{ file: 'street', level: 0.5 }, { file: 'city', level: 0.3 }, { file: 'rain', level: 0.2 }];
const GEARS_LEVEL = 0.45;        // the mechanical gears sound, played now and then (the artist is half machine)
const REVERB_S = 2.6;            // reverb tail length
const REVERB_WET = 0.38;         // how much of the background goes through the reverb
const VOICE_REVERB = 0.07;       // whispers get very little: a reverb tail of noise-like whispers fills every pause with a 'shhh' wash
const LOOP_TRIM_S = 0.06;        // MP3 decoders leave a little padding at the ends: loop just inside it
const VOICE_GAIN = 2.2;          // whispers come out of the worker at a fixed quiet RMS (0.06); this lifts them
const GHOST_DELAY_S = 0.17;      // a faint second voice a moment behind, like a thought echoing
const GHOST_GAIN = 0.07;

function noiseBuffer(ctx: BaseAudioContext, seconds: number, kind: 'white' | 'pink' | 'brown'): AudioBuffer {
  const n = Math.floor(ctx.sampleRate * seconds), f = Math.min(4096, n >> 2);
  const raw = new Float32Array(n + f);                    // n + f samples; the extra tail is folded into the head
  let last = 0, b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < raw.length; i++) {
    const w = Math.random() * 2 - 1;
    if (kind === 'white') raw[i] = w;
    else if (kind === 'brown') { last = (last + 0.02 * w) / 1.02; raw[i] = last * 3.5; }
    else { b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913; raw[i] = (b0 + b1 + b2 + w * 0.1848) * 0.2; }
  }
  const buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
  d.set(raw.subarray(0, n));
  for (let i = 0; i < f; i++) { const a = i / f; d[i] = raw[i] * a + raw[n + i] * (1 - a); }   // seamless loop
  return buf;
}

function reverbImpulse(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const n = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 2.6);
  }
  return buf;
}

export class Sound {
  ctx: AudioContext | null = null;
  muted: boolean;
  volume = 0.8;                  // 0..1 slider position; the actual gain follows a squared curve (loudness is not linear)
  private master!: GainNode;
  private bus!: GainNode;            // dry sum of bed + voice
  private send!: GainNode;           // background into reverb
  private voiceSend!: GainNode;      // whispers into reverb (much less)
  private analyser!: AnalyserNode;
  private meterBuf!: Float32Array<ArrayBuffer>;
  private busGain: Record<Bus, GainNode> = {} as Record<Bus, GainNode>;
  mix: Record<Bus, number> = { bed: 0.8, voice: 0.8 };       // mixer sliders: background hum / whispers (0.8 = the tuned level)
  private voices: { src: AudioBufferSourceNode; out: GainNode }[] = [];
  private voiceEnd = 0;
  private trainTimer = 0;
  onChange: (muted: boolean) => void = () => {};
  onUnlock: () => void = () => {};
  /** Set by the debug hook / tests: counts of what happened. */
  stats = { voices: 0, trains: 0, gears: 0, bedFiles: 0 };
  private gearsBuf: AudioBuffer | null = null;
  bedStatus = 'not started';

  constructor(private low = false) {
    let m = false;
    try { m = localStorage.getItem(MUTE_KEY) === '1'; } catch { /* private mode */ }
    this.muted = m;
    try {
      const v = parseFloat(localStorage.getItem(VOLUME_KEY) ?? ''); if (v >= 0 && v <= 1) this.volume = v;
      const m = JSON.parse(localStorage.getItem(MIX_KEY) ?? 'null');
      for (const k of ['bed', 'voice'] as Bus[]) if (m && typeof m[k] === 'number' && m[k] >= 0 && m[k] <= 1) this.mix[k] = m[k];
    } catch { /* ignore */ }
  }

  private busLevel(b: Bus) { return this.mix[b] * this.mix[b] / 0.64; }

  private gain() { return this.muted ? 0 : MASTER * this.volume * this.volume / 0.64; }   // slider 0.8 = the tuned MASTER level

  get running() { return !!this.ctx && this.ctx.state === 'running'; }

  /** Call from a user gesture. Safe to call repeatedly. */
  unlock() {
    if (!this.ctx) { this.build(); this.onUnlock(); }
    void this.ctx!.resume();
  }

  private build() {
    const AC = window.AudioContext ?? (window as any).webkitAudioContext;
    const ctx: AudioContext = new AC();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.gain();
    this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 2048;
    this.meterBuf = new Float32Array(this.analyser.fftSize);
    this.master.connect(this.analyser); this.master.connect(ctx.destination);

    this.bus = ctx.createGain(); this.bus.connect(this.master);
    this.send = ctx.createGain(); this.send.gain.value = REVERB_WET;
    this.voiceSend = ctx.createGain(); this.voiceSend.gain.value = VOICE_REVERB;
    for (const b of ['bed', 'voice'] as Bus[]) {                  // the two mixer channels, each dry + into the reverb
      const g = ctx.createGain(); g.gain.value = this.busLevel(b); g.connect(this.bus); g.connect(b === 'bed' ? this.send : this.voiceSend); this.busGain[b] = g;
    }
    if (!this.low) {                                         // low-power: no convolver (it is the expensive node)
      const conv = ctx.createConvolver(); conv.buffer = reverbImpulse(ctx, REVERB_S);
      this.send.connect(conv); this.voiceSend.connect(conv); conv.connect(this.master);
    }

    this.buildBed();
    this.scheduleTrain();
    document.addEventListener('visibilitychange', () => {
      if (!this.ctx) return;
      if (document.hidden) void this.ctx.suspend(); else void this.ctx.resume();
    });
  }

  private tap(node: AudioNode, bus: Bus) { node.connect(this.busGain[bus]); }

  private loop(kind: 'white' | 'pink' | 'brown', seconds: number): AudioBufferSourceNode {
    const s = this.ctx!.createBufferSource();
    s.buffer = noiseBuffer(this.ctx!, seconds, kind); s.loop = true; s.start();
    return s;
  }

  private async loadFile(name: string): Promise<AudioBuffer> {
    const r = await fetch(new URL(`ambience/${name}.mp3`, location.href).href);
    if (!r.ok) throw new Error(`${name}: ${r.status}`);
    return this.ctx!.decodeAudioData(await r.arrayBuffer());
  }

  /** Recorded loops if they load (they do on the real site); otherwise the synthetic bed. */
  private buildBed() {
    const ctx = this.ctx!;
    Promise.all([...LAYERS.map((l) => this.loadFile(l.file)), this.loadFile('gears').catch(() => null)]).then((bufs) => {
      if (this.ctx !== ctx) return;
      const bed = ctx.createGain(); bed.gain.value = FILE_BED_LEVEL; this.tap(bed, 'bed');
      LAYERS.forEach((l, i) => {
        const src = ctx.createBufferSource(), g = ctx.createGain();
        src.buffer = bufs[i] as AudioBuffer; src.loop = true; g.gain.value = l.level;
        src.loopStart = LOOP_TRIM_S; src.loopEnd = src.buffer.duration - LOOP_TRIM_S;
        src.connect(g); g.connect(bed);
        src.start(0, LOOP_TRIM_S + Math.random() * (src.buffer.duration - 2 * LOOP_TRIM_S - 1));     // start somewhere inside the loop, so it is never the same opening
        this.stats.bedFiles++;
      });
      this.gearsBuf = bufs[LAYERS.length] as AudioBuffer | null;
      this.bedStatus = `recorded loops playing (${LAYERS.length}/${LAYERS.length})`;
    }).catch((e) => { console.warn('ambience files unavailable, using the synthetic bed', e); this.bedStatus = `recordings could not load (${e}); using a synthetic hum`; this.buildSynthBed(); });
  }

  /** Occasional mechanical gears (recorded) when available, else the synthetic passing train. */
  private event() {
    if (!this.ctx || !this.gearsBuf) return this.train();
    const src = this.ctx.createBufferSource(), g = this.ctx.createGain();
    src.buffer = this.gearsBuf; g.gain.value = GEARS_LEVEL; src.connect(g); this.tap(g, 'bed'); src.start();
    this.stats.gears++;
  }

  private buildSynthBed() {
    const ctx = this.ctx!;
    const bed = ctx.createGain(); bed.gain.value = BED_LEVEL; this.tap(bed, 'bed');
    // low rumble, slowly breathing
    const rumble = this.loop('brown', 6), rl = ctx.createBiquadFilter(); rl.type = 'lowpass'; rl.frequency.value = 140;
    const rg = ctx.createGain(); rg.gain.value = RUMBLE;
    rumble.connect(rl); rl.connect(rg); rg.connect(bed);
    this.lfo(rg.gain, 0.07, 0.25 * RUMBLE);
    if (!this.low) {
      // traffic / ventilation hiss
      const hiss = this.loop('pink', 5), hb = ctx.createBiquadFilter(); hb.type = 'bandpass'; hb.frequency.value = 700; hb.Q.value = 0.6;
      const hg = ctx.createGain(); hg.gain.value = HISS;
      hiss.connect(hb); hb.connect(hg); hg.connect(bed);
      this.lfo(hg.gain, 0.11, 0.3 * HISS);
      this.lfo(hb.frequency, 0.05, 220);
    }
  }

  private lfo(param: AudioParam, hz: number, depth: number) {
    const ctx = this.ctx!, o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = hz; g.gain.value = depth; o.connect(g); g.connect(param); o.start();
  }

  private scheduleTrain() {
    const [a, b] = TRAIN_EVERY_S;
    this.trainTimer = window.setTimeout(() => { this.event(); this.scheduleTrain(); }, (a + Math.random() * (b - a)) * 1000);
  }

  /** A train passing in a tunnel: filtered noise that swells, sweeps upward, then fades. */
  train(seconds = 11) {
    const ctx = this.ctx; if (!ctx) return;
    const t = ctx.currentTime, src = this.loop('brown', 4), f = ctx.createBiquadFilter(), g = ctx.createGain();
    f.type = 'bandpass'; f.Q.value = 1.2;
    f.frequency.setValueAtTime(90, t); f.frequency.exponentialRampToValueAtTime(520, t + seconds * 0.55); f.frequency.exponentialRampToValueAtTime(140, t + seconds);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(TRAIN_LEVEL, t + seconds * 0.5); g.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
    src.connect(f); f.connect(g); const out = ctx.createGain(); out.gain.value = BED_LEVEL; g.connect(out); this.tap(out, 'bed');
    src.stop(t + seconds + 0.1);
    this.stats.trains++;
  }

  setMuted(m: boolean) {
    this.muted = m;
    try { localStorage.setItem(MUTE_KEY, m ? '1' : '0'); } catch { /* ignore */ }
    if (this.ctx) this.master.gain.setTargetAtTime(this.gain(), this.ctx.currentTime, 0.08);
    this.onChange(m);
  }

  setVolume(v: number) {
    this.volume = Math.min(1, Math.max(0, v));
    try { localStorage.setItem(VOLUME_KEY, String(this.volume)); } catch { /* ignore */ }
    if (this.ctx) this.master.gain.setTargetAtTime(this.gain(), this.ctx.currentTime, 0.05);
  }

  setMix(bus: Bus, v: number) {
    this.mix[bus] = Math.min(1, Math.max(0, v));
    try { localStorage.setItem(MIX_KEY, JSON.stringify(this.mix)); } catch { /* ignore */ }
    if (this.ctx) this.busGain[bus].gain.setTargetAtTime(this.busLevel(bus), this.ctx.currentTime, 0.05);
  }

  /** A whisper is playing right now. */
  get speaking() { return !!this.ctx && this.ctx.currentTime < this.voiceEnd; }

  /** Whether a story should be fetched and played at all right now. */
  get canSpeak() { return this.running && !this.muted; }

  /** Seconds of whisper still to play, including any already scheduled after the current one. */
  get voiceRemaining() { return this.ctx ? Math.max(0, this.voiceEnd - this.ctx.currentTime) : 0; }

  /**
   * Fetch + play a whispered story. `queue: true` starts it exactly when the current whisper ends (gapless, no overlap);
   * otherwise it replaces whatever is playing. Resolves to its duration in seconds, or null if it could not be played.
   */
  async speak(url: string, queue = false, gapS = 0): Promise<number | null> {
    const ctx = this.ctx;
    if (!ctx || !this.canSpeak) return null;
    try {
      const r = await fetch(url);
      if (!r.ok) return null;
      const buf = await ctx.decodeAudioData(await r.arrayBuffer());
      if (!this.canSpeak) return null;
      if (!queue) this.stopVoice();
      const at = queue ? Math.max(ctx.currentTime + 0.02, this.voiceEnd + gapS) : ctx.currentTime;
      const src = ctx.createBufferSource(); src.buffer = buf;
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 180;
      const out = ctx.createGain(); out.gain.value = VOICE_GAIN;
      src.connect(hp); hp.connect(out); this.tap(out, 'voice');
      const ghostDelay = ctx.createDelay(1); ghostDelay.delayTime.value = GHOST_DELAY_S;
      const ghostLp = ctx.createBiquadFilter(); ghostLp.type = 'lowpass'; ghostLp.frequency.value = 2400;
      const gg = ctx.createGain(); gg.gain.value = GHOST_GAIN;
      out.connect(ghostDelay); ghostDelay.connect(ghostLp); ghostLp.connect(gg); this.tap(gg, 'voice');
      const v = { src, out };
      this.voices.push(v);
      src.onended = () => { this.voices = this.voices.filter((x) => x !== v); };
      src.start(at);
      this.voiceEnd = at + buf.duration;
      this.stats.voices++;
      return buf.duration;
    } catch (e) {
      console.warn('voice failed', e);
      return null;
    }
  }

  /** Fade out everything playing or scheduled (a real story takes over, or the panel is closed). */
  stopVoice() {
    const ctx = this.ctx;
    if (ctx) for (const v of this.voices) { v.out.gain.setTargetAtTime(0, ctx.currentTime, 0.12); try { v.src.stop(ctx.currentTime + 0.8); } catch { /* not started yet */ } }
    this.voices = [];
    if (ctx) this.voiceEnd = Math.min(this.voiceEnd, ctx.currentTime);
  }

  /** RMS of what is actually leaving the speakers (after mute). For tests and the debug hook. */
  level(): number {
    if (!this.ctx) return 0;
    this.analyser.getFloatTimeDomainData(this.meterBuf);
    let s = 0; for (const v of this.meterBuf) s += v * v;
    return Math.sqrt(s / this.meterBuf.length);
  }

  dispose() { clearTimeout(this.trainTimer); void this.ctx?.close(); this.ctx = null; }
}
