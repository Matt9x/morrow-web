import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { createCacheNames, swClassify, type SwRouteInput } from './sw-routing.ts';
import { buildServiceWorkerScript, type PwaBuildManifest } from './pwa-plugin.ts';

const scopeUrl = 'https://example.com/';
const pagesScope = 'https://example.com/morrow-web/';
const precachePaths = ['index.html', 'assets/index-abc.js', 'assets/index-def.css', 'icons/icon-192.png'];

function classify(overrides: Partial<SwRouteInput> & { url: string }): ReturnType<typeof swClassify> {
  return swClassify({ scopeUrl, precachePaths, ...overrides });
}

describe('swClassify: Precache / Runtime / Network-Only rules', () => {
  it('routes only listed build shell items to precache', () => {
    expect(classify({ url: 'https://example.com/assets/index-abc.js' }).strategy).toBe('precache');
    expect(classify({ url: 'https://example.com/assets/index-def.css' }).cache).toBe('precache');
    expect(classify({ url: 'https://example.com/icons/icon-192.png' }).strategy).toBe('precache');
    // Same filename under another scope is not in that scope's precache list.
    expect(classify({ url: 'https://example.com/assets/other-lazy.js' }).strategy).toBe('runtime');
  });

  it('routes .glb, .webp, fonts and lazy chunks to Runtime Cache-First within scope', () => {
    expect(classify({ url: 'https://example.com/assets/hangzhou-123.glb' }).reason).toBe('model-runtime-cache-first');
    expect(classify({ url: 'https://example.com/assets/rail-123.webp' }).reason).toBe('webp-runtime-cache-first');
    expect(classify({ url: 'https://example.com/assets/LakeWorld-999.js' }).strategy).toBe('runtime');
    expect(classify({ url: 'https://example.com/assets/cjk-font-123.woff2' }).strategy).toBe('runtime');

    const pages = swClassify({ url: 'https://example.com/morrow-web/assets/chengdu-1.glb', scopeUrl: pagesScope, precachePaths });
    expect(pages.strategy).toBe('runtime');
    expect(pages.cache).toBe('runtime');
  });

  it('strictly classifies /api/*, /_AMapService/*, SSE, cross-origin, non-GET and Range as Network-Only', () => {
    const networkUrls = [
      'https://example.com/api/health',
      'https://example.com/api/weather?city=%E6%9D%AD%E5%B7%9E',
      'https://example.com/api/plan-runs/abc/events',
      'https://example.com/api%2fweather',
      'https://example.com/_AMapService/v3/direction/driving',
      'https://example.com/_AMapService',
      'https://example.com/events',
      'https://example.com/stream/plan',
      'https://example.com/custom?sse=1',
      'https://example.com/sw.js',
      'https://example.com/manifest.webmanifest',
      'https://example.com/pwa-manifest.json',
      'https://example.com/unknown-private-endpoint',
    ];
    for (const url of networkUrls) {
      const c = classify({ url });
      expect(c.strategy, url).toBe('network-only');
      expect(c.cache, url).toBe('none');
    }

    // Scoped API/AMap/SW paths under /morrow-web/ are also network-only.
    for (const path of ['/morrow-web/api/health', '/morrow-web/_AMapService/v3', '/morrow-web/sw.js', '/morrow-web/manifest.webmanifest']) {
      const c = swClassify({ url: `https://example.com${path}`, scopeUrl: pagesScope, precachePaths });
      expect(c.strategy, path).toBe('network-only');
    }

    // Cross-origin (AMap REST, LLM endpoints, CDNs) even if URL looks like .glb/.webp.
    for (const url of ['https://restapi.amap.com/v3/weather/weatherInfo', 'https://model.example.com/v1/chat/completions', 'https://cdn.example.com/asset.webp']) {
      expect(classify({ url }).strategy).toBe('network-only');
    }

    // Non-GET methods never enter cache logic.
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      expect(classify({ url: 'https://example.com/assets/hangzhou-123.glb', method }).strategy).toBe('network-only');
    }

    // SSE Accept header and HTTP Range requests bypass SW caching.
    expect(classify({ url: 'https://example.com/assets/index-abc.js', accept: 'text/event-stream' }).strategy).toBe('network-only');
    expect(classify({ url: 'https://example.com/assets/hangzhou-123.glb', range: 'bytes=0-1023' }).strategy).toBe('network-only');
    expect(classify({ url: 'https://example.com/assets/index-abc.js', destination: 'eventsource' }).strategy).toBe('network-only');
  });

  it('routes document navigations to network-first shell fallback without trapping API navigations', () => {
    expect(classify({ url: 'https://example.com/?view=rail', mode: 'navigate', destination: 'document' }).strategy).toBe('navigation');
    expect(classify({ url: 'https://example.com/api/health', mode: 'navigate', destination: 'document' }).strategy).toBe('network-only');
    expect(classify({ url: 'https://example.com/api/stream', mode: 'navigate' }).strategy).toBe('network-only');
  });
});

// --- In-memory SW runtime harness executing the actual generated sw.js ---
type FakeReq = { url: string; method: string; mode?: string; destination?: string; headers: Headers };

class MemoryCache {
  store = new Map<string, Response>();
  putSpy = vi.fn();
  constructor(private fetchImpl: (input: unknown) => Promise<Response>) {}
  keyOf(input: unknown): string { return typeof input === 'string' ? input : (input as { url: string }).url; }
  async addAll(inputs: unknown[]): Promise<void> {
    // Browser Cache.addAll is atomic: reject without partial writes on any non-2xx/fetch failure.
    const responses = await Promise.all(inputs.map(i => this.fetchImpl(i)));
    for (let i = 0; i < responses.length; i++) {
      if (!responses[i]!.ok) throw new Error('addAll failed');
    }
    for (let i = 0; i < responses.length; i++) this.store.set(this.keyOf(inputs[i]), responses[i]!.clone());
  }
  async match(input: unknown): Promise<Response | undefined> {
    const hit = this.store.get(this.keyOf(input));
    return hit ? hit.clone() : undefined;
  }
  async put(input: unknown, response: Response): Promise<void> {
    this.putSpy(this.keyOf(input), response);
    this.store.set(this.keyOf(input), response);
  }
  async keys(): Promise<Array<{ url: string }>> {
    return [...this.store.keys()].map(url => ({ url }));
  }
  async delete(input: unknown): Promise<boolean> {
    return this.store.delete(this.keyOf(input));
  }
}

function createSwHarness(scope: string, manifest: PwaBuildManifest) {
  const caches = new Map<string, MemoryCache>();
  let networkOffline = false;
  let swFetchCount = 0;
  const routes = new Map<string, { status?: number; body?: string }>();
  routes.set(new URL(manifest.appShell, scope).href, { body: '<html><div id="root"></div></html>' });

  const networkFetch = async (input: unknown): Promise<Response> => {
    const url = typeof input === 'string' ? input : (input as { url: string }).url;
    if (networkOffline) throw new TypeError('Failed to fetch (offline)');
    const preset = routes.get(url);
    const isModel = url.endsWith('.glb');
    const body = preset?.body ?? (isModel ? `GLB-BYTES:${url}` : `SHELL-BYTES:${url}`);
    return new Response(body, { status: preset?.status ?? 200, headers: { 'content-type': isModel ? 'model/gltf-binary' : 'text/plain' } });
  };

  const listeners: Record<string, Array<(event: unknown) => void>> = {};
  const skipWaiting = vi.fn().mockResolvedValue(undefined);
  const claim = vi.fn().mockResolvedValue(undefined);
  const selfMock = {
    location: { href: new URL('sw.js', scope).href },
    registration: { scope },
    clients: { claim },
    skipWaiting,
    addEventListener(type: string, fn: (event: unknown) => void) {
      (listeners[type] ||= []).push(fn);
    },
  };

  const cacheStorage = {
    openCount: 0,
    open: async (name: string) => {
      cacheStorage.openCount++;
      if (!caches.has(name)) caches.set(name, new MemoryCache(networkFetch));
      return caches.get(name)!;
    },
    keys: async () => [...caches.keys()],
    delete: async (name: string) => caches.delete(name),
  };

  const source = buildServiceWorkerScript(manifest);
  vm.runInNewContext(source, {
    self: selfMock, caches: cacheStorage, fetch: (...args: unknown[]) => { swFetchCount++; return networkFetch(args[0]); },
    Request, Response, URL, Headers, Promise, Object, Array, JSON, Error, TypeError, console: { log() {}, warn() {} },
  }, { filename: 'sw.js' });

  async function fireLifecycle(type: 'install' | 'activate' | 'message', eventData?: unknown): Promise<void> {
    let wait: Promise<unknown> = Promise.resolve();
    for (const fn of listeners[type] ?? []) {
      fn({ data: eventData, waitUntil(p: Promise<unknown>) { wait = Promise.resolve(p); } });
    }
    await wait;
  }

  async function dispatchFetch(req: { url: string; method?: string; mode?: string; destination?: string; accept?: string; range?: string | null }): Promise<{ responded: boolean; response: Response | null }> {
    const headers = new Headers();
    if (req.accept) headers.set('accept', req.accept);
    if (req.range) headers.set('range', req.range);
    const request: FakeReq = { url: req.url, method: req.method ?? 'GET', mode: req.mode, destination: req.destination, headers };
    const box: { responded: boolean; promise: Promise<Response> | null } = { responded: false, promise: null };
    for (const fn of listeners.fetch ?? []) {
      fn({
        request,
        respondWith(p: Promise<Response>) { box.responded = true; box.promise = Promise.resolve(p); },
      });
    }
    return { responded: box.responded, response: box.promise ? await box.promise : null };
  }

  return {
    caches, cacheStorage, skipWaiting, claim, swFetchCount: () => swFetchCount,
    setOffline: (v: boolean) => { networkOffline = v; },
    setRoute: (path: string, status: number, body?: string) => routes.set(new URL(path, scope).href, { status, body }),
    fireLifecycle, dispatchFetch,
  };
}

describe('generated zero-dependency Service Worker runtime', () => {
  const baseManifest: PwaBuildManifest = {
    buildId: 'testbuild01', base: '/', appShell: 'index.html',
    precache: ['index.html', 'assets/index-abc.js', 'assets/index-def.css', 'icons/icon-192.png'],
    precacheBytes: 500_000, maxRuntimeEntries: 4,
  };

  it('precaches only light shell at install (no skipWaiting), never intercepts /api or SSE, caches .glb on demand Cache-First', async () => {
    const h = createSwHarness('https://example.com/', baseManifest);
    await h.fireLifecycle('install');
    expect(h.skipWaiting).not.toHaveBeenCalled(); // never auto-skipWaiting
    const { precache, runtime } = createCacheNames(baseManifest.buildId);
    const shellCache = h.caches.get(precache)!;
    expect(shellCache).toBeDefined();
    expect([...shellCache.store.keys()].some(k => k.endsWith('index.html'))).toBe(true);
    expect([...shellCache.store.keys()].some(k => /\.(glb|webp)$/.test(k))).toBe(false);

    // Runtime Cache-First for a single .glb: cached after first fetch, works offline without refetch, other cities NOT cached.
    const model1 = 'https://example.com/assets/hangzhou-123.glb';
    const model2 = 'https://example.com/assets/chengdu-123.glb';
    expect(h.caches.get(runtime)).toBeUndefined(); // nothing runtime-cached at install

    const r1 = await h.dispatchFetch({ url: model1 });
    expect(r1.responded).toBe(true);
    expect(await r1.response!.text()).toContain('GLB-BYTES');
    expect(h.caches.get(runtime)!.store.has(model1)).toBe(true);
    expect(h.caches.get(runtime)!.store.has(model2)).toBe(false);

    h.setOffline(true);
    const r1Offline = await h.dispatchFetch({ url: model1 });
    expect(r1Offline.responded && r1Offline.response!.status === 200).toBe(true);
    // Uncached city model offline is not fabricated and not served from precache.
    await expect(h.dispatchFetch({ url: model2 }).then(r => r.response)).rejects.toThrow();

    // Strict Network-Only for /api/* and SSE: respondWith never called, caches never opened.
    const openBefore = h.cacheStorage.openCount;
    for (const req of [
      { url: 'https://example.com/api/health' },
      { url: 'https://example.com/api/weather?city=hz' },
      { url: 'https://example.com/api/plan-runs/1', accept: 'text/event-stream' },
      { url: 'https://example.com/_AMapService/v3/config' },
      { url: 'https://restapi.amap.com/v3/weather' },
    ]) {
      const result = await h.dispatchFetch(req);
      expect(result.responded, req.url).toBe(false);
      expect(result.response, req.url).toBeNull();
    }
    expect(h.cacheStorage.openCount).toBe(openBefore); // SW didn't even open CacheStorage for excluded requests
    for (const c of h.caches.values()) for (const key of c.store.keys()) expect(key).not.toContain('/api/');

    // Navigation offline returns cached app shell.
    const navOffline = await h.dispatchFetch({ url: 'https://example.com/morrow-web/?view=rail', mode: 'navigate', destination: 'document' });
    expect(navOffline.responded).toBe(true);
    expect(await navOffline.response!.text()).toContain('<div id="root"></div>');

    // Online navigation returns fresh network HTML instead of stale precached HTML.
    h.setOffline(false);
    h.setRoute('/', 200, '<html>fresh-network-html</html>');
    const navOnline = await h.dispatchFetch({ url: 'https://example.com/', mode: 'navigate' });
    expect(await navOnline.response!.text()).toContain('fresh-network-html');

    // SKIP_WAITING only on explicit message.
    await h.fireLifecycle('message', { type: 'OTHER_MESSAGE' });
    expect(h.skipWaiting).not.toHaveBeenCalled();
    await h.fireLifecycle('message', { type: 'SKIP_WAITING' });
    expect(h.skipWaiting).toHaveBeenCalledTimes(1);
  });

  it('activate evicts superseded versioned caches while preserving current and unrelated caches; install failure is atomic', async () => {
    const h = createSwHarness('https://example.com/', baseManifest);
    const names = createCacheNames(baseManifest.buildId);
    h.caches.set('morrow-precache-oldbuild', new MemoryCache(async () => new Response('x')));
    h.caches.set('morrow-runtime-oldbuild', new MemoryCache(async () => new Response('x')));
    h.caches.set('some-other-library-cache', new MemoryCache(async () => new Response('x')));

    await h.fireLifecycle('install');
    await h.fireLifecycle('activate');
    expect(h.caches.has('morrow-precache-oldbuild')).toBe(false);
    expect(h.caches.has('morrow-runtime-oldbuild')).toBe(false);
    expect(h.caches.has(names.precache)).toBe(true);
    expect(h.caches.has('some-other-library-cache')).toBe(true); // never purge unrelated origin caches
    expect(h.claim).toHaveBeenCalledTimes(1);

    // Failed shell fetch during a new version's install rejects and leaves no partial cache entries.
    const brokenManifest = { ...baseManifest, buildId: 'brokenbuild99' };
    const badSource = buildServiceWorkerScript(brokenManifest);
    void badSource;
    h.setRoute('assets/index-def.css', 503, 'Service Unavailable');
    const h2 = createSwHarness('https://example.com/', brokenManifest);
    h2.setRoute('assets/index-def.css', 503, 'Service Unavailable');
    await expect(h2.fireLifecycle('install')).rejects.toThrow();
    expect(h2.caches.get(createCacheNames('brokenbuild99').precache)?.store.size ?? 0).toBe(0);
  });

  it('works identically under GitHub Pages /morrow-web/ scope (URLs resolved relative to registration.scope)', async () => {
    const scope = 'https://matt9x.github.io/morrow-web/';
    const manifest: PwaBuildManifest = {
      ...baseManifest, base: '/morrow-web/',
      precache: ['index.html', 'assets/index-abc.js', 'icons/icon-192.png'],
    };
    const h = createSwHarness(scope, manifest);
    await h.fireLifecycle('install');
    const precacheCache = h.caches.get(createCacheNames(manifest.buildId).precache)!;
    expect(precacheCache.store.has('https://matt9x.github.io/morrow-web/index.html')).toBe(true);
    expect(precacheCache.store.has('https://matt9x.github.io/morrow-web/assets/index-abc.js')).toBe(true);

    // Scoped assets match precache/runtime; root-level foreign path is not precached.
    const glb = await h.dispatchFetch({ url: 'https://matt9x.github.io/morrow-web/assets/suzhou-77.glb' });
    expect(glb.responded).toBe(true);
    h.setOffline(true);
    expect((await h.dispatchFetch({ url: 'https://matt9x.github.io/morrow-web/assets/suzhou-77.glb' })).response!.status).toBe(200);

    // API under both root and scoped prefix is strictly network-only.
    for (const u of ['https://matt9x.github.io/morrow-web/api/weather', 'https://matt9x.github.io/api/weather']) {
      expect((await h.dispatchFetch({ url: u })).responded).toBe(false);
    }

    const nav = await h.dispatchFetch({ url: 'https://matt9x.github.io/morrow-web/?view=island', mode: 'navigate', destination: 'document' });
    expect(nav.responded).toBe(true);
    expect(await nav.response!.text()).toContain('id="root"');
  });
});
