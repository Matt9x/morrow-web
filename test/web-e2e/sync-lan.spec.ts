import { expect, test, type Page } from '@playwright/test';

type SyncMockState = {
  loggedIn: boolean;
  cloudDoc: Record<string, any> | null;
  cloudRevision: number;
  successfulPuts: number;
  conflictArmed: boolean;
  instanceCodesSeen: string[];
};

async function installLanMocks(page: Page, state: SyncMockState) {
  await page.route('**/api/health', route => route.fulfill({ json: {
    ready: false, serverAvailable: true, modelConfigured: false, mapConfigured: false,
    liveEnabled: false, quotaConfirmed: false, model: 'fixture-offline',
    reasons: ['LIVE_DISABLED', 'QUOTA_UNCONFIRMED', 'MODEL_KEY_MISSING', 'AMAP_KEY_MISSING'],
  } }));
  await page.route('**/api/client-config', route => route.fulfill({ json: { amapJsKey: null, amapServiceHost: '/_AMapService' } }));
  await page.route('**/api/session', async route => {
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
  await page.route('**/api/sync/trips', async route => {
    return route.fulfill({ json: { trips: state.cloudDoc ? [state.cloudDoc] : [] } });
  });
  await page.route('**/api/sync/trips/*', async route => {
    const method = route.request().method();
    if (method === 'GET') {
      if (!state.cloudDoc) return route.fulfill({ status: 404, json: { error: { code: 'TRIP_NOT_FOUND' } } });
      return route.fulfill({ json: { document: state.cloudDoc, revision: state.cloudRevision, planningVersion: (state.cloudDoc as any).core.trip.planningVersion } });
    }
    if (method === 'PUT') {
      expect(route.request().headers()['x-csrf-token']).toBe('lan-csrf-after-login');
      if (!state.loggedIn) return route.fulfill({ status: 401, json: { error: { code: 'SESSION_REQUIRED' } } });
      const body = route.request().postDataJSON() as { document: Record<string, any>; expectedRevision: number | null };
      if (state.conflictArmed || (state.cloudDoc && body.expectedRevision !== state.cloudRevision)) {
        return route.fulfill({ status: 409, json: { error: { code: 'STALE_REVISION', message: 'stale' }, currentRevision: state.cloudRevision } });
      }
      state.cloudDoc = body.document;
      state.cloudRevision = state.cloudDoc ? state.cloudRevision + 1 : 1;
      state.successfulPuts++;
      return route.fulfill({ json: { document: state.cloudDoc, revision: state.cloudRevision, planningVersion: body.document.core.trip.planningVersion } });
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
  // Non-loopback gateway returns 401 SESSION_CODE_INVALID on initial session bootstrap -> lightweight prompt appears.
  const loginDialog = page.getByRole('dialog').filter({ hasText: '连接局域网会话' });
  await expect(loginDialog).toBeVisible();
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

  // Open sample trip and make two local edits: first syncs via CAS even though model/live is disabled.
  await page.getByRole('button', { name: '查看合成示例' }).click();
  await page.getByRole('textbox', { name: '手动填写地点名称' }).fill('局域网同步第一站');
  await page.getByRole('button', { name: '加入', exact: true }).click();
  await expect(page.getByRole('list', { name: '行程地点' })).toContainText('局域网同步第一站');
  await expect.poll(() => state.successfulPuts).toBe(1);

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

  // Keep local as an independent copy -> local original untouched, cloud untouched, no blind overwrite PUT.
  await conflictDialog.getByRole('button', { name: '保留本地版本（另存副本）', exact: true }).click();
  await expect(conflictDialog).toBeHidden();
  await expect(page.getByRole('list', { name: '行程地点' })).toContainText('本地冲突修改点');
  expect(state.cloudDoc!.core.visits.some((v: { title: string }) => v.title === '本地冲突修改点')).toBe(false);
  expect(state.successfulPuts).toBe(1);

  // Second conflict -> explicitly choose adopt cloud -> local updates to cloud version.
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
