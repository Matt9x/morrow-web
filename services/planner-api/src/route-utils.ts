import { z } from 'zod';

export const departureTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export function transitDeparture(mode: string, time?: string): string | undefined {
  // Legacy clients omit the transit departure. Record the clock actually requested.
  return mode === 'transit' ? time ?? '09:00' : undefined;
}

export function queryKey(from: string, to: string, mode: string, date: string | null, time?: string): string {
  return JSON.stringify([from, to, mode, date, time ?? null]);
}

type SlotWaiter = {
  signal: AbortSignal;
  wake: () => void;
  reject: (reason: unknown) => void;
};

/**
 * Abort-aware semaphore: queued callers reject promptly on AbortSignal without executing `action`.
 * Released slots hand ownership straight to the next non-aborted waiter; a woken waiter still runs
 * inside try/finally so its slot is never leaked if its signal aborts during handoff.
 */
export function createSemaphore(max: number) {
  const limit = Math.max(1, Math.floor(max));
  let active = 0;
  const queue: SlotWaiter[] = [];

  const release = () => {
    while (queue.length) {
      const next = queue.shift()!;
      if (next.signal.aborted) { next.reject(next.signal.reason ?? new Error('ABORTED')); continue; }
      next.wake();
      return; // active unchanged: slot ownership moved to `next`
    }
    active--;
  };

  async function run<T>(signal: AbortSignal, action: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    if (active < limit) {
      active++;
      try { signal.throwIfAborted(); return await action(); }
      finally { release(); }
    }

    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const index = queue.indexOf(waiter);
        if (index >= 0) queue.splice(index, 1);
        reject(signal.reason ?? new Error('ABORTED'));
      };
      const waiter: SlotWaiter = {
        signal,
        wake: () => { signal.removeEventListener('abort', onAbort); resolve(); },
        reject: (reason: unknown) => { signal.removeEventListener('abort', onAbort); reject(reason); },
      };
      queue.push(waiter);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try { signal.throwIfAborted(); return await action(); }
    finally { release(); }
  }

  return { run };
}
