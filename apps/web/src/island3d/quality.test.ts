import { describe, expect, it } from 'vitest';
import { lowerQuality, monitorFrameRate } from './quality';

describe('island adaptive quality', () => {
  it('reacts to two consecutive half-second stalls before a full window elapses', () => {
    const frame = monitorFrameRate();
    expect(frame(.55, true)).toBe(false);
    expect(frame(.03, true)).toBe(false);
    expect(frame(.55, true)).toBe(false);
    expect(frame(.52, true)).toBe(true);
    expect(lowerQuality('auto', .52)).toBe('basic');
    expect(lowerQuality('full', .52)).toBe('full');
  });

  it('retains compact effects near 20 fps but simplifies them below 14 fps', () => {
    const frame = monitorFrameRate(.07);
    expect(lowerQuality('auto', .06)).toBe('compact');
    for (let i = 0; i < 32; i++) expect(frame(.05, true)).toBe(false);
    for (let i = 0; i < 15; i++) expect(frame(.09, true)).toBe(false);
    expect(frame(.09, true)).toBe(true);
    expect(lowerQuality('compact', .09)).toBe('basic');
  });

  it('detects two full slow windows regardless of the number of preceding healthy frames', () => {
    for (let prefix = 0; prefix < 8; prefix++) {
      const frame = monitorFrameRate();
      for (let i = 0; i < prefix; i++) expect(frame(1 / 30, true)).toBe(false);
      const slow = Array.from({length: 16}, () => frame(.07, true));
      expect(slow.indexOf(true), `healthy prefix ${prefix}`).toBe(15);
    }
  });

  it('lowers quality after two consecutive slow windows, never on a single spike', () => {
    const frame = monitorFrameRate();
    expect(frame(.2, true)).toBe(false);
    for (let i = 0; i < 31; i++) expect(frame(1 / 30, true)).toBe(false);
    for (let i = 0; i < 15; i++) expect(frame(1 / 15, true)).toBe(false);
    expect(frame(1 / 15, true)).toBe(true);
  });

  it('responds to sustained sub-7 fps rendering without ignoring every stalled frame', () => {
    const frame = monitorFrameRate();
    expect([.7, .4, .8, .6].map(dt => frame(dt, true))).toEqual([false, false, false, true]);
  });

  it('discards hidden, reduced-motion and interrupted windows and resets after recovery', () => {
    for (const pause of [0, 2, NaN, Infinity, -1]) {
      const frame = monitorFrameRate();
      for (let i = 0; i < 15; i++) expect(frame(.1, true)).toBe(false);
      expect(frame(pause, true)).toBe(false);
      for (let i = 0; i < 8; i++) expect(frame(.1, true)).toBe(false);
      for (let i = 0; i < 8; i++) expect(frame(1 / 30, true)).toBe(false);
      for (let i = 0; i < 8; i++) expect(frame(.1, true)).toBe(false);
      expect(frame(.1, false)).toBe(false);
      for (let i = 0; i < 8; i++) expect(frame(.1, true)).toBe(false);
    }
  });
});
