import { mockPlannerSync } from './planner-fixture';
import { test, expect } from '@playwright/test';
import { validatePlan } from '../../packages/web-core/src/index.ts';

test.beforeEach(async ({ page }) => {
  await page.route('**/*', (route) => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
});

const cards = (page: import('@playwright/test').Page) => page.getByRole('list', { name: '行程地点' }).locator('li.visit-item');
const showItinerary = async (page: import('@playwright/test').Page, info: import('@playwright/test').TestInfo) => {
  if (info.project.name.startsWith('Mobile')) await page.getByRole('navigation', { name: '手机视图' }).getByRole('button', { name: '行程', exact: true }).click();
};
const storedProtection = (page: import('@playwright/test').Page, index: number) => page.evaluate((position) => new Promise<unknown>((resolve, reject) => {
  const request = indexedDB.open('morrow-web-v1');
  request.onerror = () => reject(request.error);
  request.onsuccess = () => {
    const database = request.result;
    const read = database.transaction('trips').objectStore('trips').getAll();
    read.onsuccess = () => {
      const document = read.result[0];
      const visitId = document.core.days[0].visitIds[position];
      resolve(document.visitDetails[visitId]?.protection ?? null);
      database.close();
    };
  };
}), index);

test('locking a card disables move and delete, and the lock survives a reload', async ({ page }, info) => {
  await page.goto('/');
  await page.getByRole('button', { name: /查看合成示例/ }).click();
  const second = cards(page).nth(1);
  const title = (await second.locator('h3').innerText()).trim();
  await expect(second.getByRole('button', { name: /^保护/ })).toHaveAttribute('aria-pressed', 'false');
  await second.getByRole('button', { name: /^保护/ }).click();
  await expect(second.getByRole('button', { name: /^解除/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(second.locator('.visit-card')).toHaveClass(/is-protected/);
  await expect(second.locator('.protection-tag')).toContainText('已锁');
  await expect(second.locator('.visit-stub')).toBeVisible();
  await expect(second.locator('.protection-hint')).toHaveCount(0);
  await expect(second.getByRole('button', { name: /上移/ })).toBeDisabled();
  await expect(second.getByRole('button', { name: /下移/ })).toBeDisabled();
  await expect(second.getByRole('button', { name: /^删除/ })).toBeDisabled();
  await expect(second.locator('.state-chip')).toHaveText(/已核|待核|冲突/);

  await second.getByLabel(`${title}的保护原因`).selectOption('booking');
  await expect(second.getByLabel(`${title}的保护原因`)).toHaveValue('booking');
  expect(await storedProtection(page, 1)).toEqual({ locked: true, reason: 'booking' });

  await page.reload();
  const reloaded = cards(page).nth(1);
  await expect(reloaded.getByRole('button', { name: /^解除/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(reloaded.getByRole('button', { name: /上移/ })).toBeDisabled();
  await expect(reloaded.getByRole('button', { name: /^删除/ })).toBeDisabled();
  await expect(reloaded.getByLabel(`${title}的保护原因`)).toHaveValue('booking');
  expect(await storedProtection(page, 1)).toEqual({ locked: true, reason: 'booking' });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow, `${info.project.name} must not overflow horizontally`).toBe(false);
});

test('the pending capsule sorts hard conflicts first and scrolls to the card it names', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /查看合成示例/ }).click();
  const first = cards(page).first();
  const title = (await first.locator('h3').innerText()).trim();
  await first.getByRole('button', { name: /编辑/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('到达时间').fill('21:00');
  await dialog.getByLabel('离开时间').fill('22:00');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(first.locator('.state-chip.state-conflict')).toHaveText('冲突');

  await page.getByRole('button', { name: /项待处理/ }).click();
  const locator = page.getByRole('group', { name: '待处理事项定位' });
  await expect(locator).toBeVisible();
  const severities = await locator.locator('.issue-severity').allTextContents();
  expect(severities.length).toBeGreaterThan(1);
  expect(severities).toContain('硬冲突');
  expect(severities).toContain('待核实');
  const firstUnverified = severities.indexOf('待核实');
  expect(severities.slice(0, firstUnverified).every((entry) => entry === '硬冲突')).toBe(true);

  await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight }));
  await locator.locator('li', { has: page.locator('.issue-target', { hasText: title }) }).first().getByRole('button').click();
  await expect(locator).toBeHidden();
  const highlighted = page.locator('li.visit-item.is-highlighted');
  await expect(highlighted).toHaveCount(1);
  await expect(highlighted.locator('h3')).toHaveText(title);
  await expect.poll(async () => page.evaluate(() => {
    const element = document.querySelector('li.visit-item.is-highlighted');
    if (!element) return false;
    const box = element.getBoundingClientRect();
    return box.top >= 0 && box.bottom <= window.innerHeight;
  })).toBe(true);
  await expect(page.locator('li.visit-item.is-highlighted')).toHaveCount(0, { timeout: 5000 });
});

for (const decision of ['discard', 'unlock-once'] as const) {
  test(`a proposal that touches a locked activity requires an explicit decision: ${decision}`, async ({ page }, info) => {
    // This is a UI protocol fixture, not evidence of a live model call.
    await page.route('**/api/health', (route) => route.fulfill({ json: { ready: true, modelConfigured: true, mapConfigured: true, liveEnabled: true, quotaConfirmed: true, model: 'fixture', reasons: [] } }));
    await page.route('**/api/client-config', (route) => route.fulfill({ json: { amapJsKey: null, amapServiceHost: '/_AMapService' } }));
    await mockPlannerSync(page);
    await page.route('**/api/session', (route) => route.fulfill({ json: { csrfToken: 'fixture-csrf' } }));
    await page.route('**/api/plan-runs', async (route) => {
      const document = route.request().postDataJSON().document;
      const proposal = { id: 'fixture-protected', baseRevision: document.revision, createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 600000).toISOString(), summary: '合成回放：改动已保护的活动',
        changes: [{ kind: 'updateVisit', visitId: document.core.visits[0].id, title: '被改写的第一站' }], sources: [], validation: validatePlan(document) };
      const events = [
        { type: 'stage', stage: 'understanding', at: proposal.createdAt, runId: 'fixture' },
        { type: 'card', index: 0, card: { kind: 'plan', proposalId: proposal.id, days: [] }, payload: { proposal, role: 'primary' }, runId: 'fixture' },
        { type: 'done', runId: 'fixture', reason: 'completed', outcome: 'proposal_ready' },
      ];
      await route.fulfill({ contentType: 'text/event-stream', body: events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') });
    });
    await page.goto('/');
    await page.getByRole('button', { name: /查看合成示例/ }).click();
    const first = cards(page).first();
    const title = (await first.locator('h3').innerText()).trim();
    await first.getByRole('button', { name: /^保护/ }).click();
    await expect(first.getByRole('button', { name: /^解除/ })).toHaveAttribute('aria-pressed', 'true');

    if (info.project.name.startsWith('Mobile')) await page.getByRole('navigation', { name: '手机视图' }).getByRole('button', { name: '对话' }).click();
    else await page.getByRole('button', { name: '打开对话', exact: true }).click();
    await page.getByLabel('描述你想怎么安排').fill('把第一站改一下');
    await page.getByRole('button', { name: '生成调整建议', exact: true }).click();
    await expect(page.getByRole('heading', { name: '合成回放：改动已保护的活动' })).toBeVisible();
    const summary = page.locator('.protection-summary');
    await expect(summary).toContainText(`已保护 1 项（${title}）`);
    await expect(summary).toContainText('本次改动 1 项');
    await expect(page.getByRole('alert').filter({ hasText: '触碰保护项的硬冲突' })).toBeVisible();
    await expect(page.getByRole('button', { name: '确认应用', exact: true })).toBeDisabled();
    expect(await storedProtection(page, 0)).toEqual({ locked: true, reason: 'manual' });

    if (decision === 'discard') {
      await page.getByRole('button', { name: '保留原保护项，放弃修改' }).click();
      await expect(page.getByRole('heading', { name: '合成回放：改动已保护的活动' })).toBeHidden();
      await showItinerary(page, info);
      await expect(first.locator('h3')).toHaveText(title);
      expect(await storedProtection(page, 0)).toEqual({ locked: true, reason: 'manual' });
      return;
    }

    await page.getByRole('button', { name: '仅本次解锁该项并重算' }).click();
    await expect(summary).toContainText('本次未改动');
    await expect(page.getByRole('button', { name: '确认应用', exact: true })).toBeEnabled();
    // Recalculation must leave the persisted lock intact even if the page closes now.
    expect(await storedProtection(page, 0)).toEqual({ locked: true, reason: 'manual' });
    await page.getByRole('button', { name: '确认应用', exact: true }).click();
    await showItinerary(page, info);
    await expect(first.locator('h3')).toHaveText('被改写的第一站');
    await expect.poll(async () => storedProtection(page, 0)).toEqual({ locked: true, reason: 'manual' });
    await expect(first.getByRole('button', { name: /^解除/ })).toHaveAttribute('aria-pressed', 'true');
  });
}
