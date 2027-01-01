import { mockPlannerSync } from './planner-fixture';
import { applyChanges, createTripDocument, localInstant, type TripDocument } from '../../packages/web-core/src/index.ts';
import { expect, test, type Page } from '@playwright/test';

function buildCoordinateTrip(): TripDocument {
  const base = createTripDocument({
    city: '苏州', startDate: '2027-05-01', dayCount: 1, people: 2, hotel: '观前酒店', hotelCostMinor: 20000,
    totalBudgetMinor: null, dailyStart: '09:00', dailyEnd: '20:00', maxWalkMeters: 8000, maxTransfers: null,
    mustVisit: [], preferences: [], naturalLanguage: '',
  });
  const day = base.core.days[0]!;
  const at = (t: string) => localInstant(day.date, t, 'Asia/Shanghai')!;
  const poi = (id: string, name: string, lng: number, lat: number) => ({
    id, name, coordinate: { longitude: lng, latitude: lat, crs: 'GCJ-02' as const }, address: null, adcode: '320500', citycode: '0512',
    provenance: 'AMAP' as const, retrievedAt: '2026-12-01T00:00:00.000Z', expiresAt: '2027-05-03T00:00:00.000Z', applicableDate: null, estimated: false,
  });
  const hotel = poi('poi-hotel', '观前酒店', 120.62, 31.31);
  const prev = poi('poi-lunch', '平江路午餐', 120.63, 31.3);
  const park = poi('poi-park', '东园公园', 120.64, 31.3);
  const station = poi('poi-station', '苏州站', 120.61, 31.33);
  const made = applyChanges(base, [
    { kind: 'addVisit', dayId: day.id, place: prev, title: prev.name, timing: { arrival: at('12:00'), depart: at('13:00') }, minimumStayMinutes: 60, costMinor: 5000 },
    { kind: 'addVisit', dayId: day.id, place: park, title: park.name, timing: { arrival: at('13:30'), depart: at('15:00') }, minimumStayMinutes: 60, costMinor: null },
    { kind: 'addVisit', dayId: day.id, place: station, title: station.name, timing: { arrival: at('16:00'), depart: at('16:10') }, minimumStayMinutes: null, costMinor: null },
    { kind: 'setAnchor', dayId: day.id, anchor: hotel, endAnchor: station },
  ], '2026-12-01T00:00:00.000Z');
  if (!made.ok) throw new Error('fixture failed');
  return made.document;
}

async function seedTrip(page: Page, doc: TripDocument) {
  await page.goto('/');
  await page.evaluate(async (trip) => {
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('morrow-web-v1');
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('trips', 'readwrite');
        tx.objectStore('trips').put(trip);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
    localStorage.setItem('morrow.last-open-trip', trip.id);
  }, doc);
}

test('offline Discovery and Repair keep teaching snapshots, show config hint and make zero online map calls', async ({ page }) => {
  const mapCalls: string[] = [];
  await page.route('**/*', route => {
    const host = new URL(route.request().url()).hostname;
    if (host !== '127.0.0.1' && host !== 'localhost') { mapCalls.push(route.request().url()); return route.abort(); }
    return route.continue();
  });
  await page.goto('/');
  await page.getByRole('button', { name: '还没想好去哪' }).first().click();
  const discovery = page.locator('dialog.fd-dialog');
  await expect(discovery.getByText(/配置高德\/模型后可实测/).first()).toBeVisible();
  await expect(discovery.getByRole('button', { name: '用高德实测单程门到门' })).toHaveCount(0);
  await expect(discovery.getByRole('button', { name: '让向野 Agent 进一步对比并排行程' })).toHaveCount(0);
  await discovery.getByRole('button', { name: '比较目的地' }).click();
  await expect(discovery.getByRole('article', { name: '苏州方案' })).toContainText('95 分钟'); // built-in teaching snapshot value unchanged
  await page.keyboard.press('Escape');
  await expect(discovery).toBeHidden();

  await page.getByRole('button', { name: /查看合成示例/ }).click();
  await page.getByRole('button', { name: '临时变化，尽量少改' }).click();
  const repair = page.getByRole('dialog', { name: '临时变化，尽量少改' });
  await expect(repair.getByText(/配置高德\/模型后可实测周边与接驳/)).toBeVisible();
  await expect(repair.getByRole('button', { name: '搜附近室内/低步行备选' })).toHaveCount(0);
  await expect(repair.getByRole('button', { name: '交给在线 Agent 综合重排' })).toHaveCount(0);
  await repair.getByRole('button', { name: '关闭', exact: true }).click();

  // Frozen rain-repair sample presets remain untouched and offline.
  await page.locator('.trip-switch-button').click();
  await page.getByRole('menuitem', { name: '试试雨天改程示例' }).click();
  await expect(repair).toBeVisible();
  await repair.getByRole('button', { name: '比较改法' }).click();
  await expect(repair.getByText('远处特展').first()).toBeVisible();
  await expect(repair.getByText('室内茶室').first()).toBeVisible();
  await expect(repair.getByRole('button', { name: '搜附近室内/低步行备选' })).toHaveCount(0);
  await repair.getByRole('button', { name: '关闭', exact: true }).click();
  expect(mapCalls).toEqual([]);
});

test('BYOK AMap powers Discovery door-to-door and Repair nearby/legs without fabricating unknowns; online Agent handoff works', async ({ page }) => {
  const planBodies: string[] = [];
  await page.route('**/*', route => {
    const host = new URL(route.request().url()).hostname;
    return host === '127.0.0.1' || host === 'localhost' ? route.continue() : route.abort();
  });
  await page.route('https://restapi.amap.com/**', async route => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('key') !== 'e2e-amap-fixture-key') return route.fulfill({ status: 401, json: { status: '0', infocode: '10001', info: 'INVALID_USER_KEY' } });
    const path = url.pathname;
    if (path === '/v3/place/text') {
      const city = url.searchParams.get('city') ?? '苏州';
      const name = city === '上海' ? '上海站' : `${city}站`;
      return route.fulfill({ json: { status: '1', info: 'OK', infocode: '10000', pois: [
        { id: 'hub-' + city, name, location: city === '上海' ? '121.455,31.249' : '120.611,31.312', citycode: city === '上海' ? '021' : '0512', adcode: city === '上海' ? '310000' : '320500', type: '交通设施服务;火车站' },
      ] } });
    }
    if (path === '/v3/place/around') {
      return route.fulfill({ json: { status: '1', info: 'OK', infocode: '10000', pois: [
        { id: 'poi-near-museum', name: '附近真实博物馆', location: '120.631,31.301', citycode: '0512', adcode: '320500', type: '科教文化服务;博物馆', distance: '320' },
      ] } });
    }
    if (path === '/v5/direction/transit/integrated') {
      const isOutbound = (url.searchParams.get('origin') ?? '').startsWith('120.631,31.301');
      const duration = isOutbound ? '1200' : url.searchParams.get('city1') === '021' ? '5400' : '3600';
      return route.fulfill({ json: { status: '1', info: 'OK', infocode: '10000', route: {
        origin: url.searchParams.get('origin'), destination: url.searchParams.get('destination'),
        transits: [{ cost: { duration, transit_fee: '39' }, distance: '86000', walking_distance: '360',
          segments: [{ walking: { distance: '360', duration: '480' } }] }],
      } } });
    }
    return route.fulfill({ json: { status: '1', regeocode: { addressComponent: { citycode: '0512' } } } });
  });
  await page.route('**/api/health', route => route.fulfill({ json: {
    ready: true, serverAvailable: true, modelConfigured: true, mapConfigured: true, liveEnabled: true, quotaConfirmed: true, model: 'fixture-model', reasons: [],
  } }));
  await page.route('**/api/client-config', route => route.fulfill({ json: { amapJsKey: null, amapServiceHost: '/_AMapService' } }));
  await mockPlannerSync(page);
  await page.route('**/api/session', route => route.fulfill({ json: { csrfToken: 'fam-online-csrf', actorId: 'actor_fam' } }));
  await page.route('**/api/plan-runs', route => {
    planBodies.push(route.request().postData() ?? '');
    return route.fulfill({ contentType: 'text/event-stream', body: 'data: ' + JSON.stringify({ type: 'done', reason: 'completed', outcome: 'incomplete', message: '已收到全家重排请求，需要确认首选城市。' }) + '\n\n' });
  });

  // Configure browser-direct AMap key via ConnectionDrawer (zero secrets in repo; fixture key only in test route).
  await page.goto('/');
  await page.getByRole('button', { name: '连接设置' }).click();
  const settings = page.getByRole('dialog');
  await settings.getByLabel('高德 Web 服务 Key').fill('e2e-amap-fixture-key');
  await settings.getByRole('button', { name: '保存配置' }).click();
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();

  // --- Discovery live measure in CandidateForm ---
  await page.getByRole('button', { name: '还没想好去哪' }).first().click();
  const discovery = page.locator('dialog.fd-dialog');
  await discovery.getByText('补充或更新一座城市的资料', { exact: true }).click();
  await discovery.getByLabel('候选城市', { exact: true }).fill('苏州');
  await discovery.getByRole('button', { name: '用高德实测单程门到门', exact: true }).click();
  await expect(discovery.getByLabel('单程门到门（分钟）', { exact: true })).toHaveValue('90');
  await expect(discovery.getByLabel('资料来源及核对日期')).toHaveValue(/高德实测.*查询时间/);
  await expect(discovery.getByLabel('全团总费用（元）', { exact: true })).toHaveValue('');
  await expect(discovery.getByLabel('单日最多步行（米）', { exact: true })).toHaveValue('');
  await expect(discovery.getByLabel('最后一天到家时刻')).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(discovery).toBeHidden();

  // --- Repair nearby search + leg measurement + DRAFT honesty ---
  const trip = buildCoordinateTrip();
  await seedTrip(page, trip);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('苏州');
  await page.getByRole('button', { name: '临时变化，尽量少改' }).click();
  const repair = page.getByRole('dialog', { name: '临时变化，尽量少改' });
  const targetOptionValue = await repair.getByLabel('哪一项附近需要调整').locator('option').filter({ hasText: '东园公园' }).getAttribute('value');
  await repair.getByLabel('哪一项附近需要调整').selectOption(targetOptionValue!);
  await repair.getByRole('button', { name: '搜附近室内/低步行备选' }).click();
  await repair.getByRole('button', { name: '选为备选 附近真实博物馆' }).click();
  await expect(repair.getByLabel('备选地点名称')).toHaveValue('附近真实博物馆');
  await expect(repair.getByLabel('活动环境')).toHaveValue('true'); // indoor from AMap typecode/category
  await expect(repair.getByLabel('活动内步行（米）')).toHaveValue(''); // still unverified

  await repair.getByRole('button', { name: '用高德核算前后接驳' }).click();
  await expect(repair.getByLabel('前一站到此（分钟）')).not.toHaveValue('');
  await expect(repair.getByLabel('此处到下一站（分钟）')).not.toHaveValue('');
  await expect(repair.getByLabel('活动内步行（米）')).toHaveValue(''); // internalWalk never fabricated
  await repair.getByRole('button', { name: '比较改法' }).click();
  await expect(repair.getByLabel('改程方案')).toContainText('附近真实博物馆');
  await expect(repair.getByLabel('改程方案')).toContainText('待核实草案');
  await expect(repair.getByLabel('改程方案')).not.toContainText('时空约束已通过');

  // --- Repair online Agent handoff ---
  await repair.getByRole('button', { name: '交给在线 Agent 综合重排' }).click();
  await expect(repair).toBeHidden();
  await expect.poll(() => planBodies.length).toBe(1);
  expect(planBodies[0]).toContain('临时变化');
  expect(planBodies[0]).toContain('东园公园');
  await expect(page.getByRole('heading', { name: '向野助手' })).toBeAttached();
});

test('Discovery unknown city measure fills only door-to-door and mobile Agent handoff keeps assistant pane (Medium 5)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const planBodies: string[] = [];
  await page.route('**/*', route => {
    const host = new URL(route.request().url()).hostname;
    return host === '127.0.0.1' || host === 'localhost' ? route.continue() : route.abort();
  });
  await page.route('https://restapi.amap.com/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === '/v3/place/text') {
      const city = url.searchParams.get('city') ?? '常州';
      const name = city === '上海' ? '上海站' : `${city}站`;
      return route.fulfill({ json: { status: '1', info: 'OK', infocode: '10000', pois: [
        { id: 'hub-' + city, name, location: city === '上海' ? '121.455,31.249' : '119.95,31.81', citycode: city === '上海' ? '021' : '0519', adcode: '320400', type: '交通设施服务;火车站' },
      ] } });
    }
    if (path === '/v5/direction/transit/integrated') {
      const isChangzhou = (url.searchParams.get('destination') ?? '').startsWith('119.95');
      return route.fulfill({ json: { status: '1', info: 'OK', infocode: '10000', route: {
        origin: url.searchParams.get('origin'), destination: url.searchParams.get('destination'),
        transits: [{ cost: { duration: isChangzhou ? '4500' : '5400', transit_fee: '50' }, distance: '180000', walking_distance: '400',
          segments: [{ walking: { distance: '400', duration: '500' } }] }],
      } } });
    }
    return route.fulfill({ json: { status: '1', regeocode: { addressComponent: { citycode: '0519' } } } });
  });
  await page.route('**/api/health', route => route.fulfill({ json: {
    ready: true, serverAvailable: true, modelConfigured: true, mapConfigured: true, liveEnabled: true, quotaConfirmed: true, model: 'fixture-model', reasons: [],
  } }));
  await page.route('**/api/client-config', route => route.fulfill({ json: { amapJsKey: null, amapServiceHost: '/_AMapService' } }));
  await mockPlannerSync(page);
  await page.route('**/api/session', route => route.fulfill({ json: { csrfToken: 'mob-csrf', actorId: 'actor_mob' } }));
  await page.route('**/api/plan-runs', route => {
    planBodies.push(route.request().postData() ?? '');
    return route.fulfill({ contentType: 'text/event-stream', body: 'data: ' + JSON.stringify({ type: 'done', reason: 'completed', outcome: 'incomplete', message: '已收到全家对比请求，正在整理。' }) + '\n\n' });
  });

  await page.goto('/');
  await page.getByRole('button', { name: '连接设置' }).click();
  const settings = page.getByRole('dialog');
  await settings.getByLabel('高德 Web 服务 Key').fill('e2e-amap-fixture-key');
  await settings.getByRole('button', { name: '保存配置' }).click();
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();

  await page.getByRole('button', { name: '还没想好去哪' }).first().click();
  const discovery = page.locator('dialog.fd-dialog');
  await discovery.getByRole('button', { name: /比较目的地/ }).click();

  // 常州 has travel:null in the teaching snapshot -> status 'unknown' -> shows its own 用高德实测 entry.
  const czRow = discovery.locator('.fd-outcome').filter({ hasText: '常州 · 待核实' });
  await expect(czRow).toBeVisible();
  await expect(czRow).toContainText('门到门待核实');
  await czRow.getByRole('button', { name: '用高德实测常州单程门到门' }).click();

  // Door-to-door becomes measured 75 min; simulated sample cost/walk stay unverified (never promoted).
  await expect(discovery.getByRole('status').filter({ hasText: '已将常州门到门更新为高德实测 75 分钟' })).toBeVisible();
  const czRowAfter = discovery.locator('.fd-outcome').filter({ hasText: '常州 · 待核实' });
  await expect(czRowAfter).toBeVisible(); // still 待核实 because cost/walk unknown
  await expect(czRowAfter).not.toContainText('门到门待核实');
  await expect(czRowAfter).toContainText('全团费用待核实');

  // Mobile handoff to online Agent: mobilePane must stay 'assistant' (not reset to 'itinerary' by doc.id effect).
  await discovery.getByRole('button', { name: '让向野 Agent 进一步对比并排行程' }).click();
  await expect(discovery).toBeHidden();
  await expect.poll(() => planBodies.length).toBe(1);
  expect(planBodies[0]).toContain('全家约束');
  await expect(page.locator('.mobile-nav').getByRole('button', { name: '对话' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.mobile-nav').getByRole('button', { name: '行程' })).toHaveAttribute('aria-pressed', 'false');
});
