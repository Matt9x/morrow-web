import { expect, test, type Page } from '@playwright/test';

type SyncMockState = {
  loggedIn: boolean;
  cloudDoc: Record<string, any> | null;
  cloudRevision: number;
  successfulPuts: number;
  conflictArmed: boolean;
  instanceCodesSeen: string[];
  deleted?: boolean;
  sessionGets?: number;
  sessionPosts?: number;
};

async function installLanMocks(page: Page, state: SyncMockState) {
  await page.route('**/api/health', route => route.fulfill({ json: {
    ready: false, serverAvailable: true, modelConfigured: false, mapConfigured: false,
    liveEnabled: false, quotaConfirmed: false, model: 'fixture-offline',
    reasons: ['LIVE_DISABLED', 'QUOTA_UNCONFIRMED', 'MODEL_KEY_MISSING', 'AMAP_KEY_MISSING'],
  } }));
  await page.route('**/api/client-config', route => route.fulfill({ json: { amapJsKey: null, amapServiceHost: '/_AMapService' } }));
  await page.route('**/api/session', async route => {
    const method = route.request().method();
    if (method === 'GET') {
      state.sessionGets = (state.sessionGets ?? 0) + 1;
      if (state.loggedIn) {
        return route.fulfill({ headers: { 'cache-control': 'no-store' }, json: { authenticated: true, defaultActor: false, csrfToken: 'lan-csrf-after-login', actorId: 'alice', localRequest: false } });
      }
      return route.fulfill({ headers: { 'cache-control': 'no-store' }, json: { authenticated: false, requiresCode: true, localRequest: false } });
    }
    if (method === 'DELETE') {
      expect(route.request().headers()['x-csrf-token']).toBe('lan-csrf-after-login');
      state.loggedIn = false;
      return route.fulfill({ json: { authenticated: false } });
    }
    state.sessionPosts = (state.sessionPosts ?? 0) + 1;
    const body = route.request().postDataJSON() as { code?: string; actorId?: string };
    state.instanceCodesSeen.push(body.code ?? '');
    if (body.code === 'fixture-lan-pass' && body.actorId === 'alice') {
      state.loggedIn = true;
      return route.fulfill({ json: { csrfToken: 'lan-csrf-after-login', actorId: 'alice' } });
    }
    if (body.code === 'rate-limit') {
      return route.fulfill({ status: 429, headers: { 'Retry-After': '90' }, json: { error: { code: 'SESSION_CODE_RATE_LIMIT', message: 'Too many attempts' } } });
    }
    return route.fulfill({ status: 401, json: { error: { code: 'SESSION_CODE_INVALID', message: 'The session code is invalid.' } } });
  });
  const cloudRows = new Map<string, { doc: Record<string, any>; revision: number }>();
  let mainTripId: string | null = null;
  const tripIdFromUrl = (url: string) => decodeURIComponent(new URL(url).pathname.split('/').pop()!);
  await page.route('**/api/sync/trips', async route => {
    return route.fulfill({ json: { trips: [...cloudRows.values()].map(row => row.doc) } });
  });
  await page.route('**/api/sync/trips/*', async route => {
    const id = tripIdFromUrl(route.request().url());
    const method = route.request().method();
    if (mainTripId && id === mainTripId && state.cloudDoc) {
      cloudRows.set(mainTripId, { doc: state.cloudDoc, revision: state.cloudRevision });
    }
    if (method === 'GET') {
      const row = cloudRows.get(id);
      if (!row) return route.fulfill({ status: 404, json: { error: { code: 'TRIP_NOT_FOUND' } } });
      return route.fulfill({ json: { document: row.doc, revision: row.revision, planningVersion: row.doc.core.trip.planningVersion } });
    }
    if (method === 'DELETE') {
      expect(route.request().headers()['x-csrf-token']).toBe('lan-csrf-after-login');
      expect(route.request().postDataJSON()).toEqual({ expectedRevision: state.cloudRevision });
      state.deleted = cloudRows.delete(id); state.cloudDoc = null;
      return route.fulfill({ json: { deleted: true } });
    }
    if (method === 'PUT') {
      expect(route.request().headers()['x-csrf-token']).toBe('lan-csrf-after-login');
      if (!state.loggedIn) return route.fulfill({ status: 401, json: { error: { code: 'SESSION_REQUIRED' } } });
      const body = route.request().postDataJSON() as { document: Record<string, any>; expectedRevision: number | null };
      const existing = cloudRows.get(id);
      // Per-trip CAS on the server: conflictArmed only targets the original main trip, never a newly saved independent copy.
      const forceStale = state.conflictArmed && mainTripId !== null && id === mainTripId;
      const expectedServerRev = existing ? existing.revision : null;
      if (forceStale || body.expectedRevision !== expectedServerRev) {
        return route.fulfill({ status: 409, json: { error: { code: 'STALE_REVISION', message: 'stale' }, currentRevision: expectedServerRev ?? 0 } });
      }
      const nextRevision = existing ? existing.revision + 1 : 1;
      cloudRows.set(id, { doc: body.document, revision: nextRevision });
      if (!mainTripId) mainTripId = id;
      if (id === mainTripId) {
        state.cloudDoc = body.document;
        state.cloudRevision = nextRevision;
      }
      state.successfulPuts++;
      return route.fulfill({ json: { document: body.document, revision: nextRevision, planningVersion: body.document.core.trip.planningVersion } });
    }
    return route.fallback();
  });
  await page.route('**/api/sync/conversations/*', async route => {
    const id = decodeURIComponent(route.request().url().split('/').at(-1)!);
    if (route.request().method() === 'GET') return route.fulfill({ json: { conversationId: id, version: 0, messages: [] } });
    const body = route.request().postDataJSON() as { messages: unknown[] };
    return route.fulfill({ json: { conversationId: id, version: 1, messages: body.messages } });
  });
}

test('LAN session prompt handles invalid code and 429, logs in, syncs and resolves 409 conflict without silent overwrite', async ({ page }) => {
  const state: SyncMockState = {
    loggedIn: false, cloudDoc: null, cloudRevision: 2, successfulPuts: 0, conflictArmed: false, instanceCodesSeen: [],
  };
  await installLanMocks(page, state);

  await page.goto('/');
  // Non-loopback LAN guest: GET /api/session returns requiresCode:true -> guide-mode prompt appears WITHOUT a red error and WITHOUT any empty-code POST.
  const loginDialog = page.getByRole('dialog').filter({ hasText: '连接局域网会话' });
  await expect(loginDialog).toBeVisible();
  await expect(loginDialog.getByRole('alert')).toHaveCount(0);
  expect(state.sessionGets ?? 0).toBeGreaterThanOrEqual(1);
  expect(state.sessionPosts ?? 0).toBe(0);
  await expect(loginDialog.getByLabel('实例口令（INSTANCE_CODE）')).toBeVisible();
  await expect(loginDialog.getByLabel('成员标识（actorId，可选）')).toBeVisible();

  await loginDialog.getByLabel('实例口令（INSTANCE_CODE）').fill('wrong-code');
  await loginDialog.getByLabel('成员标识（actorId，可选）').fill('alice');
  await loginDialog.getByRole('button', { name: '登录会话' }).click();
  await expect(loginDialog.getByRole('alert')).toContainText('实例口令不正确');

  await loginDialog.getByLabel('实例口令（INSTANCE_CODE）').fill('rate-limit');
  await loginDialog.getByRole('button', { name: '登录会话' }).click();
  await expect(loginDialog.getByRole('alert')).toContainText('限流');
  await expect(loginDialog.getByRole('alert')).toContainText('90 秒');

  await loginDialog.getByLabel('实例口令（INSTANCE_CODE）').fill('fixture-lan-pass');
  await loginDialog.getByRole('button', { name: '登录会话' }).click();
  await expect(loginDialog).toBeHidden();

  // Creation syncs before the first edit, even while model/live is disabled.
  await page.getByRole('button', { name: '查看合成示例' }).click();
  await expect.poll(() => state.successfulPuts).toBe(1);
  await page.getByRole('textbox', { name: '手动填写地点名称' }).fill('局域网同步第一站');
  await page.getByRole('button', { name: '加入', exact: true }).click();
  await expect(page.getByRole('list', { name: '行程地点' })).toContainText('局域网同步第一站');
  await expect.poll(() => state.successfulPuts).toBe(2);

  const knownRevision = await page.evaluate(() => JSON.parse(localStorage.getItem('morrow.syncRevisions.v1') || '{}'));
  expect(Object.values(knownRevision)[0]).toBe(state.cloudRevision);

  // Simulate another device advancing cloud revision and changing a title; next local push gets 409 STALE_REVISION.
  state.cloudDoc = structuredClone(state.cloudDoc)!;
  state.cloudDoc.core.visits[0].title = '手机端改过的第一站名称';
  state.cloudRevision += 4;
  state.conflictArmed = true;

  await page.getByRole('textbox', { name: '手动填写地点名称' }).fill('本地冲突修改点');
  await page.getByRole('button', { name: '加入', exact: true }).click();
  await expect(page.getByRole('list', { name: '行程地点' })).toContainText('本地冲突修改点');

  const conflictDialog = page.getByRole('dialog').filter({ hasText: '发现行程版本分歧' });
  await expect(conflictDialog).toBeVisible();
  for (const label of ['采用云端版本', '保留本地版本（另存副本）', '保留本地版本（确认覆盖云端）', '导出本地 JSON 备份']) {
    await expect(conflictDialog.getByRole('button', { name: label, exact: true })).toBeVisible();
  }

  // 1) Keep local as an independent copy -> copy saved locally, app switches to new copy, original & cloud untouched, zero blind PUT.
  const originalOpenTripId = await page.evaluate(() => localStorage.getItem('morrow.last-open-trip'));
  await conflictDialog.getByRole('button', { name: '保留本地版本（另存副本）', exact: true }).click();
  await expect(conflictDialog).toBeHidden();
  await expect(page.getByRole('list', { name: '行程地点' })).toContainText('本地冲突修改点');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('morrow.last-open-trip'))).not.toBe(originalOpenTripId);
  const setMenu = async (open: boolean) => {
    const btn = page.locator('.trip-switch-button');
    const expanded = (await btn.getAttribute('aria-expanded')) === 'true';
    if (expanded !== open) await btn.click();
    await expect(btn).toHaveAttribute('aria-expanded', String(open));
  };
  await setMenu(true);
  await expect(page.locator('.sync-menu-detail').first()).toContainText('已切到新副本；原行程仍与云端分歧');
  await setMenu(false);
  expect(state.cloudDoc!.core.visits.some((v: { title: string }) => v.title === '本地冲突修改点')).toBe(false);
  expect(state.successfulPuts).toBe(2);

  // Editing the NEW copy syncs it independently as its own trip (no false 409 from original's divergence).
  await page.getByRole('textbox', { name: '手动填写地点名称' }).fill('副本独立同步点');
  await page.getByRole('button', { name: '加入', exact: true }).click();
  await expect(page.getByRole('list', { name: '行程地点' })).toContainText('副本独立同步点');
  await expect.poll(() => state.successfulPuts).toBe(3);
  expect(state.cloudDoc!.core.visits.some((v: { title: string }) => v.title === '副本独立同步点')).toBe(false);

  // 2) Switch back to original diverged trip -> push hits 409 -> explicitly choose 「采用云端版本」 resolves cleanly.
  await setMenu(true);
  await page.locator('.trip-menu button:has(time):not([aria-current="page"])').first().click();
  await expect(page.locator('.trip-menu')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('morrow.last-open-trip'))).toBe(originalOpenTripId);
  await expect(page.getByRole('list', { name: '行程地点' })).toContainText('本地冲突修改点');
  await page.getByRole('textbox', { name: '手动填写地点名称' }).fill('再次触发分歧');
  await page.getByRole('button', { name: '加入', exact: true }).click();
  await expect(conflictDialog).toBeVisible();
  await conflictDialog.getByRole('button', { name: '采用云端版本', exact: true }).click();
  await expect(conflictDialog).toBeHidden();
  await expect(page.getByRole('list', { name: '行程地点' })).toContainText('手机端改过的第一站名称');
  await expect(page.getByRole('list', { name: '行程地点' })).not.toContainText('再次触发分歧');
  expect(state.instanceCodesSeen).toContain('fixture-lan-pass');
  // Instance code is never written to browser storage.
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  expect(stored).not.toContain('fixture-lan-pass');
});

test('LAN session and conflict dialogs fit mobile 390px and dismiss without blocking offline workbench', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state: SyncMockState = {
    loggedIn: false, cloudDoc: null, cloudRevision: 2, successfulPuts: 0, conflictArmed: false, instanceCodesSeen: [],
  };
  await installLanMocks(page, state);
  await page.goto('/');
  const loginDialog = page.getByRole('dialog').filter({ hasText: '连接局域网会话' });
  await expect(loginDialog).toBeVisible();
  const box = (await loginDialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(391);
  await loginDialog.getByRole('button', { name: '暂不登录' }).click();
  await expect(loginDialog).toBeHidden();

  // Local offline workbench remains fully usable without session or keys.
  await page.getByRole('button', { name: '查看合成示例' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('杭州行程');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('LAN returning browser reuses session cookie via GET /api/session across reloads with zero POST /api/session', async ({ page }) => {
  const state: SyncMockState = {
    loggedIn: true, // already holds a valid morrow_session cookie on the gateway
    cloudDoc: null, cloudRevision: 1, successfulPuts: 0, conflictArmed: false, instanceCodesSeen: [],
    sessionGets: 0, sessionPosts: 0,
  };
  await installLanMocks(page, state);

  await page.goto('/');
  await expect.poll(() => state.sessionGets ?? 0).toBeGreaterThanOrEqual(1);
  expect(state.sessionPosts ?? 0).toBe(0);
  await expect(page.getByRole('dialog').filter({ hasText: '连接局域网会话' })).toHaveCount(0);

  // Open sample trip and verify session shows ready from restored cookie + csrfToken.
  await page.getByRole('button', { name: '查看合成示例' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('杭州行程');
  await page.locator('.trip-switch-button').click();
  await expect(page.locator('.sync-menu-status')).toContainText('云端会话已就绪');

  // Reload the page: checkSession restores session silently, never POSTs an empty code (so 8 reloads can never self-lock 429).
  await page.reload();
  await expect.poll(() => (state.sessionGets ?? 0) >= 2).toBe(true);
  expect(state.sessionPosts ?? 0).toBe(0);
  await expect(page.getByRole('dialog').filter({ hasText: '连接局域网会话' })).toHaveCount(0);
  expect(state.instanceCodesSeen).toEqual([]);
});


test('creation auto-pushes; undo survives reload; deleting the last trip and signing out both persist', async ({ page }) => {
  const state: SyncMockState = { loggedIn: true, cloudDoc: null, cloudRevision: 0, successfulPuts: 0, conflictArmed: false, instanceCodesSeen: [] };
  await installLanMocks(page, state);
  await page.goto('/');
  await expect.poll(() => state.sessionGets ?? 0).toBeGreaterThan(0);
  await page.getByRole('button', { name: '查看合成示例' }).click();
  await expect.poll(() => state.successfulPuts).toBe(1);
  expect(state.cloudDoc!.core.trip.creatorId).toBe('alice');
  await page.getByRole('textbox', { name: '手动填写地点名称' }).fill('重载后撤销');
  await page.getByRole('button', { name: '加入', exact: true }).click();
  await expect.poll(() => state.successfulPuts).toBe(2);
  await page.reload();
  await page.getByRole('button', { name: '撤销上一项修改' }).click();
  await expect(page.getByRole('list', { name: '行程地点' })).not.toContainText('重载后撤销');
  await expect.poll(() => state.successfulPuts).toBe(3);
  await page.locator('.trip-switch-button').click();
  await page.getByRole('menuitem', { name: '删除当前行程' }).click();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  expect(state.deleted).toBeUndefined();
  await page.locator('.trip-switch-button').click();
  await page.getByRole('menuitem', { name: '删除当前行程' }).click();
  await page.getByRole('button', { name: '确认删除行程', exact: true }).click();
  await expect(page.getByRole('button', { name: '查看合成示例' })).toBeVisible();
  expect(state.deleted).toBe(true);
  await page.getByRole('button', { name: '连接设置', exact: true }).click();
  await page.getByRole('button', { name: '退出登录' }).click();
  await expect(page.getByRole('button', { name: '登录局域网会话' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: '查看合成示例' })).toBeVisible();
  expect(state.loggedIn).toBe(false); expect(state.sessionPosts ?? 0).toBe(0);
  expect(await page.evaluate(() => localStorage.getItem('morrow.last-open-trip'))).toBeNull();
});
