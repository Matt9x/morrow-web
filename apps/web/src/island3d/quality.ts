export type Quality = 'auto' | 'compact' | 'basic' | 'full';

export function lowerQuality(current: Quality, seconds: number): Quality {
  if (current === 'auto') return seconds >= .5 ? 'basic' : 'compact';
  return current === 'compact' ? 'basic' : current;
}

/** Ignore background pauses, but respond promptly to consecutive long stalls. */
export function monitorFrameRate(limit = .046) {
  let frames = 0, slow = 0, windows = 0, stalled = 0, frozen = 0;
  return (seconds: number, sampling: boolean) => {
    if (!sampling || !Number.isFinite(seconds) || seconds <= 0 || seconds >= 2) {
      frames = slow = windows = stalled = frozen = 0;
      return false;
    }
    // A stalled software renderer can take several seconds to fill even one window.
    stalled = seconds > .15 ? stalled + 1 : 0;
    frozen = seconds >= .5 ? frozen + 1 : 0;
    if (stalled === 4 || frozen === 2) return true;
    // Start the first window at a slow submission, independent of how long
    // the island was idle before the user started interacting.
    if (!frames && !windows && seconds <= limit) return false;
    if (seconds > limit) slow++;
    if (++frames < 8) return false;
    windows = slow >= 6 ? windows + 1 : 0;
    frames = slow = 0;
    return windows === 2;
  };
}
