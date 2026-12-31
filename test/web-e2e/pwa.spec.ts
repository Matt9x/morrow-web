import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const distDir = resolve(process.cwd(), 'apps/web/dist');
const distAssets = resolve(distDir, 'assets');

test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
});

async function openSampleAndWaitSw(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: /查看合成示例/ }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('杭州');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
}

test('manifest, icons and PWA head metadata are served with valid dimensions and relative start/scope URLs', async ({ page }) => {
  await openSampleAndWaitSw(page);

  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#f5f4ef');
  await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute('content', 'yes');
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/icons/apple-touch-icon.png');

  const result = await page.evaluate(async () => {
    const res = await fetch('/manifest.webmanifest');
    const manifest = await res.json() as {
      start_url: string; scope: string; display: string;
      icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
    };
    const iconChecks = await Promise.all(manifest.icons.map(icon => new Promise<{ src: string; ok: boolean; width: number; height: number }>(resolve => {
      const img = new Image();
      img.onload = () => resolve({ src: icon.src, ok: img.naturalWidth > 0, width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => resolve({ src: icon.src, ok: false, width: 0, height: 0 });
      img.src = new URL(icon.src, res.url).href;
    })));
    return { contentType: res.headers.get('content-type') ?? '', manifest, iconChecks };
  });

  expect(result.contentType).toContain('application/manifest+json');
  expect(result.manifest.start_url).toBe('./');
  expect(result.manifest.scope).toBe('./');
  expect(result.manifest.display).toBe('standalone');
  expect(result.manifest.icons.some(i => i.purpose === 'maskable' && i.sizes === '192x192' && i.type === 'image/png')).toBe(true);
  expect(result.manifest.icons.some(i => i.purpose === 'maskable' && i.sizes === '512x512' && i.type === 'image/png')).toBe(true);
  expect(result.manifest.icons.some(i => i.purpose === 'any' && i.type === 'image/svg+xml')).toBe(true);

  for (const icon of result.manifest.icons) {
    const actual = result.iconChecks.find(c => c.src === icon.src)!;
    expect(actual.ok, icon.src).toBe(true);
    if (icon.type === 'image/png') {
      const [w, h] = icon.sizes.split('x').map(Number);
      expect(actual.width, icon.src).toBe(w);
      expect(actual.height, icon.src).toBe(h);
    }
  }

  // Apple touch icon responds as PNG over self-host static hosting.
  const appleTouch = await page.evaluate(async () => {
    const r = await fetch('/icons/apple-touch-icon.png');
    return { status: r.status, type: r.headers.get('content-type') };
  });
  expect(appleTouch.status).toBe(200);
  expect(appleTouch.type).toContain('image/png');
});

test('SW precaches only light shell, caches .glb on demand and supports offline reload + offline local edits with status capsule', async ({ page, context }) => {
  await openSampleAndWaitSw(page);

  const info = await page.evaluate(async () => {
    const manifest = await (await fetch('/pwa-manifest.json')).json() as {
      buildId: string; base: string; precache: string[]; precacheBytes: number;
    };
    const cacheKeys = await caches.keys();
    const precacheName = cacheKeys.find(k => k === `morrow-precache-${manifest.buildId}`);
    const cachedUrls = precacheName ? await (await caches.open(precacheName)).keys().then(keys => keys.map(r => r.url)) : [];
    const allCachedUrls: string[] = [];
    for (const name of cacheKeys) {
      const c = await caches.open(name);
      for (const req of await c.keys()) allCachedUrls.push(req.url);
    }
    return { manifest, precacheName, cachedUrls, allCachedUrls, scope: navigator.serviceWorker.controller?.scriptURL ?? '' };
  });

  expect(info.scope).toBe('http://127.0.0.1:4174/sw.js');
  expect(info.manifest.base).toBe('/');
  expect(info.precacheName).toBeTruthy();
  expect(info.manifest.precache).toContain('index.html');
  expect(info.manifest.precache.some(p => /\.(glb|webp)$/.test(p))).toBe(false);
  expect(info.cachedUrls.length).toBe(info.manifest.precache.length);
  expect(info.allCachedUrls.some(u => u.includes('/api/'))).toBe(false);

  // Pick two real built .glb models: only the fetched one gets runtime-cached.
  const glbs = readdirSync(distAssets).filter(f => f.endsWith('.glb')).sort();
  expect(glbs.length).toBeGreaterThanOrEqual(2);
  const [glbA, glbB] = glbs;
  expect(info.manifest.precache.some(p => p.endsWith(`/${glbA}`) || p.endsWith(`/${glbB}`))).toBe(false);

  const sizeA = await page.evaluate(async (path) => (await (await fetch(path)).blob()).size, `/assets/${glbA}`);
  expect(sizeA).toBeGreaterThan(1_000_000);
  await expect.poll(() => page.evaluate(async (name) => {
    const keys = await caches.keys();
    const runtimes = keys.filter(k => k.startsWith('morrow-runtime-'));
    const urls = (await Promise.all(runtimes.map(async n => (await (await caches.open(n)).keys()).map(r => r.url)))).flat();
    return { hasA: urls.some(u => u.endsWith(`/${name[0]}`)), hasB: urls.some(u => u.endsWith(`/${name[1]}`)) };
  }, [glbA, glbB])).toEqual({ hasA: true, hasB: false });

  // Simulate subway / mountain dead zone.
  await context.setOffline(true);
  try {
    const cachedOfflineSize = await page.evaluate(async (path) => (await (await fetch(path)).blob()).size, `/assets/${glbA}`);
    expect(cachedOfflineSize).toBe(sizeA);
    const uncachedFailed = await page.evaluate(async (path) => {
      try { await fetch(path); return false; } catch { return true; }
    }, `/assets/${glbB}`);
    expect(uncachedFailed).toBe(true);

    // Offline local edit persists to IndexedDB and shows non-intrusive offline capsule.
    await expect(page.getByText('离线模式 · 修改已保存在本机', { exact: true })).toBeVisible();
    await page.getByRole('textbox', { name: '手动填写地点名称' }).fill('地铁离线新增站');
    await page.getByRole('button', { name: '加入', exact: true }).click();
    await expect(page.getByRole('list', { name: '行程地点' })).toContainText('地铁离线新增站');

    // Full offline reload boots the saved itinerary from shell + IndexedDB (CSS intact).
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('杭州');
    await expect(page.getByRole('list', { name: '行程地点' })).toContainText('地铁离线新增站');
    await expect(page.getByText('离线模式 · 修改已保存在本机', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    const leakedApi = await page.evaluate(async () => {
      const all: string[] = [];
      for (const name of await caches.keys()) {
        for (const req of await (await caches.open(name)).keys()) all.push(req.url);
      }
      return all.filter(u => new URL(u).pathname.startsWith('/api/'));
    });
    expect(leakedApi).toEqual([]);
  } finally {
    await context.setOffline(false);
  }
});

let restoreSwFile: (() => void) | null = null;
test.afterEach(() => { restoreSwFile?.(); restoreSwFile = null; });

test('new SW downloads silently without interrupting editing; top prompt sends SKIP_WAITING and refreshes once on click', async ({ page }) => {
  const swPath = resolve(distDir, 'sw.js');
  const originalSw = readFileSync(swPath);
  restoreSwFile = () => writeFileSync(swPath, originalSw);

  // Playwright route interception of /sw.js prevents Chromium SW byte-diff updates;
  // instead write a genuine new build output to disk served by the real static server.
  await openSampleAndWaitSw(page);
  await page.evaluate(() => { (window as unknown as { __sessionMarker: string }).__sessionMarker = 'still-editing-same-document'; });

  try {
    writeFileSync(swPath, `${originalSw.toString('utf8')}\n// e2e-real-update-${Date.now()}\n`);
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg?.update();
    });

    const banner = page.getByRole('button', { name: '发现新版本，点击刷新' });
    await expect(banner).toBeVisible({ timeout: 20_000 });

    // Old SW remains active and new worker sits waiting: NO auto-skipWaiting and NO page reload.
    const duringWait = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      return {
        waitingState: reg?.waiting?.state ?? null,
        activeState: reg?.active?.state ?? null,
        marker: (window as unknown as { __sessionMarker: string }).__sessionMarker,
      };
    });
    expect(duringWait).toEqual({ waitingState: 'installed', activeState: 'activated', marker: 'still-editing-same-document' });

    // Prompt must NOT interrupt editing.
    const input = page.getByRole('textbox', { name: '手动填写地点名称' });
    await input.fill('更新提示出现后继续编辑');
    await expect(input).toHaveValue('更新提示出现后继续编辑');
    expect(await page.evaluate(() => (window as unknown as { __sessionMarker: string }).__sessionMarker)).toBe('still-editing-same-document');

    // Click prompt -> SKIP_WAITING -> controllerchange -> reloads once onto new SW.
    await banner.click();
    await page.waitForLoadState('domcontentloaded');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('杭州');
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await expect(page.getByRole('button', { name: '发现新版本，点击刷新' })).toHaveCount(0);
    expect(await page.evaluate(() => performance.getEntriesByType('navigation')[0]?.type)).toBe('reload');
    expect(await page.evaluate(() => (window as unknown as { __sessionMarker: string }).__sessionMarker ?? null)).toBeNull();
  } finally {
    restoreSwFile?.();
    restoreSwFile = null;
  }
});
