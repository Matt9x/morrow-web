import { test, expect, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route('**/*', (route) => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
});

const firstStoredProtectionForVisit = (page: Page, visitId: string) => page.evaluate((vid) => new Promise<unknown>((resolve, reject) => {
  const request = indexedDB.open('morrow-web-v1');
  request.onerror = () => reject(request.error);
  request.onsuccess = () => {
    const database = request.result;
    const read = database.transaction('trips').objectStore('trips').getAll();
    read.onsuccess = () => {
      const found = read.result.find((doc: { core: { visits: Array<{ id: string }> } }) => doc.core.visits.some(v => v.id === vid));
      resolve(found?.visitDetails?.[vid]?.protection ?? null);
      database.close();
    };
    read.onerror = () => { database.close(); reject(read.error); };
  };
}), visitId);

test('desktop on-trip toggle, preview clock, check-in persistence, undo stack and exit work end to end', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /查看合成示例/ }).click();
  await expect(page.locator('.trip-workspace')).toBeVisible();

  await page.getByRole('button', { name: '进入随行视图' }).click();
  const view = page.locator('section.today-view');
  await expect(view).toBeVisible();
  await expect(view).toHaveAttribute('data-phase', 'before');
  await expect(view).toContainText('距出发');

  // Preview clock switches non-trip day into simulated on-trip state.
  await page.getByLabel('预览时刻', { exact: true }).selectOption('13:00');
  await expect(view).toHaveAttribute('data-preview', 'true');
  await expect(view).toHaveAttribute('data-phase', 'during');
  await expect(view).toContainText('预览时刻生效中：13:00');

  // Sequential check-in persists to IndexedDB via setProtection and arms undo stack.
  const firstPending = view.locator('.today-stop-actions button[aria-label^="打卡完成"]').first();
  const label = await firstPending.getAttribute('aria-label');
  const title = label!.replace(/^打卡完成 /, '');
  const visitId = await page.locator(`.today-stop-row:has(button[aria-label="${label}"])`).getAttribute('data-stop-id');
  await firstPending.click();

  const cancelBtn = view.locator(`.today-stop-actions button[aria-label="取消打卡 ${title}"]`).first();
  await expect(cancelBtn).toHaveAttribute('aria-pressed', 'true');
  expect(await firstStoredProtectionForVisit(page, visitId!)).toEqual({ locked: true, reason: 'completed' });
  await expect(page.getByRole('button', { name: '撤销上一项修改' })).toBeEnabled();

  // Reload persists the completed status; TodayView stays consistent after re-entry.
  await page.reload();
  await page.getByRole('button', { name: '进入随行视图' }).click();
  await expect(page.locator('.today-stop-actions button[aria-label="取消打卡 ' + title + '"]')).toHaveAttribute('aria-pressed', 'true');

  // Uncheck restores unlocked for non-booking stop.
  await page.locator(`.today-stop-actions button[aria-label="取消打卡 ${title}"]`).first().click();
  await expect(page.locator(`.today-stop-actions button[aria-label="打卡完成 ${title}"]`).first()).toHaveAttribute('aria-pressed', 'false');
  expect(await firstStoredProtectionForVisit(page, visitId!)).toBeNull();

  await view.getByRole('button', { name: '返回行程工作台' }).click();
  await expect(page.locator('.trip-workspace')).toBeVisible();
  await expect(view).toHaveCount(0);
});

test('mobile bottom bar toggles TodayView and emergency Repair shortcuts preselect unlocked targets without overflow', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: /查看合成示例/ }).click();
  await expect(page.locator('.trip-workspace')).toBeVisible();

  const mobileNav = page.getByRole('navigation', { name: '手机视图' });
  const onTripTab = mobileNav.getByRole('button', { name: '随行', exact: true });
  await onTripTab.click();
  await expect(onTripTab).toHaveAttribute('aria-pressed', 'true');
  await expect(mobileNav.getByRole('button', { name: '行程', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('section.today-view')).toBeVisible();

  const bar = page.locator('.today-emergency');
  await bar.getByRole('button', { name: '现场下雨换室内' }).click();
  const dialog = page.getByRole('dialog', { name: '临时变化，尽量少改' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('发生了什么')).toHaveValue('rain');
  const targetValue = await dialog.getByLabel('哪一项附近需要调整').inputValue();
  expect(targetValue).not.toBe('');
  const selectedText = await dialog.getByLabel('哪一项附近需要调整').locator('option:checked').innerText();
  expect(selectedText).not.toContain('已保护');
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(dialog).toBeHidden();

  await bar.getByRole('button', { name: '走累了减步行' }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('发生了什么')).toHaveValue('fatigue');
  await expect(dialog.getByText('从这里到当日结束最多还能走（米）')).toBeVisible();
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();

  // Switching to 行程 tab exits on-trip mode cleanly.
  await mobileNav.getByRole('button', { name: '行程', exact: true }).click();
  await expect(page.locator('.trip-workspace')).toBeVisible();
  await expect(onTripTab).toHaveAttribute('aria-pressed', 'false');

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
});

test('preview date selector alone switches day without countdowns, and agent handoff from Repair exits TodayView', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('morrow.connections.v1', JSON.stringify({ baseURL: 'https://api.example.com/v1', model: 'mock-review-model', apiKey: 'sk-offline-test-key', amapKey: '' }));
  });
  await page.goto('/');
  await page.getByRole('button', { name: /查看合成示例/ }).click();
  await expect(page.locator('.trip-workspace')).toBeVisible();

  await page.getByRole('button', { name: '进入随行视图' }).click();
  const view = page.locator('section.today-view');
  await expect(view).toBeVisible();
  await expect(view).toHaveAttribute('data-phase', 'before');

  const dateSelect = page.getByLabel('预览日期', { exact: true });
  const options = await dateSelect.locator('option').all();
  expect(options.length).toBeGreaterThanOrEqual(2);
  const day2Value = await options[1]!.getAttribute('value');
  const day2Label = (await options[1]!.innerText()).split(' · ')[0]!;
  await dateSelect.selectOption(day2Value!);

  // Switching preview day alone updates displayed day immediately and keeps real non-trip phase without fake countdowns.
  await expect(view).toHaveAttribute('data-preview', 'false');
  await expect(view.locator('.today-subline')).toContainText('Day 2');
  await expect(view.locator('.today-timeline-head')).toContainText(day2Label);
  await expect(view.locator('.today-countdown-value')).toHaveText('进入行程日后显示');

  // Open Repair -> hand off to online Agent -> TodayView must close so conversation progress is visible.
  await view.locator('.today-emergency').getByRole('button', { name: '现场下雨换室内' }).click();
  const dialog = page.getByRole('dialog', { name: '临时变化，尽量少改' });
  await expect(dialog).toBeVisible();
  const handoff = dialog.getByRole('button', { name: '交给在线 Agent 综合重排' });
  await expect(handoff).toBeVisible();
  await handoff.click();

  await expect(dialog).toBeHidden();
  await expect(view).toHaveCount(0);
  await expect(page.locator('.trip-workspace')).toBeVisible();
  await expect(page.locator('#trip-assistant')).toBeVisible();
});

test('M2 WeatherBanner: offline manual rain repair in TodayView and browser-direct rain forecast into Repair preselection', async ({ page }) => {
  const externalRequests: string[] = [];
  page.on('request', req => {
    const u = req.url();
    if (!u.startsWith('http://127.0.0.1:') && !u.startsWith('data:')) externalRequests.push(u);
  });

  // 1. Offline / no-key: banner mounts on workbench day header and TodayView with zero external requests; manual shortcut opens rain Repair.
  await page.goto('/');
  await page.getByRole('button', { name: /查看合成示例/ }).click();
  await expect(page.locator('.trip-workspace')).toBeVisible();
  const wbBanner = page.locator('.itinerary-pane .weather-banner');
  await expect(wbBanner).toBeVisible();
  await expect(wbBanner).toHaveAttribute('data-weather-kind', 'offline');
  await expect(wbBanner).toContainText('未获取实测天气');

  await page.getByRole('button', { name: '进入随行视图' }).click();
  const todayBanner = page.locator('.today-view .weather-banner');
  await expect(todayBanner).toBeVisible();
  await expect(todayBanner).toHaveAttribute('data-weather-kind', 'offline');
  // Single manual rain entry on TodayView: banner stays compact without a duplicate rain button; emergency bar is the one entry.
  await expect(todayBanner.getByRole('button')).toHaveCount(0);
  await expect(page.locator('.today-emergency').getByRole('button')).toHaveCount(2);
  await page.locator('.today-emergency').getByRole('button', { name: '现场下雨换室内' }).click();
  const repairDialog = page.getByRole('dialog', { name: '临时变化，尽量少改' });
  await expect(repairDialog).toBeVisible();
  await expect(repairDialog.getByLabel('发生了什么')).toHaveValue('rain');
  await repairDialog.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(repairDialog).toBeHidden();
  await expect(page.locator('.today-view')).toBeVisible();
  expect(externalRequests).toEqual([]);

  // 2. Browser-direct rain forecast intercepted at restapi.amap.com (zero real network): rain banner -> 一键室内改程.
  const dayDates = await page.evaluate(() => new Promise<string[]>((resolve, reject) => {
    const req = indexedDB.open('morrow-web-v1');
    req.onsuccess = () => {
      const db = req.result;
      const all = db.transaction('trips').objectStore('trips').getAll();
      all.onsuccess = () => { resolve(all.result[0].core.days.map((d: { date: string }) => d.date)); db.close(); };
      all.onerror = () => reject(all.error);
    };
    req.onerror = () => reject(req.error);
  }));
  const startDate = dayDates[0]!;
  const day2Date = dayDates[1] ?? startDate;
  const weatherJson = (city: string) => ({
    status: '1', info: 'OK', infocode: '10000',
    forecasts: [{
      city, adcode: '330100', reporttime: '预报08:00',
      casts: [
        { date: startDate, dayweather: '小雨', nightweather: '阴', daytemp: '14', nighttemp: '8', daywind: '东风', nightwind: '东风', daypower: '3', nightpower: '2' },
        { date: day2Date, dayweather: '晴', nightweather: '晴', daytemp: '18', nighttemp: '10', daywind: '南风', nightwind: '南风', daypower: '2', nightpower: '2' },
      ],
    }],
  });
  const liveJson = { status: '1', info: 'OK', infocode: '10000', lives: [{ city: '杭州', weather: '阴', temperature: '12', winddirection: '东', windpower: '3', humidity: '80%', reporttime: '08:00' }] };
  await page.route('https://restapi.amap.com/**', async route => {
    const url = route.request().url();
    if (url.includes('/v3/config/district')) return route.fulfill({ json: { status: '1', districts: [{ adcode: '330100', name: '杭州市' }] } });
    if (url.includes('extensions=all')) return route.fulfill({ json: weatherJson('杭州市') });
    if (url.includes('weatherInfo')) return route.fulfill({ json: liveJson });
    return route.fulfill({ json: { status: '1', pois: [] } });
  });
  await page.evaluate(() => {
    localStorage.setItem('morrow.connections.v1', JSON.stringify({ amapKey: 'e2e-browser-direct-key', baseURL: '', model: '', apiKey: '' }));
  });
  await page.reload();
  await expect(page.locator('.itinerary-pane .weather-banner')).toHaveAttribute('data-weather-kind', 'rain', { timeout: 10000 });
  await expect(page.locator('.itinerary-pane .weather-banner')).toContainText('浏览器直连');
  await expect(page.locator('.itinerary-pane .weather-banner')).toContainText('未锁定户外站点');

  await page.locator('.itinerary-pane .weather-banner').getByRole('button', { name: '一键室内改程' }).click();
  await expect(repairDialog).toBeVisible();
  await expect(repairDialog.getByLabel('发生了什么')).toHaveValue('rain');
  const selectedLabel = await repairDialog.getByLabel('哪一项附近需要调整').locator('option:checked').innerText();
  expect(selectedLabel).toContain('湖滨步行街');
  await repairDialog.getByRole('button', { name: '关闭', exact: true }).click();
});
