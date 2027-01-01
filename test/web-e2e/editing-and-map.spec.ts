import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import type { TripDocument } from '../../packages/web-core/src/index.ts';

test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.route('**/api/**', route => route.fulfill({ status: 503, json: {} }));
});

async function sample(page: Page) {
  await page.goto('/?view=classic');
  await page.getByRole('button', { name: '查看合成示例' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('杭州行程');
}

async function stored(page: Page) {
  return page.evaluate(() => new Promise<TripDocument>((resolve, reject) => {
    const open = indexedDB.open('morrow-web-v1');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const read = db.transaction('trips').objectStore('trips').getAll();
      read.onsuccess = () => { db.close(); resolve(read.result[0]); };
      read.onerror = () => { db.close(); reject(read.error); };
    };
  }));
}

async function failNextTripWrite(page: Page) {
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name !== 'trips') return put.apply(this, args);
      IDBObjectStore.prototype.put = put;
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    };
  });
}

test('an invalid or failed edit stays open; moving to another date updates both local times in one revision', async ({ page }) => {
  await sample(page);
  const before = await stored(page);
  const [source, target] = before.core.days;
  const first = source.visitIds[0];
  await page.locator('li.visit-item').first().getByRole('button', { name: /^编辑/ }).click();
  const dialog = page.getByRole('dialog');
  const save = dialog.getByRole('button', { name: '保存', exact: true });
  await dialog.getByLabel('目标日期').selectOption(target.id);
  await dialog.getByLabel('到达时间').fill('13:00');
  await expect(dialog.getByRole('alert')).toContainText('离开时间');
  await expect(save).toBeDisabled();
  await dialog.getByLabel('离开时间').fill('13:45');
  await failNextTripWrite(page);
  await save.click();
  await expect(dialog.getByRole('alert')).toContainText('保存失败');
  await expect(dialog.getByLabel('目标日期')).toHaveValue(target.id);
  expect((await stored(page)).revision).toBe(before.revision);
  await save.click();
  await expect(dialog).toBeHidden();
  const moved = await stored(page);
  expect(moved.revision).toBe(before.revision + 1);
  expect(moved.core.days[0].visitIds).not.toContain(first);
  expect(moved.core.days[1].visitIds[1]).toBe(first);
  expect(moved.core.visits.find(v => v.id === first)).toMatchObject({ dayId: target.id,
    timing: { arrival: target.date + 'T13:00:00+08:00', depart: target.date + 'T13:45:00+08:00' } });
  await page.getByRole('button', { name: '撤销上一项修改' }).click();
  await expect.poll(async () => (await stored(page)).core.days[0].visitIds).toEqual(source.visitIds);
});

test('constraints keep the draft through validation and failed storage, then close on successful save', async ({ page }) => {
  await sample(page);
  await page.getByRole('button', { name: '行程约束', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const save = dialog.getByRole('button', { name: '保存约束' });
  const people = dialog.getByLabel('同行人数');
  await people.fill('0');
  await expect(dialog.getByRole('alert')).toContainText('同行人数');
  await expect(save).toBeDisabled();
  await people.fill('4');
  await failNextTripWrite(page);
  await save.click();
  await expect(dialog.getByRole('alert')).toContainText('保存失败');
  await expect(people).toHaveValue('4');
  await save.click();
  await expect(dialog).toBeHidden();
  expect((await stored(page)).request.people).toBe(4);
});

test('clear a stored booking without unlocking the stop; changing trips discards unsaved private note input', async ({ page }) => {
  await sample(page);
  const first = (await stored(page)).core.days[0].visitIds[0];
  await page.getByRole('button', { name: '已订？填回信息' }).first().click();
  await page.getByLabel('车次 / 交通编号').fill('TEST-TRAIN-9');
  await page.getByRole('button', { name: '保存并保护安排' }).click();
  await page.getByRole('button', { name: '查看预订' }).click();
  await page.getByRole('button', { name: '清空预订信息' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.reload();
  await expect(page.locator('li.visit-item').first().getByRole('button', { name: '已订？填回信息' })).toBeVisible();
  const details = (await stored(page)).visitDetails[first];
  expect(details.booking).toBeUndefined();
  expect(details.protection?.locked).toBe(true);

  const notes = page.locator('details[aria-label="私人笔记"]');
  await notes.locator('summary').click();
  await notes.getByLabel('私人笔记内容').fill('尚未保存的草稿');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '备份 JSON' }).click();
  const backup = JSON.parse(await readFile(await (await download).path(), 'utf8'));
  backup.document.request.city = '苏州';
  await page.locator('input[type=file]').setInputFiles({ name: 'copy.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('苏州行程');
  if (!await notes.evaluate((el: HTMLDetailsElement) => el.open)) await notes.locator('summary').click();
  await expect(notes.getByLabel('私人笔记内容')).toHaveValue('');
});

test('Escape cannot dismiss a busy login dialog, but works again after an error', async ({ page }) => {
  let release!: () => void;
  const reply = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/session', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { authenticated: false, requiresCode: true, localRequest: false } });
    await reply;
    return route.fulfill({ status: 401, json: { error: { code: 'SESSION_CODE_INVALID' } } });
  });
  await page.goto('/?view=classic');
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('实例口令（INSTANCE_CODE）').fill('invalid');
  await dialog.getByRole('button', { name: '登录会话' }).click();
  await expect(dialog).toHaveAttribute('aria-busy', 'true');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  release();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('retry a failed AMap loader, draw the three ordered legs, and do not rebuild on lock changes', async ({ page }) => {
  await page.route('**/api/health', route => route.fulfill({ json: { ready: true, serverAvailable: true,
    modelConfigured: false, mapConfigured: true, liveEnabled: true, quotaConfirmed: true, reasons: [] } }));
  await page.route('**/api/session', route => route.fulfill({ json: { authenticated: true, csrfToken: 'test', actorId: 'test', localRequest: true } }));
  await page.route('**/api/client-config', route => route.fulfill({ json: { amapJsKey: 'test', amapServiceHost: '/_AMapService' } }));
  let attempts = 0;
  await page.route('https://webapi.amap.com/loader.js', route => {
    if (++attempts === 1) return route.abort();
    return route.fulfill({ contentType: 'application/javascript', body: `
      let builds = 0;
      class Polyline { constructor({ path }) { this.path = path; } }
      window.AMapLoader = { load: async () => ({
        Pixel: class {}, Marker: class {}, Polyline,
        Map: class {
          constructor(el) { this.el = el; this.el.dataset.builds = ++builds; }
          add(items) { this.el.dataset.lines = items.filter(x => x instanceof Polyline && x.path.length === 2).length; }
          setFitView() {} destroy() {}
        },
      }) };
    ` });
  });
  await sample(page);
  const retry = page.getByRole('button', { name: '重试加载地图' });
  await expect(retry).toBeVisible();
  await expect(page.locator('script[data-amap-loader]')).toHaveCount(0);
  await retry.click();
  const host = page.locator('.map-canvas [data-builds]');
  await expect(host).toHaveAttribute('data-lines', '3');
  expect(attempts).toBe(2);
  const lock = page.locator('li.visit-item').first().locator('.lock-toggle');
  await lock.click();
  await expect(lock).toHaveAttribute('aria-pressed', 'true');
  await expect(host).toHaveAttribute('data-builds', '1');
  await page.getByRole('navigation', { name: '选择出行日期' }).getByRole('button', { name: /第 2 天/ }).click();
  await expect(host).toHaveAttribute('data-builds', '2');
});
