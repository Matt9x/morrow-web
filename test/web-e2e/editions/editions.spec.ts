import { expect, test, type Page } from '@playwright/test';

const editions = ['rail', 'film', 'island'] as const;
const sizes = [
  { name: 'desktop', width: 1360, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

async function trip(page: Page) {
  return page.evaluate(() => new Promise<any>((resolve, reject) => {
    const open = indexedDB.open('morrow-web-v1');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const get = db.transaction('trips').objectStore('trips').getAll();
      get.onsuccess = () => { db.close(); resolve(get.result[0]); };
      get.onerror = () => reject(get.error);
    };
  }));
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const selectedDay = (page: Page) => page.locator('.day-tab[aria-pressed="true"]');
const expectNoHorizontalScroll = (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

async function guardRuntime(page: Page, baseURL: string | undefined) {
  const failures: string[] = [];
  page.on('pageerror', error => failures.push(error.message));
  expect(baseURL).toBeTruthy();
  const outsideBase: string[] = [];
  page.on('request', request => {
    if (!request.url().startsWith(baseURL!)) outsideBase.push(request.url());
  });
  await page.route('**/*', route => route.request().url().startsWith(baseURL!) ? route.continue() : route.abort());
  return { failures, outsideBase };
}

async function openExample(page: Page, edition: string) {
  await page.goto(`./?view=${edition}`);
  await expect(page.locator(`.app-shell[data-edition="${edition}"]`)).toBeVisible();
  await button(page, '查看合成示例').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('杭州行程');
  await expect(page.locator('.day-tab')).toHaveCount(3);
  await expectNoHorizontalScroll(page);
}

async function chooseSecondDayAndProtectFirst(page: Page) {
  const day = page.locator('.day-tab').nth(1);
  await day.click();
  await expect(day).toHaveAttribute('aria-pressed', 'true');
  const firstVisit = page.locator('.visit-list .visit-item').first();
  await firstVisit.locator('.lock-toggle').click();
  await expect(firstVisit.locator('.lock-toggle')).toHaveAttribute('aria-pressed', 'true');
  return { day, firstVisit };
}

async function openConversation(page: Page, mobile: boolean) {
  if (mobile) await button(page, '对话').click();
  else await page.locator('.desktop-ai-toggle').click();
  await button(page, '下午下雨换室内').click();
  await expect(page.locator('.proposal-review')).toBeVisible();
}

for (const edition of editions) {
  for (const size of sizes) {
    test(`${edition} edition completes the shared workbench flow on ${size.name}`, async ({ page, baseURL }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      const runtime = await guardRuntime(page, baseURL);
      await openExample(page, edition);
      const { firstVisit } = await chooseSecondDayAndProtectFirst(page);
      const mobile = size.width < 760;
      if (mobile) {
        await expect(page.getByRole('navigation', { name: '手机视图' }).getByRole('button')).toHaveText(['行程', '路线', '对话', '随行']);
      }
      await openConversation(page, mobile);
      const card = page.locator('.proposal-review');
      await expectNoHorizontalScroll(page);
      const beforeApply = await trip(page);
      await button(page, '预览').click();
      await expect(page.locator('.visit-list [data-diff="change"]')).toBeVisible();
      expect((await trip(page)).revision).toBe(beforeApply.revision);
      if (mobile) await button(page, '对话').click();
      await button(page, '确认应用').click();
      await expect(card).toBeHidden();
      const applied = await trip(page);
      expect(applied.revision).toBe(beforeApply.revision + 1);
      expect(applied.visitDetails[beforeApply.core.days[1].visitIds[0]].protection.locked).toBe(true);
      expect(applied.core.visits.map((visit: { title: string }) => visit.title)).not.toEqual(beforeApply.core.visits.map((visit: { title: string }) => visit.title));
      await expect(firstVisit.locator('.lock-toggle')).toHaveAttribute('aria-pressed', 'true');
      if (mobile) await button(page, '行程').click();
      await button(page, '撤销上一项修改').click();
      await expect(page.getByText('已撤销', { exact: true })).toBeVisible();
      const undone = await trip(page);
      expect(undone.core.visits.map((visit: { title: string }) => visit.title)).toEqual(beforeApply.core.visits.map((visit: { title: string }) => visit.title));
      expect(undone.visitDetails[beforeApply.core.days[1].visitIds[0]].protection.locked).toBe(true);
      await page.reload();
      await expect(page.locator(`.app-shell[data-edition="${edition}"]`)).toBeVisible();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('杭州行程');
      expect((await trip(page)).core.visits.map((visit: { title: string }) => visit.title)).toEqual(undone.core.visits.map((visit: { title: string }) => visit.title));
      await expectNoHorizontalScroll(page);
      expect(runtime.failures).toEqual([]);
      expect(runtime.outsideBase).toEqual([]);
    });
  }
}

test('switching editions in place preserves selected day, lock, and pending proposal', async ({ page, baseURL }) => {
  const runtime = await guardRuntime(page, baseURL);
  await openExample(page, 'rail');
  const { firstVisit } = await chooseSecondDayAndProtectFirst(page);
  await openConversation(page, false);
  const proposal = page.locator('.proposal-review');
  const summary = await proposal.locator('h3').textContent();
  const date = await selectedDay(page).locator('time').getAttribute('datetime');

  for (const edition of ['film', 'island', 'rail']) {
    await page.locator(`.edition-picker button[data-choice="${edition}"]`).click();
    await expect(page.locator(`.app-shell[data-edition="${edition}"]`)).toBeVisible();
    await expect(selectedDay(page).locator('time')).toHaveAttribute('datetime', date!);
    await expect(firstVisit.locator('.lock-toggle')).toHaveAttribute('aria-pressed', 'true');
    await expect(proposal.locator('h3')).toHaveText(summary!);
    await expectNoHorizontalScroll(page);
  }

  expect(await trip(page)).toBeTruthy();
  await expectNoHorizontalScroll(page);
  expect(runtime.failures).toEqual([]);
  expect(runtime.outsideBase).toEqual([]);
});

test('rail date punch, film lock and island tools address the same persistent visit', async ({page, baseURL}) => {
  const runtime = await guardRuntime(page, baseURL);
  await openExample(page, 'rail');
  await page.locator('.rail-print').click();
  await expect(selectedDay(page).locator('time')).toHaveAttribute('datetime', (await trip(page)).core.days[1].date);
  await page.locator('[data-choice=film]').click();
  await page.locator('.scene-arrows button').last().click();
  await expect(page.locator('.film-caption')).toContainText('浙江省博物馆');
  await page.locator('.focus-trigger').click();
  await expect(page.locator('.focus-trigger')).toHaveClass(/fixed/);
  const locked = await trip(page);
  const current = locked.core.days[1].visitIds[1];
  expect(locked.visitDetails[current].protection.locked).toBe(true);
  await page.locator('[data-choice=island]').click();
  await expect(page.locator('.island-marker').nth(1)).toHaveAttribute('aria-pressed','true');
  await page.locator('.island-marker').first().click();
  await expect(page.locator('.island-caption')).toContainText('钱江新城');
  await page.locator('.tool-hub').click();
  await page.locator('.orbit-items').getByRole('button',{name:'加入一站'}).click();
  await expect(page.locator('#manual-place')).toBeFocused();
  await page.locator('#manual-place').fill('小河直街');
  await button(page, '加入').click();
  await expect(page.locator('.island-marker')).toHaveCount(3);
  await page.locator('.island-marker').last().click();
  await page.locator('.island-caption').click();
  await page.getByRole('dialog').getByLabel('行程中显示的名称').fill('运河散步');
  await button(page, '保存').click();
  await expect(page.locator('.island-caption')).toContainText('运河散步');
  await page.locator('[data-choice=classic]').click();
  await expect(page.locator('.visit-list')).toContainText('运河散步');
  expect((await trip(page)).visitDetails[current].protection.locked).toBe(true);
  expect(runtime.failures).toEqual([]);
  expect(runtime.outsideBase).toEqual([]);
});

test('keyboard, reduced motion and mute survive changing editions', async ({ page, baseURL }) => {
  const runtime = await guardRuntime(page, baseURL);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openExample(page, 'film');
  await button(page, '关闭声效').click();
  await page.locator('.focus-trigger').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.focus-trigger')).toHaveClass(/fixed/);
  for (const theme of ['island', 'rail', 'film']) {
    const choice = page.locator('[data-choice=' + theme + ']');
    await choice.focus();
    await page.keyboard.press('Enter');
    await expect(choice).toHaveAttribute('aria-pressed','true');
    await expect(button(page, '开启声效')).toBeVisible();
    expect(await page.evaluate(() => document.getAnimations().filter(a => a.playState === 'running').length)).toBe(0);
  }
  await page.reload();
  await expect(button(page, '开启声效')).toBeVisible();
  await expect(page.locator('.cursor-follower')).toHaveCount(0);
  expect(runtime.failures).toEqual([]);
});

test('empty days focus the real place input from the viewfinder and the model', async ({ page, baseURL }) => {
  const runtime = await guardRuntime(page, baseURL);
  await page.goto('./?view=film');
  await button(page, '新建行程').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('城市', { exact: true }).fill('嘉兴');
  await dialog.getByLabel('出发日期').fill('2027-05-01');
  await dialog.locator('.setup-core select').selectOption('2');
  await dialog.getByLabel('同行人数').fill('2');
  await button(page, '创建行程').click();
  for (const selector of ['.focus-trigger', '.film-caption button', '.focus-down']) {
    await page.locator(selector).click();
    await expect(page.locator('#manual-place')).toBeFocused();
  }
  await page.locator('[data-choice=island]').click();
  await page.locator('.island-marker.empty').click();
  await expect(page.locator('#manual-place')).toBeFocused();
  expect(runtime.failures).toEqual([]);
});
