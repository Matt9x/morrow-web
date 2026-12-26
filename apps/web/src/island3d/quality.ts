/** Two consecutive windows below ~22 fps. Ignore background pauses and static frames. */
export function monitorFrameRate() {
  let frames = 0, slow = 0, windows = 0, stalled = 0;
  return (seconds: number, sampling: boolean) => {
    if (!sampling || !Number.isFinite(seconds) || seconds <= 0 || seconds >= 2) {
      frames = slow = windows = stalled = 0;
      return false;
    }
    // A stalled software renderer can take several seconds to fill even one window.
    stalled = seconds > .15 ? stalled + 1 : 0;
    if (stalled === 4) return true;
    // Start the first window at a slow submission, independent of how long
    // the island was idle before the user started interacting.
    if (!frames && !windows && seconds <= .046) return false;
    if (seconds > .046) slow++;
    if (++frames < 8) return false;
    windows = slow >= 6 ? windows + 1 : 0;
    frames = slow = 0;
    return windows === 2;
  };
}
