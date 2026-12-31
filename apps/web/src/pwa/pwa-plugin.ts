import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';
import { createCacheNames, PRECACHE_CACHE_PREFIX, RUNTIME_CACHE_PREFIX, SKIP_WAITING_MESSAGE, swClassify } from './sw-routing.ts';

export type PwaBuildManifest = {
  buildId: string;
  base: string;
  /** Relative path of the app shell HTML within the SW scope. */
  appShell: string;
  /** Relative paths (within scope) of shell assets to precache at install time. */
  precache: string[];
  precacheBytes: number;
  maxRuntimeEntries: number;
  /** FIFO entry cap for the build-independent immutable media/font cache (`morrow-runtime-assets-v1`). */
  maxAssetEntries: number;
};

type BundleItemLike = {
  type: string;
  fileName: string;
  name?: string;
  facadeModuleId?: string | null;
  source?: string | Uint8Array;
  code?: string;
  isEntry?: boolean;
  imports?: string[];
  dynamicImports?: string[];
  viteMetadata?: { importedCss?: Iterable<string> };
};

const MAX_PRECACHE_BYTES = 6 * 1024 * 1024; // hard budget guard: never ship a multi-MB model cache at install
const MAX_PRECACHED_FONT_BYTES = 256 * 1024; // CJK serif fonts (~1.5–2MB each) are runtime-cached on first use instead
/** Lightweight offline-ready lazy views (~90KB JS+CSS incremental) available on first install without opening them online. */
const OFFLINE_VIEW_NAMES = new Set(['TodayView', 'ShareCardDialog', 'Repair', 'ConflictReplay']);
const OFFLINE_VIEW_MODULE_SUFFIXES = [
  'on-trip/TodayView',
  'share/ShareCardDialog',
  'family-repair/Repair',
  'family-repair/ConflictReplay',
];
/** Heavy 3D/WebGL chunks and heavy per-city kits must NEVER enter precache even via static imports of whitelisted views. */
const FORBIDDEN_PRECACHE_CHUNK_RE = /(?:assets[\\/](?:LakeWorld|three-|island-)|(?:^|[\\/-])three(?:-|$))/i;
const PUBLIC_ICON_FILES = [
  'favicon.svg',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-192.png',
  'icons/icon-maskable-512.png',
];

function assetByteSize(item: BundleItemLike): number {
  if (typeof item.code === 'string') return new TextEncoder().encode(item.code).byteLength;
  if (typeof item.source === 'string') return new TextEncoder().encode(item.source).byteLength;
  if (item.source) return item.source.byteLength;
  return 0;
}

/** Stable non-crypto content fingerprint (FNV-1a 32-bit, hex) for cache version naming. */
function fingerprint(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function isOfflineViewRoot(item: BundleItemLike): boolean {
  if (item.type !== 'chunk' || item.isEntry) return false;
  if (item.name && OFFLINE_VIEW_NAMES.has(item.name)) return true;
  if (item.facadeModuleId) {
    const normalized = item.facadeModuleId.replace(/\\/g, '/').replace(/\.(?:tsx?|jsx?)$/, '');
    return OFFLINE_VIEW_MODULE_SUFFIXES.some(suffix => normalized.endsWith('/' + suffix));
  }
  return false;
}

/**
 * Pure build-time precache planner.
 * Precaches the light application shell plus whitelisted lightweight offline views:
 * - `index.html` + entry static import closure + HTML stylesheet links
 * - static import closure + `importedCss` of `TodayView`, `ShareCardDialog`, `Repair`, `ConflictReplay`
 * - small fonts (<256KB each) + brand icons
 * NEVER precaches `.glb`, `.webp`, `LakeWorld`/`three-*`/`island-*` chunks or 3D city kits.
 */
export function createPwaBuildManifest(baseInput: string, bundle: Record<string, BundleItemLike>): PwaBuildManifest {
  const base = baseInput.endsWith('/') ? baseInput : baseInput + '/';
  const htmlEntry = Object.values(bundle).find(item =>
    item.type === 'asset' && (item.fileName === 'index.html' || item.fileName.endsWith('/index.html')));
  if (!htmlEntry || typeof htmlEntry.source !== 'string') {
    throw new Error('PWA plugin requires an emitted index.html in the build bundle.');
  }
  const html = htmlEntry.source;

  const toBundleKey = (ref: string): string | null => {
    if (!ref || /^(?:https?:|data:|blob:|\/\/)/i.test(ref)) return null;
    const clean = ref.split(/[?#]/)[0]!;
    let rel = clean;
    if (rel.startsWith(base) && base !== './') rel = rel.slice(base.length);
    rel = rel.replace(/^\.?\//, '');
    return rel || null;
  };

  const htmlRefs: string[] = [];
  const attrRe = /(?:src|href)\s*=\s*["']([^"']+)["']/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(html))) {
    const key = toBundleKey(match[1]!);
    if (key && bundle[key]) htmlRefs.push(key);
  }

  const selectedJs = new Set<string>();
  const queue: string[] = [];
  const enqueueJs = (key: string | undefined) => {
    if (!key || selectedJs.has(key)) return;
    const item = bundle[key];
    if (!item || item.type !== 'chunk') return;
    selectedJs.add(key);
    queue.push(key);
  };

  for (const key of htmlRefs) if (key.endsWith('.js')) enqueueJs(key);
  for (const [key, item] of Object.entries(bundle)) {
    if (item.type === 'chunk' && (item.isEntry || isOfflineViewRoot(item))) enqueueJs(key);
  }

  // Only follow static `imports`; deliberately never traverse `dynamicImports` (3D cities, Discovery, etc.).
  for (let i = 0; i < queue.length; i++) {
    const chunk = bundle[queue[i]!]!;
    for (const dep of chunk.imports ?? []) enqueueJs(dep);
  }

  const cssFiles = new Set<string>();
  for (const key of htmlRefs) if (key.endsWith('.css') && bundle[key]) cssFiles.add(key);
  for (const key of selectedJs) {
    const importedCss = bundle[key]!.viteMetadata?.importedCss;
    if (!importedCss) continue;
    for (const cssKey of importedCss) {
      if (typeof cssKey === 'string' && cssKey.endsWith('.css') && bundle[cssKey]) cssFiles.add(cssKey);
    }
  }

  const smallFonts: string[] = [];
  for (const [key, item] of Object.entries(bundle)) {
    if (item.type !== 'asset' || !key.toLowerCase().endsWith('.woff2')) continue;
    if (assetByteSize(item) <= MAX_PRECACHED_FONT_BYTES) smallFonts.push(key);
  }

  const precache = [...new Set([
    'index.html',
    ...[...selectedJs].sort(),
    ...[...cssFiles].sort(),
    ...smallFonts.sort(),
    ...PUBLIC_ICON_FILES,
  ])].sort();

  for (const rel of precache) {
    const lower = rel.toLowerCase();
    if (lower.endsWith('.glb') || lower.endsWith('.webp')) {
      throw new Error(`PWA precache must never contain heavy 3D/image asset: ${rel}`);
    }
    if (lower.includes('/api/') || lower === 'sw.js') {
      throw new Error(`PWA precache contains non-cacheable path: ${rel}`);
    }
    const item = bundle[rel];
    if (item?.type === 'chunk') {
      const facade = (item.facadeModuleId ?? '').replace(/\\/g, '/');
      if (FORBIDDEN_PRECACHE_CHUNK_RE.test(rel) || FORBIDDEN_PRECACHE_CHUNK_RE.test(facade) || (item.name && (item.name === 'LakeWorld' || item.name.startsWith('three')))) {
        throw new Error(`PWA precache must never pull heavy 3D chunk into shell/offline views: ${rel}`);
      }
    }
  }

  const precacheBytes = precache.reduce((sum, rel) => sum + (bundle[rel] ? assetByteSize(bundle[rel]!) : 0), 0);
  if (precacheBytes > MAX_PRECACHE_BYTES) {
    throw new Error(`PWA precache exceeds light-shell budget (${precacheBytes} > ${MAX_PRECACHE_BYTES} bytes).`);
  }

  const buildId = fingerprint(`${base}\n${html}\n${precache.join('\n')}`);
  return { buildId, base, appShell: 'index.html', precache, precacheBytes, maxRuntimeEntries: 64, maxAssetEntries: 96 };
}

/** Generates a self-contained, zero-dependency Service Worker script with embedded shell manifest. */
export function buildServiceWorkerScript(manifest: PwaBuildManifest): string {
  const cacheNames = createCacheNames(manifest.buildId);
  const swConfig = {
    buildId: manifest.buildId,
    appShell: manifest.appShell,
    precache: manifest.precache,
    maxRuntimeEntries: manifest.maxRuntimeEntries,
    maxAssetEntries: manifest.maxAssetEntries ?? 96,
  };

  // Emitted as plain JS (no TS syntax, no external imports, no Workbox).
  return [
    '// Generated at build time by morrowPwaPlugin. Do not edit directly.',
    `const BUILD_MANIFEST = ${JSON.stringify(swConfig)};`,
    `const PRECACHE_CACHE = ${JSON.stringify(cacheNames.precache)};`,
    `const RUNTIME_CACHE = ${JSON.stringify(cacheNames.runtime)};`,
    `const ASSETS_CACHE = ${JSON.stringify(cacheNames.assets)};`,
    `const PRECACHE_PREFIX = ${JSON.stringify(PRECACHE_CACHE_PREFIX)};`,
    `const RUNTIME_PREFIX = ${JSON.stringify(RUNTIME_CACHE_PREFIX)};`,
    `const SKIP_WAITING_MESSAGE = ${JSON.stringify(SKIP_WAITING_MESSAGE)};`,
    `const swClassify = (${swClassify.toString()});`,
    '',
    'const scopeBase = () => (self.registration && self.registration.scope ? self.registration.scope : new URL("./", self.location.href).href);',
    'const shellUrl = () => new URL(BUILD_MANIFEST.appShell, scopeBase()).href;',
    'function classify(info) {',
    '  return swClassify(Object.assign({}, info, { scopeUrl: scopeBase(), precachePaths: BUILD_MANIFEST.precache }));',
    '}',
    '',
    'self.addEventListener("install", (event) => {',
    '  // Atomic precache of light shell only; never call skipWaiting here (user controls refresh).',
    '  event.waitUntil((async () => {',
    '    const cache = await caches.open(PRECACHE_CACHE);',
    '    const requests = BUILD_MANIFEST.precache.map((rel) => new Request(new URL(rel, scopeBase()).href, { cache: "reload", credentials: "same-origin" }));',
    '    await cache.addAll(requests);',
    '  })());',
    '});',
    '',
    'self.addEventListener("activate", (event) => {',
    '  // Versioned eviction: drop superseded buildId caches (and old asset-schema caches) but KEEP current ASSETS_CACHE.',
    '  event.waitUntil((async () => {',
    '    const keys = await caches.keys();',
    '    await Promise.all(keys.filter((key) => {',
    '      if (key === PRECACHE_CACHE || key === RUNTIME_CACHE || key === ASSETS_CACHE) return false;',
    '      return key.indexOf(PRECACHE_PREFIX) === 0 || key.indexOf(RUNTIME_PREFIX) === 0;',
    '    }).map((key) => caches.delete(key)));',
    '    await self.clients.claim();',
    '  })());',
    '});',
    '',
    'self.addEventListener("message", (event) => {',
    '  if (event.data && event.data.type === SKIP_WAITING_MESSAGE) {',
    '    event.waitUntil(Promise.resolve(self.skipWaiting()));',
    '  }',
    '});',
    '',
    'async function matchShell() {',
    '  const cache = await caches.open(PRECACHE_CACHE);',
    '  return (await cache.match(shellUrl())) || (await cache.match(new URL("./", scopeBase()).href));',
    '}',
    '',
    'async function trimCache(cache, maxEntries) {',
    '  const max = maxEntries || 64;',
    '  const keys = await cache.keys();',
    '  if (keys.length <= max) return;',
    '  const excess = keys.length - max;',
    '  for (let i = 0; i < excess; i++) await cache.delete(keys[i]);',
    '}',
    '',
    'function canCacheResponse(response) {',
    '  if (!response || !response.ok || response.status !== 200 || response.type === "opaque") return false;',
    '  const headers = response.headers;',
    '  if (headers && headers.get("set-cookie")) return false;',
    '  const cc = headers ? (headers.get("cache-control") || "").toLowerCase() : "";',
    '  return cc.indexOf("no-store") === -1;',
    '}',
    '',
    'async function cacheFirst(request, cacheName, maxEntries) {',
    '  const cache = await caches.open(cacheName);',
    '  const cached = await cache.match(request);',
    '  if (cached) return cached;',
    '  // Only cache complete same-origin 200 responses (Cache-First, on demand per URL/city).',
    '  const response = await fetch(request);',
    '  if (canCacheResponse(response)) {',
    '    try {',
    '      await cache.put(request, response.clone());',
    '      await trimCache(cache, maxEntries);',
    '    } catch (err) { /* quota/cache write failure must never break a valid network response */ }',
    '  }',
    '  return response;',
    '}',
    '',
    'function handleRuntime(request) { return cacheFirst(request, RUNTIME_CACHE, BUILD_MANIFEST.maxRuntimeEntries); }',
    'function handleRuntimeAssets(request) { return cacheFirst(request, ASSETS_CACHE, BUILD_MANIFEST.maxAssetEntries); }',
    '',
    'async function handleNavigation(request) {',
    '  // Network-First keeps HTML fresh; pass 3xx opaqueredirect responses through; precached shell is offline/5xx fallback.',
    '  try {',
    '    const networkResponse = await fetch(request);',
    '    if (networkResponse && (networkResponse.ok || networkResponse.type === "opaqueredirect")) return networkResponse;',
    '    return (await matchShell()) || networkResponse;',
    '  } catch (err) {',
    '    const shell = await matchShell();',
    '    if (shell) return shell;',
    '    throw err;',
    '  }',
    '}',
    '',
    'self.addEventListener("fetch", (event) => {',
    '  const request = event.request;',
    '  const route = classify({',
    '    url: request.url,',
    '    method: request.method,',
    '    mode: request.mode,',
    '    destination: request.destination,',
    '    accept: request.headers ? (request.headers.get("accept") || "") : "",',
    '    range: request.headers ? request.headers.get("range") : null,',
    '  });',
    '  // Strict Network-Only: do NOT call respondWith and do NOT touch caches.',
    '  if (route.strategy === "network-only") return;',
    '  if (route.strategy === "precache") {',
    '    event.respondWith((async () => {',
    '      const cache = await caches.open(PRECACHE_CACHE);',
    '      const hit = await cache.match(request, { ignoreSearch: true });',
    '      return hit || fetch(request);',
    '    })());',
    '    return;',
    '  }',
    '  if (route.strategy === "runtime") {',
    '    event.respondWith(handleRuntime(request));',
    '    return;',
    '  }',
    '  if (route.strategy === "runtime-assets") {',
    '    event.respondWith(handleRuntimeAssets(request));',
    '    return;',
    '  }',
    '  if (route.strategy === "navigation") {',
    '    event.respondWith(handleNavigation(request));',
    '  }',
    '});',
    '',
  ].join('\n');
}

/**
 * Vite build plugin emitting `sw.js` and `pwa-manifest.json` for both `/` and `/morrow-web/` builds.
 * Uses Vite `writeBundle` so `index.html` is finalized — zero extra npm dependencies.
 */
export function morrowPwaPlugin(): Plugin {
  let resolvedBase = '/';
  let outDir = 'dist';
  return {
    name: 'morrow-pwa-sw',
    apply: 'build',
    configResolved(config) {
      resolvedBase = config.base || '/';
      outDir = resolve(config.root, config.build.outDir);
    },
    async writeBundle(options, bundle) {
      // In Vite 8 / Rolldown `index.html` is finalized after normal generateBundle hooks;
      // writeBundle runs once HTML and all public assets are on disk. sw.js and pwa-manifest.json
      // never appear in `bundle` or index.html's entry import graph, so they never self-reference.
      const dir = options.dir ? resolve(options.dir) : outDir;
      const htmlItem = Object.values(bundle).find(item =>
        item.type === 'asset' && (item.fileName === 'index.html' || item.fileName.endsWith('/index.html'))) as BundleItemLike | undefined;
      const html = typeof htmlItem?.source === 'string' ? htmlItem.source : await readFile(join(dir, 'index.html'), 'utf8');
      const merged: Record<string, BundleItemLike> = { ...(bundle as unknown as Record<string, BundleItemLike>) };
      if (!merged['index.html']) merged['index.html'] = { type: 'asset', fileName: 'index.html', source: html };

      const manifest = createPwaBuildManifest(resolvedBase, merged);
      await writeFile(join(dir, 'pwa-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      await writeFile(join(dir, 'sw.js'), buildServiceWorkerScript(manifest), 'utf8');
    },
  };
}
