export type SwRouteStrategy = 'precache' | 'runtime' | 'runtime-assets' | 'navigation' | 'network-only';

export type SwClassification = {
  strategy: SwRouteStrategy;
  cache: 'precache' | 'runtime' | 'runtime-assets' | 'none';
  reason: string;
};

export type SwRouteInput = {
  url: string;
  method?: string;
  mode?: string;
  destination?: string;
  accept?: string;
  range?: string | null;
  /** Service Worker registration scope URL (must end with '/'). */
  scopeUrl: string;
  /** Relative paths inside scope that belong to the install-time light shell. */
  precachePaths: readonly string[];
};

/**
 * Pure SW fetch routing rules (Precache / Runtime / Runtime-Assets / Navigation / Network-Only).
 * IMPORTANT: keep every constant and helper inside this function body — the Vite plugin embeds
 * `swClassify.toString()` into the generated zero-dependency `sw.js`, so unit tests and runtime
 * execute the exact same classifier.
 *
 * Network-Only is strict pass-through: the SW never calls `respondWith` and never touches CacheStorage
 * for `/api/*`, `/_AMapService/*`, SSE, cross-origin endpoints, non-GET methods or Range requests.
 */
export function swClassify(input: SwRouteInput): SwClassification {
  function networkOnly(reason: string): SwClassification {
    return { strategy: 'network-only', cache: 'none', reason };
  }
  let scope: URL;
  let target: URL;
  try {
    scope = new URL(input.scopeUrl);
    target = new URL(input.url);
  } catch {
    return networkOnly('invalid-url');
  }

  const method = (input.method || 'GET').toUpperCase();
  if (method !== 'GET') return networkOnly('non-get-method');
  if (target.origin !== scope.origin) return networkOnly('cross-origin');

  const scopePath = scope.pathname.endsWith('/') ? scope.pathname : scope.pathname + '/';
  const scopePrefix = scopePath.slice(0, -1).toLowerCase(); // '' for root, '/morrow-web' for pages subpath
  const pathname = target.pathname;
  const lower = pathname.toLowerCase();
  let decoded = lower;
  try { decoded = decodeURIComponent(lower); } catch { /* keep encoded form */ }

  const isApiPath = (p: string) => p === '/api' || p.startsWith('/api/') || p === scopePrefix + '/api' || p.startsWith(scopePrefix + '/api/');
  if (isApiPath(lower) || isApiPath(decoded)) return networkOnly('api-network-only');

  const isAmapPath = (p: string) => p === '/_amapservice' || p.startsWith('/_amapservice/') || p === scopePrefix + '/_amapservice' || p.startsWith(scopePrefix + '/_amapservice/');
  if (isAmapPath(lower) || isAmapPath(decoded)) return networkOnly('amap-proxy-network-only');

  // SSE and streaming endpoints: explicit Accept header, destination or path/query markers.
  const accept = (input.accept || '').toLowerCase();
  if (accept.indexOf('text/event-stream') !== -1) return networkOnly('sse-accept-network-only');
  if (input.destination === 'eventsource') return networkOnly('sse-destination-network-only');
  if (/\/(sse|stream|streams|events|eventsource)(\/|$)/i.test(pathname)) return networkOnly('sse-path-network-only');
  if (target.searchParams.get('sse') || target.searchParams.get('format') === 'sse') return networkOnly('sse-query-network-only');

  if (input.range !== undefined && input.range !== null) return networkOnly('range-network-only');

  // Never cache the SW script itself, build manifest or web app manifest in CacheStorage.
  if (lower === scopePrefix + '/sw.js'
    || lower === scopePrefix + '/pwa-manifest.json'
    || lower === scopePrefix + '/manifest.webmanifest'
    || decoded === scopePrefix + '/sw.js'
    || decoded === scopePrefix + '/pwa-manifest.json'
    || decoded === scopePrefix + '/manifest.webmanifest') {
    return networkOnly('sw-metadata-network-only');
  }

  if (!pathname.startsWith(scopePath)) return networkOnly('outside-sw-scope');

  if (input.mode === 'navigate' || input.destination === 'document') {
    return { strategy: 'navigation', cache: 'none', reason: 'navigation-network-first-shell-fallback' };
  }

  const rel = pathname.slice(scopePath.length);
  if (input.precachePaths.indexOf(rel) !== -1) {
    return { strategy: 'precache', cache: 'precache', reason: 'build-shell-precache' };
  }

  const relLower = rel.toLowerCase();
  // Content-hashed immutable media & fonts under assets/ survive app buildId rotations in their own cache.
  if (relLower.startsWith('assets/')) {
    if (relLower.endsWith('.glb')) return { strategy: 'runtime-assets', cache: 'runtime-assets', reason: 'model-assets-cache-first' };
    if (relLower.endsWith('.webp')) return { strategy: 'runtime-assets', cache: 'runtime-assets', reason: 'webp-assets-cache-first' };
    if (relLower.endsWith('.woff2') || relLower.endsWith('.woff')) return { strategy: 'runtime-assets', cache: 'runtime-assets', reason: 'font-assets-cache-first' };
  }
  if (relLower.endsWith('.glb')) return { strategy: 'runtime', cache: 'runtime', reason: 'model-runtime-cache-first' };
  if (relLower.endsWith('.webp')) return { strategy: 'runtime', cache: 'runtime', reason: 'webp-runtime-cache-first' };
  if (relLower.endsWith('.woff2') || relLower.endsWith('.woff')) return { strategy: 'runtime', cache: 'runtime', reason: 'font-runtime-cache-first' };
  if (relLower.endsWith('.js') || relLower.endsWith('.css')) return { strategy: 'runtime', cache: 'runtime', reason: 'lazy-chunk-runtime-cache-first' };
  if (relLower.endsWith('.png') || relLower.endsWith('.svg') || relLower.endsWith('.ico')) return { strategy: 'runtime', cache: 'runtime', reason: 'icon-runtime-cache-first' };

  return networkOnly('default-network-only');
}

export const PRECACHE_CACHE_PREFIX = 'morrow-precache-';
export const RUNTIME_CACHE_PREFIX = 'morrow-runtime-';
/** Immutable media/font cache is schema-versioned (NOT buildId-versioned) so content-hashed .glb/.webp/fonts survive app releases. */
export const RUNTIME_ASSETS_CACHE_PREFIX = 'morrow-runtime-assets-';
export const RUNTIME_ASSETS_CACHE_NAME = `${RUNTIME_ASSETS_CACHE_PREFIX}v1`;
export const SKIP_WAITING_MESSAGE = 'SKIP_WAITING';

export function createCacheNames(buildId: string): { precache: string; runtime: string; assets: string } {
  return { precache: `${PRECACHE_CACHE_PREFIX}${buildId}`, runtime: `${RUNTIME_CACHE_PREFIX}${buildId}`, assets: RUNTIME_ASSETS_CACHE_NAME };
}
