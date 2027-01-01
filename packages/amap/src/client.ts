import { AmapError, NetworkError, classifyAmapFailure } from './errors.ts';

export const AMAP_ORIGIN = 'https://restapi.amap.com';
const PLACE_TTL_MS = 24 * 60 * 60 * 1000;
export { PLACE_TTL_MS };

export type AmapClientConfig = {
  key: string;
  securityCode?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  /** Shared hook for cross-request QPS pacing. Called before every HTTP attempt, including retries. */
  beforeRequest?: (signal: AbortSignal) => Promise<void>;
};

export function placeTtlMs() { return PLACE_TTL_MS; }

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason ?? new Error('ABORTED')); return; }
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(signal.reason ?? new Error('ABORTED')); };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Pace every HTTP attempt, including retries, geocoding and the two weather requests. */
export function createAmapPacer(qps: number): NonNullable<AmapClientConfig['beforeRequest']> {
  const interval = Number.isFinite(qps) && qps > 0 ? 1000 / qps : 0;
  let nextStart = 0;
  let queue = Promise.resolve();
  return signal => {
    const scheduled = queue.then(async () => {
      signal.throwIfAborted();
      await sleep(Math.ceil(nextStart - performance.now()), signal);
      signal.throwIfAborted();
      nextStart = performance.now() + interval;
    });
    queue = scheduled.catch(() => undefined);
    return scheduled;
  };
}

function retryAfterMs(response: Response): number | undefined {
  const raw = response.headers?.get?.('retry-after');
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 15_000);
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.max(0, Math.min(at - Date.now(), 15_000)) : undefined;
}

export async function requestAmap(
  client: AmapClientConfig,
  path: string,
  params: Record<string, string | number | undefined>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  if (typeof client.key !== 'string' || !client.key.trim()) throw new AmapError('MAP_UNAVAILABLE');
  signal.throwIfAborted();
  const base = client.baseUrl ?? AMAP_ORIGIN;
  const url = new URL(path, base.endsWith('/') ? base : `${base}/`);
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') url.searchParams.set(name, String(value));
  }
  url.searchParams.set('key', client.key.trim());
  if (client.securityCode) url.searchParams.set('jscode', client.securityCode);

  const fetchImpl = client.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
  const maxRetries = Math.max(0, Math.min(client.maxRetries ?? 2, 5));
  const baseDelay = client.retryBaseDelayMs ?? 300;

  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    if (client.beforeRequest) await client.beforeRequest(signal);
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'GET', signal, headers: { accept: 'application/json' }, mode: 'cors', credentials: 'omit',
        redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
      });
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? new Error('ABORTED');
      if (error instanceof AmapError && !error.retryable) throw error;
      if (attempt < maxRetries) { await sleep(baseDelay * 2 ** attempt, signal); continue; }
      throw new NetworkError();
    }

    let body: Record<string, unknown> | null = null;
    try { body = await response.json() as Record<string, unknown>; } catch { body = null; }

    if (!response.ok) {
      const failure = body && typeof body === 'object'
        ? classifyAmapFailure(body, response.status)
        : classifyAmapFailure({ infocode: response.status === 429 ? '10044' : undefined }, response.status);
      if (failure.retryable && attempt < maxRetries) {
        await sleep(retryAfterMs(response) ?? baseDelay * 2 ** attempt, signal);
        continue;
      }
      throw failure;
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AmapError('MAP_BAD_RESPONSE', { httpStatus: response.status });
    if (body.status !== '1') {
      const failure = classifyAmapFailure(body, response.status);
      if (failure.retryable && failure.code === 'MAP_RATE_LIMITED' && attempt < maxRetries) {
        await sleep(baseDelay * 2 ** attempt, signal);
        continue;
      }
      throw failure;
    }
    return body;
  }
}
