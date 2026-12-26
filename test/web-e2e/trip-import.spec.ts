import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';

const demo = process.env.MORROW_DEMO_URL ?? 'http://127.0.0.1:4189/morrow-web/';
const shots = join('test-results', 'trip-import-evidence');

type StoredTrip = {
  id: string;
  request: { city: string; startDate: string; dayCount: number };
  core: { visits: { id: string; placeId: string; title: string }[] };
  visitDetails: Record<string, { protection?: { locked: boolean; reason?: string } }>;
  placeDetails: Record<string, { estimated: boolean; coordinate: unknown; retrievedAt: string | null }>;
};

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

async function storedOperations(page: Page): Promise<{ tripId: string; opId: string }[]> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('morrow-web-v1');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const rows = await new Promise<{ tripId: string; opId: string }[]>((resolve, reject) => {
      const transaction = db.transaction('operations', 'readonly');
      const request = transaction.objectStore('operations').getAll();
      request.onsuccess = () => resolve(request.result as { tripId: string; opId: string }[]);
      request.onerror = () => reject(request.error);
    });
    db.close();
    return rows;
  });
}

async function openPasteDialog(page: Page): Promise<Locator> {
  await page.goto(demo);
  await page.getByRole('button', { name: /已有行程临时有变/ }).click();
  const dialog = page.getByRole('dialog', { name: '新建一段行程' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('tab', { name: /粘贴已有行程/ })).toHaveAttribute('aria-selected', 'true');
  return dialog;
}

async function buildPreview(dialog: Locator): Promise<void> {
  await dialog.getByRole('button', { name: '填入示例文本' }).click();
  await expect(dialog.getByLabel('粘贴内容', { exact: true })).toHaveValue(/G100/);
  await dialog.getByRole('button', { name: '解析为行程草案' }).click();
  await expect(dialog.locator('.import-summary p')).toHaveText('识别出 2 天 · 6 个地点 · 3 项已锁定 · 6 项待核实');
}

test.beforeAll(async () => { await mkdir(shots, { recursive: true }); });

test('desktop: sample SMS becomes a draft, lock override persists, refresh restores it', async ({ page }) => {
  const dialog = await openPasteDialog(page);
  await page.screenshot({ path: join(shots, 'desktop-import-input.png') });
  await buildPreview(dialog);

  await expect(dialog.locator('[data-import-item]')).toHaveCount(6);
  await expect(dialog.locator('.import-lock[aria-pressed="true"]')).toHaveCount(3);
  await expect(dialog.locator('.import-unknown')).toHaveCount(6);
  await expect(dialog.locator('.import-raw summary', { hasText: '查看原文' })).toHaveCount(6);
  await expect(dialog.getByRole('button', { name: '解除「浙江省博物馆」' })).toBeVisible();
  const importDate = dialog.locator('.setup-import-meta').getByLabel('出发日期', { exact: true });
  await expect(importDate).toHaveValue('2026-12-20');
  await importDate.fill('2026-12-24');
  await expect(dialog.getByText('12 月 24 日')).toBeVisible();
  await page.screenshot({ path: join(shots, 'desktop-import-preview.png') });

  await dialog.getByRole('button', { name: '解除「浙江省博物馆」' }).click();
  await expect(dialog.locator('.import-summary')).toContainText('2 项已锁定');
  await dialog.getByRole('button', { name: '锁定「灵隐寺」' }).click();
  await expect(dialog.locator('.import-summary')).toContainText('3 项已锁定');
  await expect(dialog.getByRole('button', { name: '解除「灵隐寺」' })).toHaveAttribute('aria-pressed', 'true');

  await dialog.getByRole('button', { name: '确认创建行程' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('杭州行程');
  const badge = page.getByTestId('import-protection-summary');
  await expect(badge).toHaveText('已保护 3 项 · 6 个地点待核实');

  await page.locator('.day-tab').nth(1).click();
  await expect(page.locator('.visit-list').getByText('灵隐寺', { exact: true })).toBeVisible();
  await expect(page.locator('.protection-tag')).toContainText('已锁');
  await page.screenshot({ path: join(shots, 'desktop-import-workbench.png'), fullPage: true });

  const trips = await storedTrips(page);
  const imported = trips.find((trip) => trip.request.city === '杭州');
  expect(imported).toBeTruthy();
  expect(imported!.request).toMatchObject({ city: '杭州', startDate: '2026-12-24', dayCount: 2 });
  expect(imported!.core.visits).toHaveLength(6);
  const locked = Object.values(imported!.visitDetails).filter((detail) => detail.protection?.locked);
  expect(locked).toHaveLength(3);
  expect(locked.map((detail) => detail.protection?.reason).sort()).toEqual(['booking', 'booking', 'manual'].sort());
  const sources = Object.values(imported!.placeDetails);
  expect(sources).toHaveLength(6);
  for (const source of sources) {
    expect(source.estimated).toBe(true);
    expect(source.coordinate).toBeNull();
    expect(source.retrievedAt).toBeNull();
  }
  const operations = (await storedOperations(page)).filter((operation) => operation.tripId === imported!.id);
  expect(operations).toHaveLength(1);

  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('杭州行程');
  await expect(page.getByTestId('import-protection-summary')).toHaveText('已保护 3 项 · 6 个地点待核实');
  await page.locator('.day-tab').nth(1).click();
  await expect(page.locator('.visit-list').getByText('灵隐寺', { exact: true })).toBeVisible();
  await expect(page.locator('.protection-tag')).toContainText('已锁');
});

test('mobile 375px: preview keeps confirm reachable and creates the same protected trip', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  const dialog = await openPasteDialog(page);
  await buildPreview(dialog);

  const viewport = page.viewportSize()!;
  const confirm = dialog.getByRole('button', { name: '确认创建行程' });
  await expect(confirm).toBeVisible();
  const box = await confirm.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
  await expect(dialog.locator('[data-import-item]')).toHaveCount(6);
  await page.screenshot({ path: join(shots, 'mobile-import-preview.png') });

  await dialog.getByRole('button', { name: '锁定「灵隐寺」' }).click();
  await expect(dialog.locator('.import-summary')).toContainText('4 项已锁定');
  await confirm.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('杭州行程');
  await expect(page.getByTestId('import-protection-summary')).toHaveText('已保护 4 项 · 6 个地点待核实');
  await page.screenshot({ path: join(shots, 'mobile-import-workbench.png'), fullPage: true });

  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('杭州行程');
  await expect(page.getByTestId('import-protection-summary')).toHaveText('已保护 4 项 · 6 个地点待核实');
});
