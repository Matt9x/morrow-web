import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

const demo = process.env.MORROW_DEMO_URL ?? 'http://127.0.0.1:4189/morrow-web/';

function watchStaticRequests(page: Page) {
  const bad: string[] = [];
  const root = new URL(demo);
  page.on('request', request => {
    const url = new URL(request.url());
    if (['blob:', 'data:'].includes(url.protocol)) return;
    if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname) ||
        /\/(?:api|_AMapService)\//.test(url.pathname)) bad.push(url.pathname);
  });
  page.on('response', r => { if (r.status() >= 400) bad.push(r.status() + ' ' + new URL(r.url()).pathname); });
  page.on('pageerror', e => bad.push(e.name + ': ' + e.message));
  return bad;
}

test('public subpath replays one rejected proposal, corrects, confirms, undoes and imports offline', async ({ page, browser }) => {
  const bad = watchStaticRequests(page);
  await page.goto(demo);
  await page.getByRole('button', { name: '回放一次冲突修正' }).click();
  const replay = page.getByRole('dialog', { name: '雨天改程，保住返程' });
  await expect(replay).toContainText('离线回放');
  await expect(replay.getByRole('button', {name:'确认保存修正草案'})).toHaveCount(0);
  await replay.getByRole('button', {name:'核验首案'}).click();
  await expect(replay).toContainText('首案被拒');
  await expect(replay).toContainText('16:40');
  await expect(replay.getByRole('button', {name:'确认保存修正草案'})).toHaveCount(0);
  await replay.getByRole('button', {name:'补查替代路段'}).click();
  await expect(replay).toContainText('近处室内展馆 → 返程车站');
  await replay.getByRole('button', {name:'生成修正提案'}).click();
  await expect(replay).toContainText('15:45');
  await expect(replay).toContainText('保留 4 项已保护安排');
  await replay.getByRole('button', {name:'确认保存修正草案'}).click();
  const visits = page.getByRole('list', {name:'行程地点'});
  await expect(visits).toContainText('近处室内展馆');
  await expect(visits).not.toContainText('户外公园');
  await expect(page.getByRole('button', { name: '打开对话' })).toBeVisible();
  await expect(page.getByText('本地演示')).toBeVisible();
  await expect(page.getByRole('button', {name:'查询当日路线'})).toHaveCount(0);
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', {name:'备份 JSON'}).click();
  const download = await downloading;
  const bytes = await readFile((await download.path())!);
  await page.getByRole('button', {name:'撤销上一项修改'}).click();
  await expect(visits).toContainText('户外公园');
  await expect(visits).not.toContainText('近处室内展馆');

  const context = await browser.newContext();
  try {
    const reader = await context.newPage();
    const importRequests = watchStaticRequests(reader);
    await reader.goto(demo);
    await reader.locator('input[type=file]').setInputFiles({name:'public-trip.json',mimeType:'application/json',buffer:bytes});
    await reader.getByRole('button', {name:/第 2 天/}).click();
    await expect(reader.getByRole('list', {name:'行程地点'})).toContainText('近处室内展馆');
    await reader.reload();
    await reader.getByRole('button', {name:/第 2 天/}).click();
    await expect(reader.getByRole('list', {name:'行程地点'})).toContainText('近处室内展馆');
    expect(importRequests).toEqual([]);
  } finally { await context.close(); }
  expect(bad).toEqual([]);
});

test('mobile visitor can choose a destination and inspect local routes', async ({page}) => {
  const bad = watchStaticRequests(page);
  await page.setViewportSize({width:390,height:844});
  await page.goto(demo);
  await page.getByRole('button',{name:/还没想好去哪/}).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button',{name:'比较目的地'}).click();
  await dialog.getByRole('button',{name:'选择嘉兴', exact:true}).click();
  await dialog.getByRole('button',{name:'确认目的地并创建行程'}).click();
  await expect(page.getByRole('heading',{level:1})).toHaveText('嘉兴行程');
  await page.getByRole('navigation',{name:'手机视图'}).getByRole('button',{name:'路线'}).click();
  await expect(page.getByRole('heading',{name:'当日路线'})).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  expect(bad).toEqual([]);
});
