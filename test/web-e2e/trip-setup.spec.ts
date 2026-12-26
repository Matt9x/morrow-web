import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';

const demo = process.env.MORROW_DEMO_URL ?? 'http://127.0.0.1:4189/morrow-web/';
const shots = join('test-results', 'trip-setup-evidence');

type StoredTrip = { id: string; request: Record<string, unknown> };
async function storedTrips(page: Page): Promise<StoredTrip[]> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('morrow-web-v1');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const rows = await new Promise<StoredTrip[]>((resolve, reject) => {
      const transaction = db.transaction('trips', 'readonly');
      const request = transaction.objectStore('trips').getAll();
      request.onsuccess = () => resolve(request.result as StoredTrip[]);
      request.onerror = () => reject(request.error);
    });
    db.close();
    return rows;
  });
}

async function openBlankDialog(page: Page) {
  await page.goto(demo);
  await page.getByRole('button', { name: '新建行程', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '新建一段行程' });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function fillCore(dialog: Locator, city: string) {
  await dialog.getByLabel('城市', { exact: true }).fill(city);
  await dialog.getByLabel('出发日期', { exact: true }).fill('2026-12-20');
  await dialog.locator('.setup-core select').selectOption('2');
  await dialog.getByLabel('同行人数', { exact: true }).fill('3');
}

test.beforeAll(async () => { await mkdir(shots, { recursive: true }); });

test('desktop: four core fields create a trip, advanced constraints stay unset or land in IndexedDB', async ({ page }) => {
  await page.goto(demo);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('行程常变');
  await expect(page.getByRole('button', { name: '导入行程备份' })).toBeVisible();
  await expect(page.getByRole('button', { name: '查看合成示例' })).toBeVisible();
  await expect(page.getByRole('button', { name: /已有行程临时有变/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /还没想好去哪/ })).toBeVisible();
  await page.screenshot({ path: join(shots, 'desktop-home.png'), fullPage: true });

  const dialog = await openBlankDialog(page);
  await expect(dialog.getByRole('tab', { name: /新建空白行程/ })).toHaveAttribute('aria-selected', 'true');
  await expect(dialog.getByRole('tab', { name: /粘贴已有行程/ })).toHaveAttribute('aria-selected', 'false');
  await expect(dialog.getByText('已设 0 项')).toBeVisible();
  await expect(dialog.getByLabel('总预算（元）', { exact: true })).toBeHidden();
  for (const label of ['城市', '出发日期', '同行人数']) await expect(dialog.getByLabel(label, { exact: true })).toBeVisible();
  await expect(dialog.locator('.setup-core select')).toHaveAccessibleName('行程天数');
  await page.screenshot({ path: join(shots, 'desktop-dialog-blank.png') });

  await fillCore(dialog, '杭州');
  await dialog.getByRole('button', { name: '创建行程' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('杭州行程');
  await expect(page.locator('.day-facts')).toContainText('未设置');
  await expect(page.locator('.day-facts')).toContainText('待核实');

  const [first] = (await storedTrips(page)).filter((trip) => trip.request.city === '杭州');
  expect(first).toBeTruthy();
  expect(first!.request).toMatchObject({
    city: '杭州', startDate: '2026-12-20', dayCount: 2, people: 3,
    hotel: null, hotelCostMinor: null, totalBudgetMinor: null,
    maxWalkMeters: null, maxTransfers: null, mustVisit: [], preferences: [], naturalLanguage: '',
    dailyStart: '09:00', dailyEnd: '18:00',
  });
  await page.screenshot({ path: join(shots, 'desktop-trip-created.png'), fullPage: true });

  await page.locator('.trip-switch-button').click();
  await page.getByRole('menuitem', { name: '新建行程' }).click();
  const second = page.getByRole('dialog', { name: '新建一段行程' });
  await fillCore(second, '绍兴');
  await second.getByRole('button', { name: '慢节奏' }).click();
  await expect(second.getByRole('button', { name: '慢节奏' })).toHaveAttribute('aria-pressed', 'true');
  await expect(second.getByText('已设 1 项')).toBeVisible();
  await second.locator('.setup-advanced > summary').click();
  await expect(second.getByLabel('详细偏好与节奏', { exact: true })).toHaveValue('慢节奏');
  await second.getByLabel('详细偏好与节奏', { exact: true }).fill('慢节奏，带娃');
  await expect(second.getByRole('button', { name: '博物馆优先' })).toHaveAttribute('aria-pressed', 'false');
  await expect(second.getByRole('button', { name: '慢节奏' })).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: join(shots, 'desktop-dialog-advanced.png') });

  await second.getByRole('tab', { name: /粘贴已有行程/ }).click();
  const paste = second.getByLabel('粘贴内容', { exact: true });
  await expect(paste).toBeVisible();
  await paste.fill('12 月 20 日 08:15 深圳北 → 杭州东 G100；21 日 17:40 返程。');
  await expect(second.getByRole('button', { name: '解析为行程草案' })).toBeEnabled();
  await page.screenshot({ path: join(shots, 'desktop-dialog-paste.png') });

  await second.getByRole('tab', { name: /新建空白行程/ }).click();
  await expect(second.getByLabel('城市', { exact: true })).toHaveValue('绍兴');
  await expect(second.getByLabel('详细偏好与节奏', { exact: true })).toHaveValue('慢节奏，带娃');
  await expect(second.getByLabel('出发日期', { exact: true })).toHaveValue('2026-12-20');
  await second.getByRole('tab', { name: /粘贴已有行程/ }).click();
  await expect(second.getByLabel('粘贴内容', { exact: true })).toHaveValue('12 月 20 日 08:15 深圳北 → 杭州东 G100；21 日 17:40 返程。');
  await second.getByRole('tab', { name: /新建空白行程/ }).click();

  await second.getByLabel('住宿地点', { exact: true }).fill('鲁迅故里附近');
  await second.getByLabel('总预算（元）', { exact: true }).fill('3000');
  await second.getByLabel('最多步行（米）', { exact: true }).fill('6000');
  await second.getByLabel('必去地点', { exact: true }).fill('鲁迅故里，沈园');
  await second.getByRole('button', { name: '博物馆优先' }).click();
  await expect(second.getByText('已设 5 项')).toBeVisible();
  await second.getByRole('button', { name: '创建行程' }).click();
  await expect(second).toBeHidden();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('绍兴行程');
  await expect(page.locator('.day-facts')).toContainText('6.0 km');
  await expect(page.locator('.day-facts')).toContainText('¥3,000');

  const [saved] = (await storedTrips(page)).filter((trip) => trip.request.city === '绍兴');
  expect(saved!.request).toMatchObject({
    hotel: '鲁迅故里附近', totalBudgetMinor: 300000, maxWalkMeters: 6000,
    hotelCostMinor: null, maxTransfers: null, mustVisit: ['鲁迅故里', '沈园'],
    preferences: ['慢节奏', '带娃', '博物馆优先'], naturalLanguage: '',
  });
  await page.screenshot({ path: join(shots, 'desktop-trip-constraints.png'), fullPage: true });
});

test('desktop: homepage scenario cards open the paste tab and destination comparison', async ({ page }) => {
  await page.goto(demo);
  await page.getByRole('button', { name: /已有行程临时有变/ }).click();
  const setup = page.getByRole('dialog', { name: '新建一段行程' });
  await expect(setup.getByRole('tab', { name: /粘贴已有行程/ })).toHaveAttribute('aria-selected', 'true');
  await expect(setup.getByLabel('粘贴内容', { exact: true })).toBeFocused();
  await setup.getByRole('button', { name: '取消' }).click();
  await expect(setup).toBeHidden();

  await page.getByRole('button', { name: /还没想好去哪/ }).click();
  const discovery = page.getByRole('dialog', { name: '还没想好去哪' });
  await expect(discovery).toBeVisible();
  await expect(discovery.getByRole('button', { name: '比较目的地' })).toBeVisible();
  await discovery.getByRole('button', { name: '关闭目的地选择' }).click();
  await expect(discovery).toBeHidden();
});

test('mobile 375px: dialog fits one screen and both cards trigger their entry', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto(demo);
  await expect(page.getByRole('button', { name: /已有行程临时有变/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /还没想好去哪/ })).toBeVisible();
  await page.screenshot({ path: join(shots, 'mobile-home.png'), fullPage: true });

  await page.getByRole('button', { name: '新建行程', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '新建一段行程' });
  await expect(dialog).toBeVisible();
  const viewport = page.viewportSize()!;
  const visible = [
    dialog.getByRole('heading', { name: '新建一段行程' }),
    dialog.getByRole('tab', { name: /新建空白行程/ }),
    dialog.getByRole('tab', { name: /粘贴已有行程/ }),
    dialog.getByLabel('城市', { exact: true }),
    dialog.getByLabel('出发日期', { exact: true }),
    dialog.locator('.setup-core select'),
    dialog.getByLabel('同行人数', { exact: true }),
    dialog.locator('.setup-rhythm'),
    dialog.getByText('更多约束', { exact: true }),
    dialog.getByRole('button', { name: '创建行程' }),
  ];
  for (const target of visible) {
    const box = await target.boundingBox();
    expect(box, 'target should have a box').not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
  }
  const overflow = await dialog.locator('.setup-panels').evaluate((element) => element.scrollHeight - element.clientHeight);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: join(shots, 'mobile-dialog-blank.png') });

  await dialog.getByRole('button', { name: '取消' }).click();
  await page.getByRole('button', { name: /已有行程临时有变/ }).click();
  const pasteDialog = page.getByRole('dialog', { name: '新建一段行程' });
  await expect(pasteDialog.getByRole('tab', { name: /粘贴已有行程/ })).toHaveAttribute('aria-selected', 'true');
  await expect(pasteDialog.getByLabel('粘贴内容', { exact: true })).toBeVisible();
  await page.screenshot({ path: join(shots, 'mobile-dialog-paste.png') });
  await pasteDialog.getByRole('button', { name: '取消' }).click();

  await page.getByRole('button', { name: /还没想好去哪/ }).click();
  await expect(page.getByRole('dialog', { name: '还没想好去哪' })).toBeVisible();
});
