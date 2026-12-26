/**
 * Tiny tactile sound engine. Everything is synthesised on the fly with the
 * native Web Audio API — no audio files, no third-party library. Cues are
 * deliberately short, quiet and paper-like so they never turn into UI jingle.
 */

export type TactileCue = 'lock' | 'unlock' | 'paper' | 'tap' | 'tick';
export type TactileStyle = 'rail' | 'film' | 'island';
export type TactileGesture = 'hover' | 'select' | 'lock' | 'unlock' | 'open' | 'confirm' | 'tools';

export type SoundStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

type SoundOptions = {
  storage?: SoundStorage | null;
  createContext?: () => AudioContext | null;
  random?: () => number;
};

export const TACTILE_STORAGE_KEY = 'morrow.sound.on';
const OFF_VALUE = 'off';
const ON_VALUE = 'on';
const SILENT = 0.0001;
const PENTATONIC = [261.63, 293.66, 349.23, 392, 440] as const;
const HOVER_INTERVAL = 0.12;

export function readSoundEnabled(storage: SoundStorage | null | undefined): boolean {
  try {
    return storage?.getItem(TACTILE_STORAGE_KEY) !== OFF_VALUE;
  } catch {
    return true;
  }
}

export function writeSoundEnabled(storage: SoundStorage | null | undefined, enabled: boolean): void {
  try {
    storage?.setItem(TACTILE_STORAGE_KEY, enabled ? ON_VALUE : OFF_VALUE);
  } catch {
    /* storage can be blocked in private modes; sound still works for the session */
  }
}

function defaultStorage(): SoundStorage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function defaultContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext
    ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

type ToneOptions = {
  start: number;
  from: number;
  to: number;
  duration: number;
  peak: number;
  type?: OscillatorType;
};

export class TactileSound {
  enabled: boolean;
  private readonly storage: SoundStorage | null;
  private readonly createContext: () => AudioContext | null;
  private readonly random: () => number;
  private context: AudioContext | null = null;
  private armCleanup: (() => void) | null = null;
  private unlocked = false;
  private lastHoverAt = Number.NEGATIVE_INFINITY;
  private readonly scheduledSources = new Set<AudioScheduledSourceNode>();
  private lakeRequested = false;
  private lakeRunning = false;
  private lakeTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly lakeSources = new Set<AudioScheduledSourceNode>();

  constructor(options: SoundOptions = {}) {
    this.storage = options.storage === undefined ? defaultStorage() : options.storage;
    this.createContext = options.createContext ?? defaultContext;
    this.random = options.random ?? Math.random;
    this.enabled = readSoundEnabled(this.storage);
  }

  /** Persist the preference and stop/resume the shared context accordingly. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    writeSoundEnabled(this.storage, enabled);
    if (!enabled) {
      const ctx = this.context;
      this.lakeRequested = false;
      this.stopLakeAmbience();
      this.stopScheduledSources();
      if (ctx && ctx.state === 'running') {
        try {
          void ctx.suspend().catch(() => undefined);
        } catch {
          /* suspended contexts are an optimisation, never a requirement */
        }
      }
    }
  }

  /** Create and resume the context on the first real user gesture. */
  resume(): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    const ctx = this.ensureContext();
    if (!ctx) return Promise.resolve();
    if (ctx.state === 'suspended') {
      try {
        return ctx.resume().then(() => {
          this.unlocked = true;
          this.startLakeAmbienceIfReady();
        }).catch(() => undefined);
      } catch {
        return Promise.resolve();
      }
    }
    this.unlocked = true;
    this.startLakeAmbienceIfReady();
    return Promise.resolve();
  }

  /** Request or stop the local lake bed without creating or resuming audio. */
  setLakeAmbience(active: boolean): void {
    if (!active || !this.enabled) {
      this.lakeRequested = false;
      this.stopLakeAmbience();
      return;
    }
    this.lakeRequested = true;
    this.startLakeAmbienceIfReady();
  }

  /**
   * Attach one-time-ish listeners that unlock audio on the first gesture.
   * Keyboard activation counts too. Returns an idempotent cleanup.
   */
  arm(): () => void {
    if (typeof window === 'undefined') return () => undefined;
    if (this.armCleanup) return this.armCleanup;
    const activate = () => { void this.resume(); };
    window.addEventListener('pointerdown', activate, { passive: true });
    window.addEventListener('keydown', activate);
    const cleanup = () => {
      window.removeEventListener('pointerdown', activate);
      window.removeEventListener('keydown', activate);
      this.armCleanup = null;
    };
    this.armCleanup = cleanup;
    return cleanup;
  }

  /** Play a cue. Returns false when muted or when Web Audio is unavailable. */
  play(cue: TactileCue): boolean {
    if (!this.enabled) return false;
    const ctx = this.ensureContext();
    if (!ctx) return false;
    this.unlocked = true;
    if (ctx.state === 'suspended') {
      try {
        void ctx.resume().then(() => this.startLakeAmbienceIfReady()).catch(() => undefined);
      } catch {
        /* the cue below still schedules; some engines resume asynchronously */
      }
    } else {
      this.startLakeAmbienceIfReady();
    }
    const start = ctx.currentTime + 0.002;
    switch (cue) {
      case 'lock':
        // Low paper thump plus a short mechanical click.
        this.tone(ctx, { start, from: 150, to: 64, duration: 0.045, peak: 0.16 });
        this.noise(ctx, start, 0.018, 0.07, 2100, 1.1);
        break;
      case 'unlock':
        // A small rising release, then air.
        this.tone(ctx, { start, from: 360, to: 680, duration: 0.035, peak: 0.085 });
        this.noise(ctx, start, 0.012, 0.03, 3000, 1.4);
        break;
      case 'paper':
        // Band-passed white noise: a page turning.
        this.noise(ctx, start, 0.09, 0.055, 1500, 0.7);
        break;
      case 'tap':
        this.tone(ctx, { start, from: 190, to: 120, duration: 0.04, peak: 0.07 });
        this.noise(ctx, start, 0.012, 0.028, 2400, 1.2);
        break;
      case 'tick':
        this.noise(ctx, start, 0.008, 0.026, 2800, 1.6);
        this.tone(ctx, { start, from: 1180, to: 1180, duration: 0.02, peak: 0.022, type: 'triangle' });
        break;
    }
    return true;
  }

  /** Play a short, style-specific cue. Hover never creates or resumes audio. */
  perform(style: TactileStyle, cue: TactileGesture, index = 0): boolean {
    if (!this.enabled) return false;
    let ctx: AudioContext | null;
    if (cue === 'hover') {
      ctx = this.context;
      if (!this.unlocked || !ctx || ctx.state !== 'running') return false;
      if (ctx.currentTime - this.lastHoverAt < HOVER_INTERVAL) return false;
      this.lastHoverAt = ctx.currentTime;
    } else {
      // Non-hover cues are called from an actual UI gesture and may unlock audio.
      ctx = this.ensureContext();
      if (!ctx) return false;
      this.unlocked = true;
      if (ctx.state === 'suspended') {
        try { void ctx.resume().then(() => this.startLakeAmbienceIfReady()).catch(() => undefined); }
        catch { /* the gesture may unlock asynchronously */ }
      } else {
        this.startLakeAmbienceIfReady();
      }
    }

    const start = ctx.currentTime + 0.002;
    const noteIndex = Number.isFinite(index) ? Math.abs(Math.trunc(index)) : 0;
    const root = this.note(noteIndex);
    if (style === 'rail') this.railCue(ctx, cue, start, root, noteIndex);
    else if (style === 'film') this.filmCue(ctx, cue, start, root, noteIndex);
    else this.islandCue(ctx, cue, start, root, noteIndex);
    return true;
  }

  private note(index: number): number {
    const normalized = Number.isFinite(index) ? Math.abs(Math.trunc(index)) : 0;
    const octave = Math.floor(normalized / PENTATONIC.length);
    return PENTATONIC[normalized % PENTATONIC.length]! * 2 ** Math.min(octave, 2);
  }

  private railCue(ctx: AudioContext, cue: TactileGesture, start: number, root: number, index: number): void {
    const fifth = this.note(index + 2);
    switch (cue) {
      case 'hover':
        this.tone(ctx, { start, from: root, to: root, duration: 0.045, peak: 0.026 });
        this.noise(ctx, start, 0.009, 0.012, 2500, 1.5);
        break;
      case 'select':
        this.noise(ctx, start, 0.025, 0.035, 1700, 0.9);
        this.tone(ctx, { start: start + 0.008, from: root, to: root, duration: 0.065, peak: 0.045 });
        break;
      case 'lock':
        this.noise(ctx, start, 0.022, 0.04, 1200, 0.8);
        this.tone(ctx, { start, from: root / 2, to: root / 2, duration: 0.07, peak: 0.05 });
        break;
      case 'unlock':
        this.noise(ctx, start, 0.014, 0.025, 2100, 1.2);
        this.tone(ctx, { start, from: root, to: root, duration: 0.045, peak: 0.035 });
        this.tone(ctx, { start: start + 0.04, from: fifth, to: fifth, duration: 0.065, peak: 0.035 });
        break;
      case 'open':
        this.noise(ctx, start, 0.055, 0.035, 1450, 0.65);
        this.tone(ctx, { start: start + 0.018, from: root, to: root, duration: 0.09, peak: 0.03 });
        break;
      case 'confirm':
        this.noise(ctx, start, 0.018, 0.035, 1800, 1.1);
        this.tone(ctx, { start, from: root, to: root, duration: 0.055, peak: 0.042 });
        this.tone(ctx, { start: start + 0.055, from: fifth, to: fifth, duration: 0.075, peak: 0.035 });
        break;
      case 'tools':
        this.noise(ctx, start, 0.012, 0.03, 2000, 1.4);
        this.noise(ctx, start + 0.045, 0.012, 0.022, 2300, 1.3);
        this.tone(ctx, { start: start + 0.045, from: root, to: root, duration: 0.055, peak: 0.028 });
        break;
    }
  }

  private filmCue(ctx: AudioContext, cue: TactileGesture, start: number, root: number, index: number): void {
    const third = this.note(index + 1);
    const fifth = this.note(index + 2);
    switch (cue) {
      case 'hover':
        this.tone(ctx, { start, from: root, to: root, duration: 0.085, peak: 0.022 });
        this.tone(ctx, { start: start + 0.05, from: fifth, to: fifth, duration: 0.11, peak: 0.016 });
        break;
      case 'select':
        this.noise(ctx, start, 0.035, 0.035, 3400, 2.4);
        this.tone(ctx, { start: start + 0.018, from: root, to: root, duration: 0.1, peak: 0.035 });
        break;
      case 'lock':
        this.noise(ctx, start, 0.022, 0.025, 2600, 2.1);
        this.tone(ctx, { start, from: root, to: root, duration: 0.12, peak: 0.045 });
        this.tone(ctx, { start: start + 0.025, from: third, to: third, duration: 0.14, peak: 0.018 });
        break;
      case 'unlock':
        this.tone(ctx, { start, from: third, to: third, duration: 0.09, peak: 0.025 });
        this.tone(ctx, { start: start + 0.045, from: root, to: root, duration: 0.13, peak: 0.04 });
        break;
      case 'open':
        this.tone(ctx, { start, from: root, to: root, duration: 0.12, peak: 0.02 });
        this.tone(ctx, { start: start + 0.065, from: fifth, to: fifth, duration: 0.16, peak: 0.024 });
        break;
      case 'confirm':
        this.tone(ctx, { start, from: root, to: root, duration: 0.2, peak: 0.035 });
        this.tone(ctx, { start: start + 0.04, from: third, to: third, duration: 0.22, peak: 0.022 });
        this.tone(ctx, { start: start + 0.08, from: fifth, to: fifth, duration: 0.24, peak: 0.018 });
        break;
      case 'tools':
        this.noise(ctx, start, 0.012, 0.02, 3000, 2.6);
        this.tone(ctx, { start: start + 0.02, from: fifth, to: fifth, duration: 0.075, peak: 0.026 });
        break;
    }
  }

  private islandCue(ctx: AudioContext, cue: TactileGesture, start: number, root: number, index: number): void {
    const third = this.note(index + 1);
    const fifth = this.note(index + 2);
    switch (cue) {
      case 'hover':
        this.tone(ctx, { start, from: root, to: root, duration: 0.07, peak: 0.026, type: 'triangle' });
        break;
      case 'select':
        this.tone(ctx, { start, from: root, to: root, duration: 0.09, peak: 0.055, type: 'triangle' });
        this.tone(ctx, { start: start + 0.035, from: third, to: third, duration: 0.12, peak: 0.024, type: 'sine' });
        break;
      case 'lock':
        this.tone(ctx, { start, from: root, to: root, duration: 0.11, peak: 0.05, type: 'triangle' });
        this.tone(ctx, { start: start + 0.025, from: root / 2, to: root / 2, duration: 0.08, peak: 0.018 });
        break;
      case 'unlock':
        this.tone(ctx, { start, from: root / 2, to: root / 2, duration: 0.08, peak: 0.018 });
        this.tone(ctx, { start: start + 0.035, from: root, to: root, duration: 0.11, peak: 0.045, type: 'triangle' });
        break;
      case 'open':
        this.tone(ctx, { start, from: root, to: root, duration: 0.08, peak: 0.035, type: 'triangle' });
        this.tone(ctx, { start: start + 0.055, from: fifth, to: fifth, duration: 0.14, peak: 0.024 });
        break;
      case 'confirm':
        this.tone(ctx, { start, from: root, to: root, duration: 0.13, peak: 0.045, type: 'triangle' });
        this.tone(ctx, { start: start + 0.045, from: third, to: third, duration: 0.15, peak: 0.027 });
        this.tone(ctx, { start: start + 0.09, from: fifth, to: fifth, duration: 0.18, peak: 0.021 });
        break;
      case 'tools':
        this.tone(ctx, { start, from: root, to: root, duration: 0.07, peak: 0.034, type: 'triangle' });
        this.tone(ctx, { start: start + 0.065, from: third, to: third, duration: 0.1, peak: 0.024, type: 'triangle' });
        break;
    }
  }

  private stopScheduledSources(): void {
    for (const source of this.scheduledSources) {
      try { source.stop(); } catch { /* a source may have ended between mute and cancellation */ }
    }
    this.scheduledSources.clear();
  }

  private startLakeAmbienceIfReady(): void {
    const ctx = this.context;
    if (!this.lakeRequested || !this.enabled || !this.unlocked || !ctx || ctx.state !== 'running' || this.lakeRunning) return;
    const now = ctx.currentTime;
    try {
      // A short looping noise bed, low-passed into a soft water texture and
      // moved very gently by an inaudibly slow oscillator. Both sources share
      // the already-unlocked application context.
      const frames = Math.max(1, Math.floor(ctx.sampleRate * 2));
      const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
      const samples = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i += 1) samples[i] = (this.random() * 2 - 1) * 0.38;
      const water = ctx.createBufferSource();
      water.buffer = buffer;
      water.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(920, now);
      filter.Q.setValueAtTime(0.55, now);
      const bedGain = ctx.createGain();
      bedGain.gain.setValueAtTime(0.00115, now);
      water.connect(filter);
      filter.connect(bedGain);
      bedGain.connect(ctx.destination);

      const swell = ctx.createOscillator();
      swell.frequency.setValueAtTime(0.13, now);
      const swellGain = ctx.createGain();
      swellGain.gain.setValueAtTime(0.00042, now);
      swell.connect(swellGain);
      swellGain.connect(bedGain.gain);

      this.trackSource(water, this.lakeSources);
      this.trackSource(swell, this.lakeSources);
      water.start(now);
      swell.start(now);
      this.lakeRunning = true;
      this.scheduleLakeAccent(ctx);
    } catch {
      this.stopLakeAmbience();
    }
  }

  private scheduleLakeAccent(ctx: AudioContext): void {
    if (!this.lakeRequested || !this.enabled || !this.unlocked || !this.lakeRunning || ctx.state !== 'running') return;
    const delay = 5200 + Math.floor(this.random() * 6200);
    this.lakeTimer = setTimeout(() => {
      this.lakeTimer = null;
      if (!this.lakeRequested || !this.enabled || !this.unlocked || !this.lakeRunning || ctx.state !== 'running') return;
      this.playLakeAccent(ctx);
      this.scheduleLakeAccent(ctx);
    }, delay);
  }

  private playLakeAccent(ctx: AudioContext): void {
    const start = ctx.currentTime + 0.006;
    const index = 5 + Math.floor(this.random() * PENTATONIC.length);
    const note = this.note(index);
    if (this.random() < 0.72) {
      // A single rounded drop with a quiet lower ripple.
      this.tone(ctx, { start, from: note, to: note, duration: 0.12, peak: 0.009, type: 'sine' }, this.lakeSources);
      this.tone(ctx, { start: start + 0.08, from: note / 2, to: note / 2, duration: 0.15, peak: 0.0038 }, this.lakeSources);
      return;
    }
    // A tiny two-note bird chirp, still drawn from the shared pentatonic set.
    const answer = this.note(index + 1);
    this.tone(ctx, { start, from: note, to: note, duration: 0.075, peak: 0.007, type: 'sine' }, this.lakeSources);
    this.tone(ctx, { start: start + 0.095, from: answer, to: answer, duration: 0.10, peak: 0.0055, type: 'sine' }, this.lakeSources);
  }

  private stopLakeAmbience(): void {
    if (this.lakeTimer !== null) {
      clearTimeout(this.lakeTimer);
      this.lakeTimer = null;
    }
    for (const source of this.lakeSources) {
      try { source.stop(); } catch { /* ended sources need no further work */ }
    }
    this.lakeSources.clear();
    this.lakeRunning = false;
  }

  private ensureContext(): AudioContext | null {
    if (this.context) return this.context;
    this.context = this.createContext();
    return this.context;
  }

  private tone(ctx: AudioContext, { start, from, to, duration, peak, type = 'sine' }: ToneOptions, ...groups: Set<AudioScheduledSourceNode>[]): void {
    const oscillator = ctx.createOscillator();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(Math.max(20, from), start);
    oscillator.frequency.exponentialRampToValueAtTime(Math.max(20, to), start + duration);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(SILENT, start);
    gain.gain.exponentialRampToValueAtTime(Math.max(peak, SILENT * 2), start + 0.004);
    gain.gain.exponentialRampToValueAtTime(SILENT, start + duration);
    oscillator.connect(gain);
    gain.connect(ctx.destination);
    this.trackSource(oscillator, ...groups);
    oscillator.start(start);
    oscillator.stop(start + duration + 0.01);
  }

  private noise(ctx: AudioContext, start: number, duration: number, peak: number, frequency: number, q: number): void {
    const frames = Math.max(1, Math.floor(ctx.sampleRate * duration));
    const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let index = 0; index < frames; index += 1) {
      data[index] = (this.random() * 2 - 1) * (1 - index / frames);
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(frequency, start);
    filter.Q.setValueAtTime(q, start);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(SILENT, start);
    gain.gain.exponentialRampToValueAtTime(Math.max(peak, SILENT * 2), start + Math.min(0.012, duration * 0.3));
    gain.gain.exponentialRampToValueAtTime(SILENT, start + duration);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    this.trackSource(source);
    source.start(start);
    source.stop(start + duration + 0.01);
  }

  private trackSource(source: AudioScheduledSourceNode, ...groups: Set<AudioScheduledSourceNode>[]): void {
    const targets = groups.length ? groups : [this.scheduledSources];
    for (const group of targets) group.add(source);
    source.onended = () => { for (const group of targets) group.delete(source); };
  }
}

/** One shared engine for the whole app; the preference survives reloads. */
export const tactileSound = new TactileSound();
