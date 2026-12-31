import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { expect, test, type Page } from '@playwright/test';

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

test.beforeEach(async ({ page, baseURL }) => {
  await page.route('**/*', route => route.request().url().startsWith(baseURL!) ? route.continue() : route.abort());
  await page.goto('./');
  await button(page, '查看合成示例').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('杭州行程');
});

test('a foreign-currency backup keeps local visit hours and integer booking prices after reload', async ({ page }) => {
  const downloading = page.waitForEvent('download');
  await button(page, '备份 JSON').click();
  const backup = JSON.parse(await readFile(await (await downloading).path(), 'utf8'));
  Object.assign(backup.document.core.trip, { currency: 'JPY', timeZone: 'Asia/Tokyo' });
  await page.locator('input[type=file]').setInputFiles({
    name: 'sample.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)),
  });
  await expect(page.locator('.visit-time').first()).toContainText('11:00');
  await button(page, '已订？填回信息').first().click();
  const cost = page.getByLabel('费用（JPY）', { exact: true });
  await expect(cost).toHaveValue('12000');
  await cost.fill('980');
  await button(page, '保存并保护安排').click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.reload();
  await expect(page.locator('.visit-list')).toContainText('JPY 980');
  await expect(page.locator('.visit-time').first()).toContainText('11:00');
});

test('static booking, linked preview, atomic apply and undo without network', async ({ page }, info) => {
  const requests: string[] = [];
  page.on('request', request => requests.push(new URL(request.url()).pathname));
  const original = await trip(page);
  await button(page, '已订？填回信息').first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('link', { name: '高德搜索' })).toHaveAttribute('target', '_blank');
  const firstDate = original.core.days[0].date;
  await expect(dialog.getByRole('link', { name: '携程酒店' })).toHaveAttribute('href', new RegExp('checkin=' + firstDate + '&'));
  await expect(dialog.getByRole('link', { name: '高德地点' })).toHaveAttribute('href', /^https:\/\/uri\.amap\.com\/marker\?position=120\./);
  await expect(dialog.getByRole('link', { name: '高德导航' })).toHaveAttribute('href', /&mode=bus&coordinate=gaode/);
  await dialog.getByLabel('费用（元）').fill('98.50');
  await dialog.getByLabel('确认时间').fill(firstDate + 'T10:00');
  await dialog.getByLabel('私人备注').fill('回填本地验证');
  await button(page, '保存并保护安排').click();
  await expect(dialog).toBeHidden();
  const booked = await trip(page);
  expect(booked.revision).toBe(original.revision + 1);
  const first = booked.core.days[0].visitIds[0];
  expect(booked.visitDetails[first]).toMatchObject({ costMinor: 9850, protection: { locked: true }, booking: { remark: '回填本地验证' } });
  await button(page, '对话').click();
  await button(page, '下午下雨换室内').click();
  await expect(page.locator('.stream-caret')).toBeVisible();
  const card = page.locator('.proposal-review');
  await expect(card).toContainText('杭州博物馆');
  await expect(page.locator('.execution')).toContainText('0 硬冲突');
  await card.hover();
  await expect(page.locator('[data-diff="change"]')).toContainText('杭州博物馆');
  await expect(page.locator('[data-diff="protected"]')).toContainText('已保护未动');
  await button(page, '预览').click();
  await page.mouse.move(8, 8);
  await expect(page.locator('[data-diff="change"]')).toBeVisible();
  expect(await trip(page)).toEqual(booked);
  await page.evaluate(() => { window.scrollTo(0, 0); return document.fonts.ready; });
  await page.screenshot({ path: info.outputPath('diff.png'), animations: 'disabled' });
  await button(page, '连接设置').click();
  await expect(dialog.getByText('默认保存到当前浏览器的 localStorage。')).toBeVisible();
  await page.mouse.move(8, 8);
  await page.screenshot({ path: info.outputPath('connections.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await button(page, '路线').click();
  await expect(page.locator('.proposal-review')).toBeHidden();
  await button(page, '打开对话').click();
  await button(page, '确认应用').click();
  await expect(card).toBeHidden();
  const after = await trip(page);
  expect(after.revision).toBe(booked.revision + 1);
  expect(after.visitDetails[first]).toEqual(booked.visitDetails[first]);
  expect(after.core.visits[1].title).toBe('杭州博物馆');
  await button(page, '撤销上一项修改').click();
  await expect(page.locator('.visit-list')).toContainText('西湖文化广场');
  await page.reload();
  await button(page, '查看预订').click();
  await expect(dialog.getByLabel('私人备注')).toHaveValue('回填本地验证');
  expect(requests.filter(path => !path.startsWith('/morrow-web/') || path.includes('/api/'))).toEqual([]);
});

test('mobile navigation stays fixed, cancel is inert, added stop previews before apply', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const mobile = page.getByRole('navigation', { name: '手机视图' });
  await expect(mobile.getByRole('button')).toHaveText(['行程', '路线', '对话', '随行']);
  const original = await trip(page);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  expect((await mobile.boundingBox())!.y).toBeGreaterThan(760);
  await button(page, '对话').click();
  await button(page, '下午下雨换室内').click();
  await button(page, '停止').click();
  await expect(page.locator('.proposal-review')).toHaveCount(0);
  await button(page, '查顺路晚饭').click();
  await button(page, '预览').click();
  await expect(page.locator('[data-diff="new"]')).toContainText('晚餐');
  expect(await trip(page)).toEqual(original);
  await button(page, '对话').click();
  await expect(page.locator('.proposal-review')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('mobile.png'), animations: 'disabled' });
  await button(page, '确认应用').click();
  await button(page, '行程').click();
  await expect(page.locator('.visit-list')).toContainText('晚餐');
});

test('session-only connections survive reload, stay in this tab and clear without touching trips', async ({page, context}, info) => {
  const before = await trip(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const saved = () => page.evaluate(() => {
    const key = 'morrow.connections.v1';
    return {session: !!sessionStorage.getItem(key), local: !!localStorage.getItem(key)};
  });
  const outside: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).origin !== new URL(page.url()).origin) outside.push(request.method());
  });
  const dialog = page.getByRole('dialog');
  await button(page,'连接设置').click();
  const session = dialog.getByRole('checkbox', {name:/仅本次会话保存/});
  await expect(session).not.toBeChecked();
  await dialog.getByLabel('高德 Web 服务 Key').fill('local-placeholder');
  await button(page,'保存配置').click();
  expect(await saved()).toEqual({session:false,local:true});
  await session.check();
  expect(await saved()).toEqual({session:false,local:true});
  await button(page,'保存配置').click();
  expect(await saved()).toEqual({session:true,local:false});
  await page.reload();
  await button(page,'连接设置').click();
  await expect(session).toBeChecked();
  await expect(dialog.getByLabel('高德 Web 服务 Key')).not.toHaveValue('');
  await expect(button(page,'清空本地密钥')).toBeInViewport();
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.screenshot({path:info.outputPath('session.png')});
  const other = await context.newPage();
  try {
    await other.goto('./');
    expect(await other.evaluate(() => !sessionStorage.getItem('morrow.connections.v1'))).toBe(true);
  } finally { await other.close(); }
  await button(page,'清空本地密钥').click();
  expect(await saved()).toEqual({session:false,local:false});
  await expect(dialog.getByLabel('高德 Web 服务 Key')).toHaveValue('');
  expect(await trip(page)).toEqual(before);
  expect(outside).toEqual([]);
});

test('Chrome distinguishes CORS, HTTP 401 and a closed loopback endpoint', async ({context,baseURL}, info) => {
  // Use a separate page without Playwright routing. Routing can answer the
  // browser's preflight itself, which would invalidate this real CORS check.
  const page = await context.newPage();
  const outside: string[] = [];
  const methods: string[] = [];
  let sentCredentials = false;
  let allowOrigin = false;
  const server = createServer((request, response) => {
    methods.push(request.method!);
    if (allowOrigin) {
      response.writeHead(request.method === 'OPTIONS' ? 204 : 401, {
        'Access-Control-Allow-Origin': new URL(baseURL!).origin,
        'Access-Control-Allow-Methods': 'POST',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      }).end();
      return;
    }
    sentCredentials ||= Boolean(request.headers.authorization || request.headers.cookie || request.url?.includes('?'));
    // Deliberately omit access-control headers. Chrome must refuse the credentialed POST.
    response.writeHead(204).end();
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No loopback port');
  const origin = 'http://127.0.0.1:' + address.port;
  const dialog = page.getByRole('dialog');
  const alert = dialog.getByRole('alert');
  try {
    page.on('request', request => {
      if (![origin, new URL(baseURL!).origin].includes(new URL(request.url()).origin)) outside.push(request.method());
    });
    await page.goto('./');
    await button(page,'连接设置').click();
    await dialog.getByLabel('OpenAI 兼容 Base URL').fill(origin + '/v1');
    await dialog.getByLabel('OpenAI 兼容 Model').fill('loopback');
    await dialog.getByLabel('OpenAI 兼容 API Key').fill('diagnostic-placeholder');
    await button(page,'手动测试连接').click();
    await expect(alert).toContainText('CORS');
    await expect(alert).toContainText('pnpm web:start');
    await expect(alert.locator('span')).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(alert.locator('span')).toBeInViewport({ ratio: 1 });
    await dialog.screenshot({path:info.outputPath('cors-mobile.png')});
    await page.setViewportSize({ width: 1360, height: 900 });
    expect(methods).toContain('OPTIONS');
    expect(methods).toContain('HEAD');
    expect(methods).not.toContain('POST');
    expect(sentCredentials).toBe(false);
    await dialog.screenshot({path:info.outputPath('cors.png')});
    allowOrigin = true;
    await button(page,'手动测试连接').click();
    await expect(alert).toContainText('密钥无效');
    expect(methods.filter(method => method === 'POST')).toHaveLength(1);
    expect(methods.filter(method => method === 'HEAD')).toHaveLength(1);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  await button(page,'手动测试连接').click();
  await expect(alert).toContainText('模型端点不可达');
  await expect(alert).not.toContainText('CORS');
  expect(outside).toEqual([]);
  expect(await page.evaluate(() => !sessionStorage.getItem('morrow.connections.v1') && !localStorage.getItem('morrow.connections.v1'))).toBe(true);
});

test('BYOK model uses actual browser SDK against a streamed fixture, handles errors and clears locally', async ({ page }) => {
  const original = await trip(page);
  const dialog = page.getByRole('dialog');
  await button(page, '连接设置').click();
  await dialog.getByLabel('OpenAI 兼容 Base URL').fill('https://model.example.test/v1');
  await dialog.getByLabel('OpenAI 兼容 Model').fill('test-model');
  await dialog.getByLabel('OpenAI 兼容 API Key').fill('model-fixture');
  let calls = 0;
  await page.route('https://model.example.test/v1/chat/completions', async route => {
    calls++;
    const request = route.request().postDataJSON();
    expect(request.model).toBe('test-model');
    if (!request.stream) return route.fulfill({ status: 401, json: { error: 'hidden-provider-detail' } });
    const args = { summary: '改一个显示名称', changes: [{ kind: 'updateVisit', visitId: original.core.visits[0].id, title: '湖边散步' }] };
    const events = [
      { role: 'assistant', content: '仅修改第一站名称。' },
      { tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'submit_plan', arguments: JSON.stringify(args) } }] },
      {},
    ].map((delta, i) => 'data: ' + JSON.stringify({ id: 'fixture', created: 1, model: 'test-model', object: 'chat.completion.chunk',
      choices: [{ index: 0, delta, finish_reason: i === 2 ? 'tool_calls' : null }] }) + '\n\n');
    return route.fulfill({ contentType: 'text/event-stream', body: events.join('') + 'data: [DONE]\n\n' });
  });
  await button(page, '手动测试连接').click();
  await expect(dialog.getByRole('alert')).toContainText('鉴权失败');
  await expect(dialog).not.toContainText('hidden-provider-detail');
  await button(page, '保存配置').click();
  await page.keyboard.press('Escape');
  await page.reload();
  await button(page, '打开对话').click();
  await page.getByLabel('描述你想怎么安排').fill('改第一站名称');
  await button(page, '生成调整建议').click();
  await expect(page.locator('.proposal-review')).toContainText('湖边散步');
  await expect(page.locator('.answer')).toContainText('仅修改第一站名称');
  expect(calls).toBe(2);
  expect(await trip(page)).toEqual(original);
  await button(page, '连接设置').click();
  await button(page, '清空本地密钥').click();
  await page.keyboard.press('Escape');
  await expect(page.getByText('本地演示')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('morrow.connections.v1'))).toBeNull();
});

test('direct AMap fixture survives reload and returns time-bound legs without a gateway', async ({ page }) => {
  await page.locator('.trip-switch-button').click();
  await page.getByRole('menuitem', { name: '新建行程' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('城市', { exact: true }).fill('杭州');
  await dialog.getByLabel('出发日期').fill('2027-05-01');
  await dialog.locator('.setup-core select').selectOption('1');
  await dialog.getByLabel('同行人数').fill('1');
  await button(page, '创建行程').click();
  await expect(dialog).toBeHidden();
  await button(page, '连接设置').click();
  await dialog.getByLabel('高德 Web 服务 Key').fill('map-fixture');
  await button(page, '保存配置').click();
  await page.keyboard.press('Escape');
  let legs = 0;
  await page.route('https://restapi.amap.com/**', route => {
    const url = new URL(route.request().url());
    const name = url.searchParams.get('keywords');
    if (name) {
      const position = ['起点','公园','终点','博物院','茶社','古街','书屋'].indexOf(name);
      return route.fulfill({ json: { status: '1', pois: [{ id: 'poi' + position, name, citycode: '0571', location: '120.1' + position + ',30.26' }] } });
    }
    expect(url.pathname).toBe('/v5/direction/transit/integrated');
    expect(url.searchParams.get('city1')).toBe('0571');
    expect(url.searchParams.get('city2')).toBe('0571');
    legs++;
    return route.fulfill({ json: { status: '1', route: { transits: [{ distance: '2520', cost: { duration: '1080', transit_fee: '3.50' } }] } } });
  });
  for (const [name,action] of [['起点','设起点为出发地点'], ['终点','设终点为返回地点'], ['公园','添加公园到行程']]) {
    await page.getByPlaceholder('搜索真实地点').fill(name);
    await button(page, '搜索地点').click();
    await button(page, action).click();
    await expect(page.locator('.itinerary-pane')).toContainText(name);
  }
  await page.reload();
  await button(page, '路线').click();
  await button(page, '查询当日路线').click();
  await expect(page.locator('.route-leg')).toHaveCount(2);
  await expect(page.locator('.route-leg').first()).toContainText('18 分钟');
  expect(legs).toBe(2);
  await page.reload();
  await expect(page.locator('.route-leg')).toHaveCount(2);

  for (const name of ['博物院', '茶社', '古街', '书屋']) {
    await page.getByPlaceholder('搜索真实地点').fill(name);
    await button(page, '搜索地点').click();
    await button(page, '添加' + name + '到行程').click();
    await expect(page.locator('.visit-list')).toContainText(name);
  }
  await button(page, '查询当日路线').click();
  await expect(page.locator('.route-leg')).toHaveCount(6);
  const baseline = legs;
  await button(page, '编辑茶社').click();
  await dialog.getByLabel('到达时间').fill('13:00');
  await dialog.getByLabel('离开时间').fill('14:00');
  await button(page, '保存').click();
  await expect(page.locator('.route-leg')).toHaveCount(4);
  await expect(page.locator('.route-total')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.route-leg')).toHaveCount(4);
  await button(page, '查询当日路线').click();
  await expect(page.locator('.route-leg')).toHaveCount(6);
  expect(legs - baseline).toBe(2);
});

test('a stale conversation in a second tab cannot overwrite a booking', async ({ page, context }) => {
  test.setTimeout(60_000);
  const other = await context.newPage();
  // Use lightweight rail view in the second tab: avoids running two software-WebGL 3D loops on CI runners
  // while the local replay streams its reply (setProposal runs only after the typewriter loop completes).
  await other.goto('./?view=rail');
  await button(other, '打开对话').click();
  await button(other, '下午下雨换室内').click();
  await expect(other.locator('.proposal-review')).toBeVisible({ timeout: 20_000 });
  await button(page, '已订？填回信息').nth(1).click();
  await page.getByLabel('车次 / 交通编号').fill('G123');
  await button(page, '保存并保护安排').click();
  await expect(page.getByRole('dialog')).toBeHidden();
  const saved = await trip(page);
  await button(other, '确认应用').click();
  await expect(other.getByRole('alert')).toContainText(/STALE_REVISION|版本/);
  expect(await trip(other)).toEqual(saved);
  await other.close();
});

test('calendar .ics and 2x share long image export offline under the /morrow-web/ subpath', async ({ page }) => {
  const paths: string[] = [];
  page.on('request', request => paths.push(new URL(request.url()).pathname));

  const icsDownloadPromise = page.waitForEvent('download');
  await button(page, '导出日历（.ics）').click();
  const icsDownload = await icsDownloadPromise;
  const ics = await readFile((await icsDownload.path())!, 'utf8');
  expect(ics).toContain('BEGIN:VCALENDAR');
  expect(ics).toContain('END:VEVENT');

  await button(page, '分享长图').click();
  const dialog = page.getByRole('dialog');
  const canvas = dialog.getByRole('img', { name: '分享长图实时预览' });
  await expect(canvas).toHaveAttribute('data-ready', 'true');
  const singleHeight = await canvas.evaluate((el: HTMLCanvasElement) => el.height);

  await dialog.getByRole('group', { name: '分享风格' }).getByRole('button', { name: '票根', exact: true }).click();
  await dialog.getByRole('group', { name: '分享范围' }).getByRole('button', { name: '全程', exact: true }).click();
  await expect.poll(() => canvas.evaluate((el: HTMLCanvasElement) => el.height)).toBeGreaterThan(singleHeight);

  const pngDownloadPromise = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '下载 PNG', exact: true }).click();
  const pngDownload = await pngDownloadPromise;
  const buffer = await readFile((await pngDownload.path())!);
  expect(buffer.readUInt32BE(16)).toBe(2160);
  expect(paths.filter(path => !path.startsWith('/morrow-web/') || path.includes('/api/'))).toEqual([]);
});

test('PWA manifest and Service Worker scope under /morrow-web/ support offline reload of local itinerary', async ({ page, context }) => {
  const paths: string[] = [];
  page.on('request', request => paths.push(new URL(request.url()).pathname));

  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/morrow-web/manifest.webmanifest');
  const manifestResult = await page.evaluate(async () => {
    const response = await fetch('./manifest.webmanifest');
    return { status: response.status, contentType: response.headers.get('content-type') ?? '', manifest: await response.json() };
  });
  expect(manifestResult.status).toBe(200);
  expect(manifestResult.contentType).toContain('application/manifest+json');
  expect(manifestResult.manifest.start_url).toBe('./');
  expect(manifestResult.manifest.scope).toBe('./');
  expect(manifestResult.manifest.display).toBe('standalone');

  const swInfo = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    return { scope: reg.scope, script: reg.active?.scriptURL ?? '' };
  });
  expect(swInfo.scope).toBe('http://127.0.0.1:4189/morrow-web/');
  expect(swInfo.script).toBe('http://127.0.0.1:4189/morrow-web/sw.js');
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));

  await context.setOffline(true);
  try {
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('杭州行程');
    await expect(page.getByText('离线模式 · 修改已保存在本机', { exact: true })).toBeVisible();
    // Subpath-precached TodayView also opens directly offline without prior online warm-up.
    await page.getByRole('button', { name: '进入随行视图' }).click();
    await expect(page.locator('#today-view-title')).toContainText('随行视图');
  } finally {
    await context.setOffline(false);
  }
  expect(paths.filter(path => !path.startsWith('/morrow-web/') || path.includes('/api/'))).toEqual([]);
});
