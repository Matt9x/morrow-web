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
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /viewport-fit=cover/);
  await expect(page.locator('meta[name="mobile-web-app-capable"]')).toHaveAttribute('content', 'yes');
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
  expect(info.manifest.precache.some(p => /LakeWorld|three-core|three-render/.test(p))).toBe(false);
  expect(info.manifest.precacheBytes).toBeLessThan(2_000_000);
  expect(info.cachedUrls.length).toBe(info.manifest.precache.length);
  expect(info.allCachedUrls.some(u => u.includes('/api/'))).toBe(false);

  // Pick two real built .glb models: only the fetched one gets cached into morrow-runtime-assets-v1.
  const glbs = readdirSync(distAssets).filter(f => f.endsWith('.glb')).sort();
  expect(glbs.length).toBeGreaterThanOrEqual(2);
  const [glbA, glbB] = glbs;
  expect(info.manifest.precache.some(p => p.endsWith(`/${glbA}`) || p.endsWith(`/${glbB}`))).toBe(false);

  const sizeA = await page.evaluate(async (path) => (await (await fetch(path)).blob()).size, `/assets/${glbA}`);
  expect(sizeA).toBeGreaterThan(1_000_000);
  await expect.poll(() => page.evaluate(async ([nameA, nameB, buildId]) => {
    const assetsUrls = (await (await caches.open('morrow-runtime-assets-v1')).keys()).map(r => r.url);
    const buildRuntimeUrls = (await (await caches.open(`morrow-runtime-${buildId}`)).keys()).map(r => r.url);
    return {
      assetsHasA: assetsUrls.some(u => u.endsWith(`/${nameA}`)),
      assetsHasB: assetsUrls.some(u => u.endsWith(`/${nameB}`)),
      buildRuntimeHasGlb: buildRuntimeUrls.some(u => u.endsWith('.glb')),
    };
  }, [glbA, glbB, info.manifest.buildId] as const)).toEqual({ assetsHasA: true, assetsHasB: false, buildRuntimeHasGlb: false });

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

test('new SW downloads silently without interrupting editing; 稍后 dismisses gently; click sends SKIP_WAITING and reloads once', async ({ page }) => {
  const swPath = resolve(distDir, 'sw.js');
  const originalSw = readFileSync(swPath);
  restoreSwFile = () => writeFileSync(swPath, originalSw);

  // Playwright route interception of /sw.js prevents Chromium SW byte-diff updates;
  // instead write a genuine new build output to disk served by the real static server.
  await openSampleAndWaitSw(page);
  await page.evaluate(() => { (window as unknown as { __sessionMarker: string }).__sessionMarker = 'still-editing-same-document'; });

  try {
    writeFileSync(swPath, `${originalSw.toString('utf8')}\n// e2e-real-update-1-${Date.now()}\n`);
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg?.update();
    });

    const banner = page.getByRole('button', { name: '发现新版本，点击刷新' });
    const dismissBtn = page.getByRole('button', { name: '稍后', exact: true });
    await expect(banner).toBeVisible({ timeout: 20_000 });
    await expect(dismissBtn).toBeVisible();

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

    // Dismiss ("稍后") hides the bar without refreshing or interrupting editing.
    await dismissBtn.click();
    await expect(banner).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __sessionMarker: string }).__sessionMarker)).toBe('still-editing-same-document');

    // A genuinely newer build surfaces the prompt again.
    writeFileSync(swPath, `${originalSw.toString('utf8')}\n// e2e-real-update-2-${Date.now()}\n`);
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg?.update();
    });
    await expect(banner).toBeVisible({ timeout: 20_000 });

    // Prompt must NOT interrupt editing.
    const input = page.getByRole('textbox', { name: '手动填写地点名称' });
    await input.fill('更新提示出现后继续编辑');
    await expect(input).toHaveValue('更新提示出现后继续编辑');
    expect(await page.evaluate(() => (window as unknown as { __sessionMarker: string }).__sessionMarker)).toBe('still-editing-same-document');

    // Click prompt -> SKIP_WAITING -> controllerchange -> reloads once onto new SW (await the actual load event).
    await Promise.all([page.waitForEvent('load'), banner.click()]);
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

test('offline first install directly opens precached TodayView and ShareCardDialog without online warm-up', async ({ page, context }) => {
  await page.goto('/?view=rail');
  await page.getByRole('button', { name: /查看合成示例/ }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('杭州');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));

  // Verify lightweight offline view chunks + CSS are in precache while 3D/LakeWorld/models are not.
  const precache = await page.evaluate(async () => {
    const m = await (await fetch('/pwa-manifest.json')).json() as { precache: string[] };
    return m.precache;
  });
  for (const prefix of ['assets/TodayView-', 'assets/ShareCardDialog-', 'assets/Repair-', 'assets/ConflictReplay-']) {
    expect(precache.some(p => p.startsWith(prefix) && p.endsWith('.js')), prefix).toBe(true);
  }
  expect(precache.some(p => p.includes('TodayView') && p.endsWith('.css'))).toBe(true);
  expect(precache.some(p => p.includes('ShareCardDialog') && p.endsWith('.css'))).toBe(true);
  expect(precache.some(p => /LakeWorld|three-|island-|\.glb$|\.webp$/.test(p))).toBe(false);

  await context.setOffline(true);
  try {
    // Never opened 随行 online before: opens directly from install precache while offline.
    await page.getByRole('button', { name: '进入随行视图' }).click();
    await expect(page.locator('#today-view-title')).toContainText('随行视图');
    await expect(page.locator('.today-focus-card')).toBeVisible();
    await page.getByRole('button', { name: '返回行程工作台' }).click();
    await expect(page.getByRole('list', { name: '行程地点' })).toBeVisible();

    // Never opened 分享长图 online before: renders and exports 2160px PNG fully offline.
    await page.getByRole('button', { name: '分享长图', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await page.waitForFunction(() => document.querySelector('canvas[role="img"]')?.getAttribute('data-ready') === 'true');
    const dlPromise = page.waitForEvent('download');
    await dialog.getByRole('button', { name: '下载 PNG', exact: true }).click();
    const dl = await dlPromise;
    const stream = await dl.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
    const png = Buffer.concat(chunks);
    expect(png.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(2160);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    await expect(page.getByRole('heading', { level: 1 })).toContainText('杭州');
    await expect(page.getByText('离线模式 · 修改已保存在本机', { exact: true })).toBeVisible();
  } finally {
    await context.setOffline(false);
  }
});

test('uncached LakeWorld 3D chunk failing offline falls back to 2D illustration without white screen', async ({ page, context }) => {
  await page.goto('/?view=rail');
  await page.getByRole('button', { name: /查看合成示例/ }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('杭州');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));

  // Confirm LakeWorld chunk exists in build output on disk, but is neither precached nor fetched/cached yet.
  const lakeJs = readdirSync(distAssets).find(f => /^LakeWorld-.*\.js$/.test(f));
  expect(lakeJs).toBeTruthy();
  const lakeCached = await page.evaluate(async name => {
    for (const k of await caches.keys()) {
      const urls = (await (await caches.open(k)).keys()).map(r => r.url);
      if (urls.some(u => u.endsWith(`/assets/${name}`))) return true;
    }
    return false;
  }, lakeJs!);
  expect(lakeCached).toBe(false);

  await context.setOffline(true);
  try {
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('杭州');
    // Switching to 浮岛 offline requests uncached LakeWorld chunk -> ChunkErrorBoundary falls back to 2D illustration.
    await page.getByRole('navigation', { name: '切换工作台' }).getByRole('button', { name: '浮岛', exact: true }).click();
    await expect(page.locator('.island-stage .island-model').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.island-stage .island-marker').first()).toBeVisible();
    // Whole app and local itinerary remain mounted and interactive (no React root unmount / white screen).
    await expect(page.getByRole('heading', { level: 1 })).toContainText('杭州');
    await expect(page.getByRole('list', { name: '行程地点' })).toBeVisible();
    expect(await page.evaluate(() => (document.body.textContent || '').length)).toBeGreaterThan(500);
  } finally {
    await context.setOffline(false);
  }
});
