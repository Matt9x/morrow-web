import { describe, expect, it, vi } from 'vitest';
import {
  TACTILE_STORAGE_KEY,
  TactileSound,
  readSoundEnabled,
  writeSoundEnabled,
  type SoundStorage,
} from './tactile-sound.ts';

function memoryStorage(initial: Record<string, string> = {}): SoundStorage {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  };
}

function fakeAudio() {
  const counts = { oscillators: 0, buffers: 0, sources: 0, resumed: 0, suspended: 0, cancelled: 0 };
  const oscillatorTypes: string[] = [];
  const state = { value: 'running' as AudioContextState };
  const param = () => ({
    setValueAtTime: () => undefined,
    exponentialRampToValueAtTime: () => undefined,
    linearRampToValueAtTime: () => undefined,
  });
  const context = {
    get state() { return state.value; },
    currentTime: 0,
    sampleRate: 8000,
    destination: {},
    resume: async () => { counts.resumed += 1; state.value = 'running'; },
    suspend: async () => { counts.suspended += 1; state.value = 'suspended'; },
    createOscillator: () => {
      counts.oscillators += 1;
      const oscillator = {
        type: 'sine' as OscillatorType,
        frequency: param(),
        connect: () => undefined,
        start: () => undefined,
        stop: (when?: number) => { if (when === undefined) counts.cancelled += 1; },
        addEventListener: () => undefined,
      };
      Object.defineProperty(oscillator, 'type', { get: () => oscillatorTypes.at(-1) ?? 'sine', set: (value: string) => { oscillatorTypes.push(value); } });
      return oscillator;
    },
    createGain: () => ({ gain: param(), connect: () => undefined }),
    createBiquadFilter: () => ({ type: 'bandpass' as BiquadFilterType, frequency: param(), Q: param(), connect: () => undefined }),
    createBuffer: (_channels: number, frames: number) => {
      counts.buffers += 1;
      return { getChannelData: () => new Float32Array(frames) };
    },
    createBufferSource: () => {
      counts.sources += 1;
      return { buffer: null, loop: false, connect: () => undefined, start: () => undefined,
        stop: (when?: number) => { if (when === undefined) counts.cancelled += 1; }, addEventListener: () => undefined };
    },
  };
  return { context: context as unknown as AudioContext, counts, oscillatorTypes, state };
}

describe('触感音效引擎', () => {
  it('默认开启，只有明确关闭才静音', () => {
    expect(readSoundEnabled(memoryStorage())).toBe(true);
    expect(readSoundEnabled(memoryStorage({ [TACTILE_STORAGE_KEY]: 'off' }))).toBe(false);
    expect(readSoundEnabled(null)).toBe(true);
  });

  it('关闭后写入持久偏好，且不再创建振荡器或噪声缓冲', () => {
    const storage = memoryStorage();
    const audio = fakeAudio();
    const sound = new TactileSound({ storage, createContext: () => audio.context });
    sound.setEnabled(false);

    expect(storage.getItem(TACTILE_STORAGE_KEY)).toBe('off');
    expect(sound.play('lock')).toBe(false);
    expect(audio.counts.oscillators).toBe(0);
    expect(audio.counts.buffers).toBe(0);
    expect(audio.counts.sources).toBe(0);
  });

  it('重新开启后能发声，且上锁音同时包含音调与纸面噪声', () => {
    const storage = memoryStorage({ [TACTILE_STORAGE_KEY]: 'off' });
    const audio = fakeAudio();
    const sound = new TactileSound({ storage, createContext: () => audio.context });
    expect(sound.enabled).toBe(false);

    sound.setEnabled(true);
    expect(storage.getItem(TACTILE_STORAGE_KEY)).toBe('on');
    expect(sound.play('lock')).toBe(true);
    expect(audio.counts.oscillators).toBeGreaterThan(0);
    expect(audio.counts.buffers).toBeGreaterThan(0);
  });

  it('没有 Web Audio 时安静失败，不抛错', () => {
    const sound = new TactileSound({ storage: memoryStorage(), createContext: () => null });
    expect(sound.play('paper')).toBe(false);
    expect(() => sound.setEnabled(false)).not.toThrow();
  });

  it('偏好写入失败也不影响当前会话发声', () => {
    const broken: SoundStorage = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
    };
    const audio = fakeAudio();
    const sound = new TactileSound({ storage: broken, createContext: () => audio.context });
    expect(sound.enabled).toBe(true);
    expect(() => sound.setEnabled(false)).not.toThrow();
    expect(sound.play('lock')).toBe(false);
    writeSoundEnabled(broken, true);
  });

  it('hover 在真实解锁前不创建或恢复 AudioContext，并按节奏限流', async () => {
    const audio = fakeAudio();
    let created = 0;
    const sound = new TactileSound({ storage: memoryStorage(), createContext: () => { created += 1; return audio.context; } });
    expect(sound.perform('rail', 'hover', 2)).toBe(false);
    expect(created).toBe(0);
    expect(audio.counts.resumed).toBe(0);

    await sound.resume();
    expect(created).toBe(1);
    expect(sound.perform('rail', 'hover', 2)).toBe(true);
    expect(sound.perform('rail', 'hover', 3)).toBe(false);
    Object.defineProperty(audio.context, 'currentTime', { value: 0.13 });
    expect(sound.perform('rail', 'hover', 3)).toBe(true);
    expect(audio.counts.resumed).toBe(0);
  });

  it('三种旅行风格给确认动作不同的音色编排', () => {
    const rail = fakeAudio();
    const film = fakeAudio();
    const island = fakeAudio();
    const railSound = new TactileSound({ storage: memoryStorage(), createContext: () => rail.context });
    const filmSound = new TactileSound({ storage: memoryStorage(), createContext: () => film.context });
    const islandSound = new TactileSound({ storage: memoryStorage(), createContext: () => island.context });

    expect(railSound.perform('rail', 'confirm', 1)).toBe(true);
    expect(filmSound.perform('film', 'confirm', 1)).toBe(true);
    expect(islandSound.perform('island', 'confirm', 1)).toBe(true);
    expect(rail.counts.buffers).toBeGreaterThan(0);
    expect(film.counts.oscillators).toBe(3);
    expect(film.counts.buffers).toBe(0);
    expect(island.counts.oscillators).toBe(3);
    expect(island.oscillatorTypes).toContain('triangle');
    expect(film.oscillatorTypes).not.toContain('triangle');
  });

  it('静音会取消已排定的音源，重新开启不会恢复或补播', () => {
    const storage = memoryStorage();
    const audio = fakeAudio();
    const sound = new TactileSound({ storage, createContext: () => audio.context });
    expect(sound.perform('film', 'confirm')).toBe(true);
    const beforeMute = audio.counts.oscillators;
    sound.setEnabled(false);
    expect(audio.counts.cancelled).toBeGreaterThan(0);
    expect(sound.perform('film', 'confirm')).toBe(false);
    sound.setEnabled(true);
    expect(audio.counts.oscillators).toBe(beforeMute);
    expect(audio.counts.resumed).toBe(0);
    expect(sound.perform('film', 'hover')).toBe(false);
  });

  it('湖面环境声在请求早于手势时保持静默，解锁后复用同一个共享 context', async () => {
    const audio = fakeAudio();
    let created = 0;
    const sound = new TactileSound({ storage: memoryStorage(), createContext: () => { created += 1; return audio.context; } });

    sound.setLakeAmbience(true);
    expect(created).toBe(0);
    expect(audio.counts.buffers).toBe(0);
    await sound.resume();
    expect(created).toBe(1);
    expect(audio.counts.buffers).toBe(1);
    expect(audio.counts.sources).toBe(1);
    const sourceCount = audio.counts.sources;
    const oscillatorCount = audio.counts.oscillators;
    sound.setLakeAmbience(true);
    await sound.resume();
    await sound.resume();
    expect(audio.counts.sources).toBe(sourceCount);
    expect(audio.counts.oscillators).toBe(oscillatorCount);
    sound.setLakeAmbience(false);
    expect(audio.counts.cancelled).toBeGreaterThan(0);
  });

  it('静音或关闭湖面声会清除循环声源和唯一计时器，解除静音不自动重启', async () => {
    vi.useFakeTimers();
    try {
      const audio = fakeAudio();
      let created = 0;
      const sound = new TactileSound({ storage: memoryStorage(), createContext: () => { created += 1; return audio.context; } });
      sound.setEnabled(false);
      sound.setLakeAmbience(true);
      await sound.resume();
      expect(created).toBe(0);
      expect(audio.counts.sources).toBe(0);

      sound.setEnabled(true);
      await sound.resume();
      expect(audio.counts.sources).toBe(0);
      sound.setLakeAmbience(true);
      expect(audio.counts.sources).toBe(1);
      expect(vi.getTimerCount()).toBe(1);
      const createdSources = audio.counts.sources;
      await sound.resume();
      expect(audio.counts.sources).toBe(createdSources);
      expect(vi.getTimerCount()).toBe(1);

      sound.setLakeAmbience(false);
      expect(audio.counts.cancelled).toBeGreaterThan(0);
      expect(vi.getTimerCount()).toBe(0);
      sound.setLakeAmbience(true);
      expect(vi.getTimerCount()).toBe(1);
      const restartedSources = audio.counts.sources;

      sound.setEnabled(false);
      expect(audio.counts.cancelled).toBeGreaterThan(0);
      expect(vi.getTimerCount()).toBe(0);
      sound.setEnabled(true);
      await sound.resume();
      expect(audio.counts.sources).toBe(restartedSources);
      expect(vi.getTimerCount()).toBe(0);
      sound.setLakeAmbience(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
