import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

/**
 * M5-1 (#16): desktop + mobile 390x844 release-gate E2E suite.
 * Runs on both `Chrome desktop` and `Mobile viewport` (390×844) via playwright.config.ts,
 * and both projects run in CI `browser` (.github/workflows/check.yml).
 * Zero real model/AMap keys or external network calls are required.
 */

test.describe.configure({ timeout: 60_000 });

test.beforeEach(async ({ page }) => {
  const attemptedExternal: string[] = [];
  (page as unknown as { __attemptedExternal: string[] }).__attemptedExternal = attemptedExternal;
  await page.route('**/*', route => {
    if (new URL(route.request().url()).hostname === '127.0.0.1') return route.continue();
    // Only reached for requests not fulfilled by a test-local mock route.
    attemptedExternal.push(route.request().url());
    return route.abort();
  });
});

test.afterEach(async ({ page }) => {
  const attempted = (page as unknown as { __attemptedExternal?: string[] }).__attemptedExternal ?? [];
  expect(attempted, 'no real external network requests may escape the sandbox').toEqual([]);
});

async function openSample(page: Page) {
  await page.goto('/?view=rail');
  await page.getByRole('button', { name: /查看合成示例/ }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('杭州');
  await expect(page.locator('.trip-workspace')).toBeVisible();
}

async function enterOnTrip(page: Page) {
  const view = page.locator('section.today-view');
  if (await view.isVisible().catch(() => false)) return;
  if ((page.viewportSize()?.width ?? 1440) <= 760) {
    // Mobile: exercise bottom MobileNav "随行" tab (not the desktop TopBar entry).
    const nav = page.getByRole('navigation', { name: '手机视图' });
    const onTripTab = nav.getByRole('button', { name: '随行', exact: true });
    await expect(onTripTab).toBeVisible();
    await onTripTab.click();
    await expect(onTripTab).toHaveAttribute('aria-pressed', 'true');
    await expect(nav.getByRole('button', { name: '行程', exact: true })).toHaveAttribute('aria-pressed', 'false');
  } else {
    const enter = page.getByRole('button', { name: '进入随行视图' });
    await expect(enter).toBeVisible();
    await enter.click();
  }
  await expect(view).toBeVisible();
}

async function readIdb(page: Page, visitId?: string) {
  return page.evaluate(vid => new Promise<{
    visitId: string; title: string; revision: number;
    protection: { locked: boolean; reason?: string } | null;
    booking: Record<string, unknown> | null;
  }>((resolve, reject) => {
    const req = indexedDB.open('morrow-web-v1');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const all = db.transaction('trips').objectStore('trips').getAll();
      all.onerror = () => { db.close(); reject(all.error); };
      all.onsuccess = () => {
        const doc = all.result[0];
        db.close();
        if (!doc) { reject(new Error('no stored trip')); return; }
        const firstDay = doc.core.days[0];
        const id = vid ?? firstDay.visitIds[0];
        const visit = doc.core.visits.find((v: { id: string }) => v.id === id);
        resolve({
          visitId: id,
          title: visit?.title ?? '',
          revision: doc.revision,
          protection: doc.visitDetails[id]?.protection ?? null,
          booking: doc.visitDetails[id]?.booking ?? null,
        });
      };
    };
  }), visitId);
}

async function prepareBookedStopAndPrivateNote(page: Page) {
  const canary = { remark: 'M5_CANARY_BOOKING_REMARK', note: 'M5_CANARY_PRIVATE_NOTE_BODY' };

  // Record private note through real workbench UI so TripStore ledger/sync stay consistent.
  const noteFold = page.locator('details.collection-fold').filter({ hasText: '私人笔记（' });
  await noteFold.locator('summary').first().click();
  await noteFold.getByLabel('私人笔记关联范围').selectOption('');
  await noteFold.getByLabel('私人笔记内容').fill(canary.note);
  await noteFold.getByRole('button', { name: '添加私人笔记' }).click();
  await expect(noteFold).toContainText(canary.note);

  // Book and protect the first visit of day 1 through the real BookingDialog.
  await page.getByRole('button', { name: '已订？填回信息' }).first().click();
  const bookingDialog = page.getByRole('dialog');
  await expect(bookingDialog).toBeVisible();
  await bookingDialog.getByLabel('私人备注').fill(canary.remark);
  await page.getByRole('button', { name: '保存并保护安排' }).click();
  await expect(bookingDialog).toBeHidden();

  const visitId = await page.evaluate(() => new Promise<string>((resolve, reject) => {
    const req = indexedDB.open('morrow-web-v1');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const all = db.transaction('trips').objectStore('trips').getAll();
      all.onsuccess = () => { db.close(); resolve(all.result[0].core.days[0].visitIds[0]); };
      all.onerror = () => { db.close(); reject(all.error); };
    };
  }));
  const state = await readIdb(page, visitId);
  expect(state.protection).toEqual({ locked: true, reason: 'booking' });
  expect(state.booking?.remark).toBe(canary.remark);
  return { visitId, title: state.title, booking: state.booking, canary };
}

async function expectNoHorizontalOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test('on-trip switch, preview clock, booked stop check-in/uncheck restores booking protection, undo and reload persistence', async ({ page }, testInfo) => {
  const vp = page.viewportSize()!;
  if (testInfo.project.name === 'Mobile viewport') {
    expect(vp).toEqual({ width: 390, height: 844 });
  } else {
    expect(vp.width).toBeGreaterThanOrEqual(1280);
  }

  await openSample(page);
  const seeded = await prepareBookedStopAndPrivateNote(page);

  await enterOnTrip(page);
  const view = page.locator('section.today-view');

  // Preview clock: switching day alone shows that day without fake countdowns; setting preview time activates simulated during phase.
  const dateSelect = page.getByLabel('预览日期', { exact: true });
  await dateSelect.selectOption({ index: 1 });
  await expect(view).toHaveAttribute('data-preview', 'false');
  await expect(view.locator('.today-subline')).toContainText('Day 2');
  await expect(view.locator('.today-countdown-value')).toHaveText('进入行程日后显示');

  await dateSelect.selectOption({ index: 0 });
  const timeSelect = page.getByLabel('预览时刻', { exact: true });
  await timeSelect.selectOption('13:00');
  await expect(view).toHaveAttribute('data-preview', 'true');
  await expect(view).toHaveAttribute('data-phase', 'during');
  await expect(view).toContainText('预览时刻生效中：13:00');

  // Check-in on the booked stop replaces reason with 'completed' and arms undo stack.
  const row = view.locator(`.today-stop-row[data-stop-id="${seeded.visitId}"]`);
  const checkInBtn = row.locator('button[aria-label^="打卡完成"]').first();
  await expect(checkInBtn).toBeVisible();
  const label = (await checkInBtn.getAttribute('aria-label'))!;
  const title = label.replace(/^打卡完成 /, '');
  await checkInBtn.click();

  await expect(row.locator(`button[aria-label="取消打卡 ${title}"]`).first()).toHaveAttribute('aria-pressed', 'true');
  await expect(view.locator('.today-notice')).toContainText('已打卡完成');
  await expect.poll(async () => (await readIdb(page, seeded.visitId)).protection).toEqual({ locked: true, reason: 'completed' });
  await expect(page.getByRole('button', { name: '撤销上一项修改' })).toBeEnabled();

  // Reload persists completed status; unchecking restores the original booking lock and booking record.
  await page.reload();
  await enterOnTrip(page);
  const rowAfterReload = page.locator('section.today-view').locator(`.today-stop-row[data-stop-id="${seeded.visitId}"]`);
  const cancelBtn = rowAfterReload.locator(`button[aria-label="取消打卡 ${title}"]`).first();
  await expect(cancelBtn).toHaveAttribute('aria-pressed', 'true');
  await cancelBtn.click();

  await expect(rowAfterReload.locator(`button[aria-label="打卡完成 ${title}"]`).first()).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('section.today-view .today-notice')).toContainText('已取消打卡，并恢复该站预订锁定');
  await expect.poll(async () => (await readIdb(page, seeded.visitId)).protection).toEqual({ locked: true, reason: 'booking' });
  const afterUncheck = await readIdb(page, seeded.visitId);
  expect(afterUncheck.booking).toEqual(seeded.booking);
  expect(afterUncheck.booking?.remark).toBe(seeded.canary.remark);

  // Undo restores the immediately previous completed state and UI reflects it.
  await page.getByRole('button', { name: '撤销上一项修改' }).click();
  await expect.poll(async () => (await readIdb(page, seeded.visitId)).protection).toEqual({ locked: true, reason: 'completed' });
  await expect(rowAfterReload.locator(`button[aria-label="取消打卡 ${title}"]`).first()).toHaveAttribute('aria-pressed', 'true');

  // Mobile bottom MobileNav round-trip: 行程 exits TodayView and restores itinerary pane; 随行 re-enters via bottom nav.
  if (testInfo.project.name === 'Mobile viewport') {
    const nav = page.getByRole('navigation', { name: '手机视图' });
    const itineraryTab = nav.getByRole('button', { name: '行程', exact: true });
    await itineraryTab.click();
    await expect(itineraryTab).toHaveAttribute('aria-pressed', 'true');
    await expect(nav.getByRole('button', { name: '随行', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.trip-workspace')).toBeVisible();
    await expect(page.locator('section.today-view')).toHaveCount(0);
    await enterOnTrip(page); // re-enters through bottom MobileNav 随行
  }

  await expectNoHorizontalOverflow(page);
});

test('on-trip emergency shortcut and WeatherBanner jump to structured Repair with preselection and confirmed save', async ({ page }) => {
  await openSample(page);

  // Path A (non-mutating, pristine itinerary): WeatherBanner one-click rain repair via local AMap fixture (fulfilled in browser, zero external network).
  const dayDates = await page.evaluate(() => new Promise<string[]>((resolve, reject) => {
    const req = indexedDB.open('morrow-web-v1');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const all = db.transaction('trips').objectStore('trips').getAll();
      all.onsuccess = () => { resolve(all.result[0].core.days.map((d: { date: string }) => d.date)); db.close(); };
      all.onerror = () => { db.close(); reject(all.error); };
    };
  }));
  const startDate = dayDates[0]!;
  const weatherJson = {
    status: '1', info: 'OK', infocode: '10000',
    forecasts: [{
      city: '杭州市', adcode: '330100', reporttime: '预报08:00',
      casts: [
        { date: startDate, dayweather: '小雨', nightweather: '阴', daytemp: '14', nighttemp: '8', daywind: '东风', nightwind: '东风', daypower: '3', nightpower: '2' },
      ],
    }],
  };
  const liveJson = { status: '1', info: 'OK', infocode: '10000', lives: [{ city: '杭州', weather: '小雨', temperature: '12', winddirection: '东', windpower: '3', humidity: '80%', reporttime: '08:00' }] };
  await page.route('https://restapi.amap.com/**', async route => {
    const url = route.request().url();
    if (url.includes('/v3/config/district')) return route.fulfill({ json: { status: '1', districts: [{ adcode: '330100', name: '杭州市' }] } });
    if (url.includes('extensions=all')) return route.fulfill({ json: weatherJson });
    if (url.includes('weatherInfo')) return route.fulfill({ json: liveJson });
    return route.fulfill({ json: { status: '1', pois: [] } });
  });
  await page.evaluate(() => {
    localStorage.setItem('morrow.connections.v1', JSON.stringify({ amapKey: 'm5-local-fixture-amap-key', baseURL: '', model: '', apiKey: '' }));
  });
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('杭州');
  const wbBanner = page.locator('.itinerary-pane .weather-banner');
  await expect(wbBanner).toHaveAttribute('data-weather-kind', 'rain', { timeout: 15_000 });
  await wbBanner.getByRole('button', { name: '一键室内改程' }).click();
  const repair = page.getByRole('dialog', { name: '临时变化，尽量少改' });
  await expect(repair).toBeVisible();
  await expect(repair.getByLabel('发生了什么')).toHaveValue('rain');
  await expect(repair.getByLabel('哪一项附近需要调整').locator('option:checked')).toContainText('湖滨步行街');
  await repair.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(repair).toBeHidden();

  // Path B: TodayView emergency rain shortcut -> preselected occasion & unlocked target -> compare & confirmed save.
  await enterOnTrip(page);
  await page.locator('.today-emergency').getByRole('button', { name: '现场下雨换室内' }).click();
  await expect(repair).toBeVisible();
  await expect(repair.getByLabel('发生了什么')).toHaveValue('rain');
  const targetSelect = repair.getByLabel('哪一项附近需要调整');
  expect(await targetSelect.inputValue()).not.toBe('');
  expect(await targetSelect.locator('option:checked').innerText()).not.toContain('已保护');

  const beforeRevision = (await readIdb(page)).revision;
  await repair.getByRole('button', { name: '比较改法' }).click();
  const confirmBtn = repair.getByRole('button', { name: /^确认(应用|保存为草案)$/ }).first();
  await expect(confirmBtn).toBeVisible({ timeout: 15_000 });
  await expect(confirmBtn).toBeEnabled();
  await confirmBtn.click();

  await expect(repair).toBeHidden();
  await expect.poll(async () => (await readIdb(page)).revision).toBeGreaterThan(beforeRevision);
  // Remains inside on-trip workbench with updated saved document.
  await expect(page.locator('section.today-view')).toBeVisible();

  await expectNoHorizontalOverflow(page);
});

test('RFC 5545 .ics download has timezone/alarm semantics, 75-octet folding and zero private-field leakage', async ({ page }) => {
  await openSample(page);
  const seeded = await prepareBookedStopAndPrivateNote(page);

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出日历（.ics）', exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.ics$/);
  const text = await readFile((await download.path())!, 'utf8');

  expect(text.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
  expect(text.endsWith('END:VCALENDAR\r\n')).toBe(true);
  expect(text).toContain('VERSION:2.0');
  expect(text).toContain('X-WR-TIMEZONE:');
  expect(text).toContain('UID:');
  expect(text).toContain('SEQUENCE:');

  const physical = text.slice(0, -2).split('\r\n');
  expect(physical.every(line => Buffer.byteLength(line, 'utf8') <= 75)).toBe(true);
  const unfolded = physical.reduce<string[]>((acc, line) => {
    if (line.startsWith(' ') && acc.length) acc[acc.length - 1] += line.slice(1);
    else acc.push(line);
    return acc;
  }, []);

  const dtstarts = unfolded.filter(line => line.startsWith('DTSTART'));
  expect(dtstarts.length).toBeGreaterThan(0);
  for (const line of dtstarts) {
    expect(/^DTSTART:\d{8}T\d{6}Z$/.test(line) || /^DTSTART;VALUE=DATE:\d{8}$/.test(line), line).toBe(true);
  }
  // Seeded booking lock must emit a reminder VALARM (default 30 minutes).
  expect(unfolded).toContain('BEGIN:VALARM');
  expect(unfolded.some(line => /^TRIGGER:-PT\d+M$/.test(line))).toBe(true);
  expect(unfolded).toContain('TRIGGER:-PT30M');

  // Private notes, booking remarks and private checklist/preference records never leak.
  expect(text).not.toContain(seeded.canary.note);
  expect(text).not.toContain(seeded.canary.remark);
  expect(text).not.toContain('M5_CANARY_');
  expect(text.toLowerCase()).not.toContain('remark');
});

test('share card dialog switches 票根/浮岛 and 单日/全程 live previews and exports untainted 2x PNG', async ({ page }) => {
  await openSample(page);
  await page.getByRole('button', { name: '分享长图', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: '分享行程长图' })).toBeVisible();

  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);

  const styleGroup = dialog.getByRole('group', { name: '分享风格' });
  const scopeGroup = dialog.getByRole('group', { name: '分享范围' });
  const canvas = dialog.getByRole('img', { name: '分享长图实时预览' });

  await styleGroup.getByRole('button', { name: '票根', exact: true }).click();
  await expect(styleGroup.getByRole('button', { name: '票根', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await scopeGroup.getByRole('button', { name: '单日', exact: true }).click();
  await expect(canvas).toHaveAttribute('data-ready', 'true');
  expect(await canvas.evaluate((el: HTMLCanvasElement) => el.width)).toBe(2160);
  const railDayHeight = await canvas.evaluate((el: HTMLCanvasElement) => el.height);

  await scopeGroup.getByRole('button', { name: '全程', exact: true }).click();
  await expect(canvas).toHaveAttribute('data-ready', 'true');
  await expect.poll(() => canvas.evaluate((el: HTMLCanvasElement) => el.height)).toBeGreaterThan(railDayHeight);

  await styleGroup.getByRole('button', { name: '浮岛', exact: true }).click();
  await expect(styleGroup.getByRole('button', { name: '浮岛', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(canvas).toHaveAttribute('data-ready', 'true');
  expect(await canvas.evaluate((el: HTMLCanvasElement) => el.toDataURL('image/png').startsWith('data:image/png;base64,'))).toBe(true);

  // Export full-trip Island card as real PNG (票根/单日 already verified above via canvas metrics).
  const fullDownloadPromise = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '下载 PNG', exact: true }).click();
  const fullDownload = await fullDownloadPromise;
  const fullPng = await readFile((await fullDownload.path())!);
  expect(fullDownload.suggestedFilename()).toMatch(/\.png$/);
  expect(fullPng.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  expect(fullPng.readUInt32BE(16)).toBe(2160);

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});

test('PWA manifest loads, SW registers under scope and offline reload opens saved local itinerary edits', async ({ page, context }) => {
  await openSample(page);

  // Local offline edit saved into IndexedDB.
  await page.getByRole('textbox', { name: '手动填写地点名称' }).fill('M5离线保存站');
  await page.getByRole('button', { name: '加入', exact: true }).click();
  await expect(page.getByRole('list', { name: '行程地点' })).toContainText('M5离线保存站');

  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), undefined, { timeout: 15_000 });

  const pwaInfo = await page.evaluate(async () => {
    const res = await fetch('/manifest.webmanifest');
    const manifest = await res.json();
    const reg = await navigator.serviceWorker.ready;
    return {
      status: res.status,
      type: res.headers.get('content-type') ?? '',
      startUrl: manifest.start_url,
      scopeField: manifest.scope,
      display: manifest.display,
      swScope: reg.scope,
      controller: navigator.serviceWorker.controller?.scriptURL ?? '',
      linkHref: document.querySelector('link[rel="manifest"]')?.getAttribute('href'),
    };
  });
  expect(pwaInfo.status).toBe(200);
  expect(pwaInfo.type).toContain('application/manifest+json');
  expect(pwaInfo.startUrl).toBe('./');
  expect(pwaInfo.scopeField).toBe('./');
  expect(pwaInfo.display).toBe('standalone');
  expect(pwaInfo.swScope).toBe(`${new URL(page.url()).origin}/`);
  expect(pwaInfo.controller).toBe(`${new URL(page.url()).origin}/sw.js`);
  expect(pwaInfo.linkHref).toContain('manifest.webmanifest');

  await context.setOffline(true);
  try {
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('杭州');
    await expect(page.getByRole('list', { name: '行程地点' })).toContainText('M5离线保存站');
    await expect(page.getByText('离线模式 · 修改已保存在本机', { exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page);
  } finally {
    await context.setOffline(false);
  }
});
