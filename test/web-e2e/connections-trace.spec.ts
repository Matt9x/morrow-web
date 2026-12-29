import { expect, test } from '@playwright/test';

test('presets fill Base URL and Model without API keys or network calls, gateway reasons render Chinese guidance, trace panel redacts', async ({ page }) => {
  const externalRequests: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
      externalRequests.push(route.request().url());
      return route.abort();
    }
    return route.continue();
  });
  await page.route('**/api/health', route => route.fulfill({ json: {
    ready: false, serverAvailable: true, modelConfigured: false, mapConfigured: true, liveEnabled: false, quotaConfirmed: false,
    model: 'fixture-model', reasons: ['LIVE_DISABLED', 'QUOTA_UNCONFIRMED', 'MODEL_KEY_MISSING'],
  } }));
  await page.route('**/api/client-config', route => route.fulfill({ json: { amapJsKey: null, amapServiceHost: '/_AMapService' } }));
  await page.route('**/api/session', route => route.fulfill({ json: { csrfToken: 'trace-fixture-csrf', actorId: 'actor_local' } }));
  await page.route('**/api/sync/trips**', route => route.fulfill({ json: { trips: [] } }));
  await page.route('**/api/agent-runs', route => route.fulfill({ json: {
    runs: [{ runId: 'runtrace001', ownerScope: 'owner-secret-scope-hash', tripId: null, startedAt: '2026-12-29T10:00:00.000Z', durationMs: 3420, outcome: 'proposal_ready' }],
  } }));
  await page.route('**/api/plan-runs/runtrace001/trace', route => route.fulfill({ json: {
    runId: 'runtrace001', durationMs: 3420, startedAt: '2026-12-29T10:00:00.000Z', outcome: 'proposal_ready',
    trace: {
      model: 'fixture-model', prompt: '下午下雨换室内', durationMs: 3420, outcome: 'proposal_ready',
      tokenUsage: { promptTokens: 640, completionTokens: 120, totalTokens: 760 }, estimatedCost: null,
      statusEvents: [{ status: 'first_proposal_rejected', message: '首案未通过校验：18:30 才能到站，晚于 18:00 的接驳' }],
      toolCalls: [
        { step: 1, tool: 'search_places', durationMs: 88, args: { city: '杭州', query: '博物馆', apiKey: 'topsecret-value-987654321' }, result: { ok: true, booking: { remark: 'PRIVATE_BOOKING_CANARY_77' } } },
        { step: 2, tool: 'submit_plan', durationMs: 6, args: { summary: '改程' }, result: { accepted: false, findings: [{ severity: 'FAIL', message: '18:30 到站，晚于 18:00 接驳 30 分钟' }] } },
      ],
    },
  } }));

  await page.goto('/');
  await page.getByRole('button', { name: '连接设置' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('本机网关状态')).toBeVisible();
  await expect(dialog.getByText('LIVE_ENABLED=true', { exact: false })).toBeVisible();
  await expect(dialog.getByText('QUOTA_UNCONFIRMED', { exact: true })).toBeVisible();
  await expect(dialog.getByText('MORROW_MODEL_API_KEY', { exact: false }).first()).toBeVisible();

  await dialog.getByRole('button', { name: 'DeepSeek', exact: true }).click();
  await expect(dialog.getByLabel('OpenAI 兼容 Base URL')).toHaveValue('https://api.deepseek.com/v1');
  await expect(dialog.getByLabel('OpenAI 兼容 Model')).toHaveValue('deepseek-chat');
  await expect(dialog.getByLabel('OpenAI 兼容 API Key')).toHaveValue('');

  await dialog.getByRole('button', { name: '本机 Ollama', exact: true }).click();
  await expect(dialog.getByLabel('OpenAI 兼容 Base URL')).toHaveValue('http://127.0.0.1:11434/v1');
  await expect(dialog.getByLabel('OpenAI 兼容 Model')).toHaveValue('qwen2.5:7b');
  await expect(dialog.getByLabel('OpenAI 兼容 API Key')).toHaveValue('');

  await dialog.getByLabel('OpenAI 兼容 API Key').fill('user-own-temp-key');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole('button', { name: '清空本地密钥' }).click();
  await expect(dialog.getByLabel('OpenAI 兼容 API Key')).toHaveValue('');
  expect(await page.evaluate(() => ({
    local: localStorage.getItem('morrow.connections.v1'), session: sessionStorage.getItem('morrow.connections.v1'),
  }))).toEqual({ local: null, session: null });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // Open assistant and view gateway run trace panel.
  await page.getByRole('button', { name: '查看合成示例' }).click();
  await page.getByRole('navigation', { name: '手机视图' }).getByRole('button', { name: '对话' }).click();
  await page.getByRole('button', { name: '查看运行追踪' }).click();

  const traceDialog = page.getByRole('dialog').filter({ hasText: '运行追踪' });
  await expect(traceDialog).toBeVisible();
  await expect(traceDialog.getByText('工具调用时间线（2 次）')).toBeVisible();
  // Open the first folded tool call to inspect its redacted summaries.
  await traceDialog.locator('.trace-step summary').first().click();
  await expect(traceDialog.locator('.trace-step-body').first()).toBeVisible();
  await expect(traceDialog).toContainText('首案未通过校验的量化原因');
  await expect(traceDialog).toContainText('晚于 18:00 接驳 30 分钟');
  await expect(traceDialog).toContainText('未配置单价，不估算费用');
  await expect(traceDialog).toContainText('输入 640 · 输出 120');
  const renderedText = await traceDialog.innerText();
  expect(renderedText).not.toContain('topsecret-value-987654321');
  expect(renderedText).not.toContain('PRIVATE_BOOKING_CANARY_77');
  expect(renderedText).not.toContain('owner-secret-scope-hash');
  const fits = await traceDialog.evaluate(el => el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= window.innerWidth + 1);
  expect(fits).toBe(true);
  await traceDialog.getByRole('button', { name: '关闭运行追踪' }).click();
  await expect(traceDialog).toBeHidden();
  expect(externalRequests).toEqual([]);
});
