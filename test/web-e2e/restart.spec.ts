import { mockPlannerSync } from './planner-fixture';
import {test,expect,chromium} from '@playwright/test';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';

for (const terminal of ['cancel', 'truncated'] as const) {
  test('discard an uncompleted streamed proposal: ' + terminal, async ({ page }) => {
    await page.route('**/api/health', r => r.fulfill({ json: { ready: true, modelConfigured: true, mapConfigured: true, liveEnabled: true, quotaConfirmed: true, model: 'fixture', reasons: [] } }));
    await mockPlannerSync(page);
    await page.route('**/api/session', r => r.fulfill({ json: { csrfToken: 'fixture' } }));
    await page.addInitScript((ending) => {
      const original = window.fetch.bind(window);
      window.fetch = (input, init) => {
        if (input !== '/api/plan-runs' || init?.method !== 'POST') return original(input, init);
        const { document: doc } = JSON.parse(String(init.body));
        const now = Date.now();
        const proposal = { id: 'partial', baseRevision: doc.revision, createdAt: new Date(now).toISOString(),
          expiresAt: new Date(now + 600000).toISOString(), summary: '未结束请求的提案',
          changes: [{ kind: 'updateVisit', visitId: doc.core.visits[0].id, title: '不应写入的标题' }],
          validation: { status: 'DRAFT', findings: [] }, sources: [] };
        const body = new ReadableStream({ start(controller) {
          const event = { type: 'card', index: 0, card: { kind: 'plan', proposalId: proposal.id, days: [] }, payload: { proposal, role: 'primary' } };
          controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n'));
          if (ending === 'truncated') controller.close();
          else init?.signal?.addEventListener('abort', () => controller.close(), { once: true });
        }});
        return Promise.resolve(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }));
      };
    }, terminal);
    await page.goto('/');
    await page.getByRole('button', { name: /查看合成示例/ }).click();
    await page.getByRole('button', { name: '打开对话', exact: true }).click();
    await page.getByLabel('描述你想怎么安排').fill('测试等待终止事件');
    await page.getByRole('button', { name: '生成调整建议' }).click();
    if (terminal === 'cancel') {
      await expect(page.getByRole('button', { name: '确认应用' })).toBeDisabled();
      await page.getByRole('button', { name: '停止', exact: true }).click();
      await expect(page.getByText('已停止本次规划')).toBeVisible();
    } else {
      await expect(page.getByRole('alert')).toContainText('规划连接提前结束');
    }
    await expect(page.getByRole('button', { name: '确认应用' })).toHaveCount(0);
    await expect(page.getByRole('list', { name: '行程地点' })).not.toContainText('不应写入的标题');
  });
}
test('browser process restart recovers the same profile trip',async()=>{
  const profile=resolve('.cache','web-restart',randomUUID());
  const options={channel:'chrome',headless:true,viewport:{width:1280,height:900}};
  let context=await chromium.launchPersistentContext(profile,options);
  let page=await context.newPage();await page.goto('http://127.0.0.1:4174/');
  await page.getByRole('button',{name:/查看合成示例/}).click();
  await page.getByRole('textbox',{name:'手动填写地点名称'}).fill('跨进程恢复地点');
  await page.getByRole('button',{name:'加入',exact:true}).click();
  await expect(page.getByRole('list',{name:'行程地点'})).toContainText('跨进程恢复地点');
  await context.close();
  context=await chromium.launchPersistentContext(profile,options);page=await context.newPage();
  await page.goto('http://127.0.0.1:4174/');
  await expect(page.getByRole('list',{name:'行程地点'})).toContainText('跨进程恢复地点');
  await context.close();
});
test('two actual pages expose a stale edit rather than overwrite the first tab',async({page,context})=>{
  await page.goto('/');await page.getByRole('button',{name:/查看合成示例/}).click();
  const second=await context.newPage();await second.goto('/');
  await expect(second.getByRole('list',{name:'行程地点'})).toBeVisible();
  await page.getByRole('textbox',{name:'手动填写地点名称'}).fill('第一个标签保存');
  await page.getByRole('button',{name:'加入',exact:true}).click();
  await expect(page.getByRole('list',{name:'行程地点'})).toContainText('第一个标签保存');
  await second.getByRole('textbox',{name:'手动填写地点名称'}).fill('过期标签修改');
  await second.getByRole('button',{name:'加入',exact:true}).click();
  await expect(second.getByRole('alert')).toContainText(/CONFLICT|版本|更新/);
  await second.reload();
  await expect(second.getByRole('list',{name:'行程地点'})).toContainText('第一个标签保存');
  await expect(second.getByRole('list',{name:'行程地点'})).not.toContainText('过期标签修改');
});
test('clarification stops without an applicable proposal and preserves the prompt',async({page})=>{
  await page.route('**/api/health',r=>r.fulfill({json:{ready:true,modelConfigured:true,mapConfigured:true,liveEnabled:true,quotaConfirmed:true,model:'fixture',reasons:[]}}));
  await page.route('**/api/client-config',r=>r.fulfill({json:{amapJsKey:null,amapServiceHost:'/_AMapService'}}));
  await mockPlannerSync(page);
  await page.route('**/api/session',r=>r.fulfill({json:{csrfToken:'fixture'}}));
  const events = [
    { type: 'stage', stage: 'understanding', at: new Date().toISOString(), runId: 'fixture' },
    { type: 'card', index: 0, card: { kind: 'choices', prompt: '请确认住宿位置。', options: ['市区', '近郊'], multi: false }, runId: 'fixture' },
    { type: 'done', runId: 'fixture', reason: 'completed', outcome: 'needs_input', message: '请确认住宿位置。\n1. 市区；2. 近郊' },
  ];
  await page.route('**/api/plan-runs', r => r.fulfill({ contentType: 'text/event-stream', body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') }));
  await page.goto('/');await page.getByRole('button',{name:/查看合成示例/}).click();
  await page.getByRole('button',{name:'打开对话',exact:true}).click();
  await page.getByLabel('描述你想怎么安排').fill('减少步行');
  await page.getByRole('button',{name:'生成调整建议',exact:true}).click();
  await expect(page.getByText(/请确认住宿位置/).first()).toBeVisible();
  await expect(page.getByRole('button',{name:'确认应用',exact:true})).toBeHidden();
  await expect(page.getByLabel('描述你想怎么安排')).toHaveValue('减少步行');
});
test('user can explicitly edit transfer and mandatory-place constraints',async({page})=>{
  await page.goto('/');await page.getByRole('button',{name:/查看合成示例/}).click();
  await page.getByRole('button',{name:'行程约束',exact:true}).click();
  await page.getByRole('dialog').getByLabel('每日最多换乘次数',{exact:true}).fill('0');
  await page.getByRole('dialog').getByLabel('必去地点',{exact:true}).fill('测试必去地点');
  await page.getByRole('button',{name:'保存约束',exact:true}).click();
  await expect(page.getByRole('dialog')).toBeHidden();await page.reload();
  await page.getByRole('button',{name:'行程约束',exact:true}).click();
  await expect(page.getByRole('dialog').getByLabel('每日最多换乘次数',{exact:true})).toHaveValue('0');
  await expect(page.getByRole('dialog').getByLabel('必去地点',{exact:true})).toHaveValue('测试必去地点');
});
