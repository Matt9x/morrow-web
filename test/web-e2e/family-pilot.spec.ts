import { test, expect } from '@playwright/test';

test.beforeEach(async ({ context }) => {
  await context.route('**/*', route => {
    const host = new URL(route.request().url()).hostname;
    return host === 'localhost' || host === '127.0.0.1' ? route.continue() : route.abort();
  });
});

test('自录候选由发现草案进入正式行程，并在刷新后保留首日活动', async ({ page }) => {
  await page.goto('/');
  const start = page.getByRole('button', { name: /还没想好去哪/ });
  await start.click();
  const editor = page.getByRole('dialog');
  await editor.getByLabel('出发城市', {exact:true}).fill('南京');
  await editor.getByLabel('比较范围').selectOption('own');
  await editor.getByText('补充或更新一座城市的资料', {exact:true}).click();
  await editor.getByLabel('候选城市', {exact:true}).fill('扬州');
  await editor.getByLabel('代表活动', {exact:true}).fill('运河边看展');
  await editor.getByLabel('单程门到门（分钟）', {exact:true}).fill('90');
  await editor.getByLabel('全团总费用（元）', {exact:true}).fill('2000');
  await editor.getByLabel('单日最多步行（米）', {exact:true}).fill('1700');
  await editor.getByLabel('资料来源及核对日期').fill('浏览器测试用虚构资料，2026-11-18');
  await editor.getByRole('button', {name:'保存候选资料'}).click();
  await expect(editor.getByText('已加入资料，可以重新比较。')).toBeVisible();
  await editor.getByRole('button', {name:'保存并关闭'}).click();
  await page.reload();
  await start.click();
  await expect(editor.getByLabel('出发城市', {exact:true})).toHaveValue('南京');
  await editor.getByRole('button', {name:'比较目的地'}).click();
  const card = editor.getByRole('article', {name:'扬州方案'});
  await expect(card).toContainText('运河边看展');
  await expect(card).toContainText('自行录入');
  await card.getByRole('button', {name:'选择扬州'}).click();
  await editor.getByRole('button', {name:'确认目的地并创建行程'}).click();
  await expect(editor).toBeHidden();
  await expect(page.getByRole('heading', {level:1})).toContainText('扬州');
  await page.reload();
  await expect(page.getByRole('list', {name:'行程地点'})).toContainText('运河边看展');
  await page.getByRole('button', {name:'临时变化，尽量少改'}).click();
  await expect(page.getByLabel('哪一项附近需要调整').locator('option:checked')).toContainText('运河边看展');
});

test('家庭示例拒绝误车方案，保存茶室后可跨页面读取并撤销', async ({ page, context }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '查看合成示例' }).click();
  await page.locator('.trip-switch-button').click();
  await page.getByRole('menuitem', { name: '试试雨天改程示例' }).click();
  const dialog = page.getByRole('dialog', {name:'临时变化，尽量少改'});
  await dialog.getByRole('button', {name:'比较改法'}).click();
  const far = dialog.getByRole('article').filter({has:page.getByRole('heading', {name:'远处特展',exact:true})});
  await expect(far).toContainText('16:40');
  await expect(far).toContainText('有冲突');
  await expect(far.getByRole('button', {name:/确认/})).toHaveCount(0);
  await dialog.getByLabel('发生了什么').selectOption('fatigue');
  await dialog.getByLabel('从这里到当日结束最多还能走（米）').fill('600');
  await dialog.getByRole('button', {name:'比较改法'}).click();
  const tea = dialog.getByRole('article').filter({has:page.getByRole('heading', {name:'室内茶室',exact:true})});
  await expect(tea).toContainText('350 米');
  await expect(tea).toContainText('15:10');
  await tea.getByRole('button', {name:'确认保存为草案'}).click();
  await expect(dialog).toBeHidden();
  const list = page.getByRole('list',{name:'行程地点'});
  await expect(list).toContainText('室内茶室');
  await expect(list).toContainText('返程车站');
  await expect(list).not.toContainText('户外公园');

  const reader = await context.newPage();
  await reader.goto(page.url());
  await reader.getByRole('navigation', {name:'选择出行日期'}).getByRole('button', {name:/第 2 天/}).click();
  const persisted = reader.getByRole('list',{name:'行程地点'});
  await expect(persisted).toContainText('室内茶室');
  await page.getByRole('button', {name:'撤销上一项修改'}).click();
  await expect(list).toContainText('户外公园');
  await reader.reload();
  await reader.getByRole('navigation', {name:'选择出行日期'}).getByRole('button', {name:/第 2 天/}).click();
  await expect(persisted).toContainText('户外公园');
  await expect(persisted).not.toContainText('室内茶室');
  await reader.close();
});

test('390像素宽视口区分三城全部超时和资料撤回待核', async ({ page }) => {
  await page.setViewportSize({width:390,height:844});
  await page.goto('/');
  await page.getByRole('button',{name:'还没想好去哪'}).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('比较范围').selectOption('three');
  await dialog.getByLabel('单程门到门上限（分钟）', {exact:true}).fill('80');
  await dialog.getByRole('button',{name:'比较目的地'}).click();
  for (const city of ['苏州','嘉兴','无锡']) {
    await expect(dialog.getByText(city + ' · 不符合底线',{exact:true})).toBeVisible();
  }
  await expect(dialog.getByRole('button',{name:'确认目的地并创建行程'})).toBeDisabled();
  await dialog.getByRole('button',{name:'修改条件'}).click();
  await dialog.getByLabel('模拟嘉兴门到门时间缺失').check();
  await dialog.getByRole('button',{name:'比较目的地'}).click();
  await expect(dialog.getByText('嘉兴 · 待核实',{exact:true})).toBeVisible();
  await expect(dialog.getByText('苏州 · 不符合底线',{exact:true})).toBeVisible();
  await expect(dialog.getByRole('button',{name:'确认目的地并创建行程'})).toBeDisabled();
  const fits = await dialog.evaluate(el => el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= window.innerWidth + 1);
  expect(fits).toBe(true);
});

