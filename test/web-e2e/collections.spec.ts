import { mockPlannerSync } from './planner-fixture';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test('pool, checklists and private notes work in workbench with undo, lock guard, private-free export and wire privacy', async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 950 });
  const capturedPlanBodies: string[] = [];
  await page.route('**/*', route => {
    const host = new URL(route.request().url()).hostname;
    return host === '127.0.0.1' || host === 'localhost' ? route.continue() : route.abort();
  });
  await page.route('**/api/health', route => route.fulfill({ json: {
    ready: true, serverAvailable: true, modelConfigured: true, mapConfigured: true, liveEnabled: true, quotaConfirmed: true, model: 'fixture', reasons: [],
  } }));
  await page.route('**/api/client-config', route => route.fulfill({ json: { amapJsKey: null, amapServiceHost: '/_AMapService' } }));
  await mockPlannerSync(page);
  await page.route('**/api/session', route => route.fulfill({ json: { csrfToken: 'col-fixture-csrf' } }));
  await page.route('**/api/plan-runs', route => {
    capturedPlanBodies.push(route.request().postData() ?? '');
    return route.fulfill({ contentType: 'text/event-stream', body: 'data: ' + JSON.stringify({ type: 'done', reason: 'completed', outcome: 'incomplete', message: '已完成离线协议测试。' }) + '\n\n' });
  });

  await page.goto('/');
  await page.getByRole('button', { name: '查看合成示例' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('杭州行程');

  // 1. Manual place straight into unscheduled pool, then schedule into day 2.
  await page.getByRole('textbox', { name: '手动填写地点名称' }).fill('泳池边咖啡屋');
  await page.getByRole('button', { name: '将手动填写地点放入待排池' }).click();
  const poolFold = page.locator('details.collection-fold').filter({ hasText: '备选 / 待排地点池' });
  await poolFold.locator('summary').click();
  await expect(poolFold).toContainText('泳池边咖啡屋');
  await expect(page.getByRole('list', { name: '行程地点' })).not.toContainText('泳池边咖啡屋');

  await poolFold.getByLabel('泳池边咖啡屋排入哪一天').selectOption({ index: 1 });
  await poolFold.getByRole('button', { name: '将泳池边咖啡屋排入第2天' }).click();
  await expect(poolFold).toContainText('待排池为空');
  await page.getByRole('navigation', { name: '选择出行日期' }).getByRole('button', { name: /第 2 天/ }).click();
  await expect(page.getByRole('list', { name: '行程地点' })).toContainText('泳池边咖啡屋');

  // 2. Park an unlocked visit on day 1 and undo it.
  await page.getByRole('navigation', { name: '选择出行日期' }).getByRole('button', { name: /第 1 天/ }).click();
  const firstCard = page.getByRole('list', { name: '行程地点' }).locator('li.visit-item').first();
  const title = (await firstCard.locator('h3').innerText()).trim();
  await firstCard.getByRole('button', { name: `将${title}暂移至待排池` }).click();
  await expect(poolFold).toContainText(title);
  await expect(page.getByRole('list', { name: '行程地点' }).locator('li.visit-item')).toHaveCount(1);
  await page.getByRole('button', { name: '撤销上一项修改' }).click();
  await expect(page.getByRole('list', { name: '行程地点' })).toContainText(title);
  await expect(poolFold).toContainText('待排池为空');

  // 3. Locked visit cannot be parked directly.
  await firstCard.getByRole('button', { name: /^保护/ }).click();
  await expect(firstCard.getByRole('button', { name: `${title}已保护，不能暂移至待排池` })).toBeDisabled();

  // 4. Shared and private checklists + private notes.
  const checkFold = page.locator('details.collection-fold').filter({ hasText: '出行清单' });
  await checkFold.locator('summary').click();
  await checkFold.getByLabel('共享清单分类').fill('药品');
  await checkFold.getByLabel('共享清单名称').fill('晕车药');
  await checkFold.getByRole('button', { name: '添加共享清单项' }).click();
  const sharedBox = checkFold.getByLabel('勾选共享清单：晕车药');
  await expect(sharedBox).not.toBeChecked();
  await sharedBox.check();
  await expect(sharedBox).toBeChecked();

  await checkFold.getByLabel('私人清单分类').fill('私人物品');
  await checkFold.getByLabel('私人清单名称').fill('PRIVATE_UI_CHECK_CANARY');
  await checkFold.getByRole('button', { name: '添加私人清单项' }).click();
  await expect(checkFold.getByLabel('勾选私人清单：PRIVATE_UI_CHECK_CANARY')).toBeVisible();

  const noteFold = page.locator('details.collection-fold').filter({ hasText: '私人笔记（' });
  await noteFold.locator('summary').first().click();
  await expect(noteFold.getByRole('note')).toContainText('不会发送给 AI 模型');
  await noteFold.getByLabel('私人笔记关联范围').selectOption('');
  await noteFold.getByLabel('私人笔记内容').fill('PRIVATE_UI_NOTE_CANARY_机密');
  await noteFold.getByRole('button', { name: '添加私人笔记' }).click();
  await expect(noteFold).toContainText('PRIVATE_UI_NOTE_CANARY_机密');

  // 5. Markdown export with optional extras never includes private fields.
  await page.getByLabel('含待排与共享清单').check().catch(async () => {
    await page.locator('.export-extras-label input').check();
  });
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 Markdown', exact: true }).click();
  const download = await downloading;
  const markdown = await readFile((await download.path())!, 'utf8');
  expect(markdown).toContain('## 共享清单');
  expect(markdown).toContain('晕车药');
  expect(markdown).not.toContain('PRIVATE_UI_CHECK_CANARY');
  expect(markdown).not.toContain('PRIVATE_UI_NOTE_CANARY');

  // 6. Send an online planning message and verify wire payload strips all private records.
  await page.getByRole('button', { name: '打开对话', exact: true }).click();
  await page.getByLabel('描述你想怎么安排').fill('把第 1 天安排轻松一点');
  await page.getByRole('button', { name: '生成调整建议' }).click();
  await expect.poll(() => capturedPlanBodies.length).toBe(1);
  for (const raw of capturedPlanBodies) {
    expect(raw).not.toContain('PRIVATE_UI_NOTE_CANARY');
    expect(raw).not.toContain('PRIVATE_UI_CHECK_CANARY');
    const parsed = JSON.parse(raw) as { document: Record<string, any> };
    expect(parsed.document.core.privateNotes).toEqual([]);
    expect(parsed.document.core.privateChecklistItems).toEqual([]);
    expect(parsed.document.core.actorPreferences).toEqual([]);
    for (const details of Object.values(parsed.document.visitDetails) as Array<Record<string, any>>) {
      expect(details.booking).toBeUndefined();
    }
    // Shared checklist and pool-related shared fields ARE available to Agent via shared projection.
    expect(parsed.document.core.sharedChecklistItems.some((i: { label: string }) => i.label === '晕车药')).toBe(true);
  }

  // 7. Mobile layout stays clean and free of horizontal overflow with collections expanded.
  await page.getByRole('button', { name: '关闭错误提示' }).count().then(async count => { if (count) await page.getByRole('button', { name: '关闭错误提示' }).click(); });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('navigation', { name: '手机视图' }).getByRole('button')).toHaveText(['行程', '路线', '对话', '随行']);
  await page.getByRole('navigation', { name: '手机视图' }).getByRole('button', { name: '行程', exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
