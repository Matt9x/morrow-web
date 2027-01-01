import { mockPlannerSync } from './planner-fixture';
import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { validatePlan } from '../../packages/web-core/src/index.ts';

test.beforeEach(async({page})=>{await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());});

test('new trip form supports keyboard close and creates the exact calendar days',async({page})=>{
  await page.goto('/');
  const create=page.getByRole('button',{name:'新建行程',exact:true});
  const form=page.getByRole('dialog');
  await create.focus();await page.keyboard.press('Enter');
  await expect(form.getByLabel('城市',{exact:true})).toBeFocused();
  await page.keyboard.press('Escape');await expect(form).toBeHidden();
  await expect(create).toBeFocused();
  await create.click();
  await form.getByLabel('城市',{exact:true}).fill('上海');
  await form.getByLabel('出发日期',{exact:true}).fill('2026-11-14');
  await form.getByRole('combobox',{name:'行程天数',exact:true}).selectOption('3');
  await form.getByLabel('同行人数',{exact:true}).fill('2');
  await form.locator('.setup-advanced > summary').click();
  await form.getByLabel('每日开始时间',{exact:true}).fill('09:00');
  await form.getByLabel('每日结束时间',{exact:true}).fill('18:00');
  await form.getByRole('button',{name:'创建行程',exact:true}).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByRole('navigation',{name:'选择出行日期'})).toContainText('11月14日');
  await page.reload();await expect(page.getByRole('heading',{level:1})).toContainText('上海');
});

test('synthetic workbench edits commit, undo and survive reload',async({page},info)=>{
  await page.goto('/');
  await page.getByRole('button',{name:/查看合成示例/}).click();
  await expect(page.getByText('合成示例 · 非实时数据',{exact:true})).toBeVisible();
  await page.getByRole('textbox',{name:'手动填写地点名称'}).fill('回归测试地点');
  await page.getByRole('button',{name:'加入',exact:true}).click();
  await expect(page.getByRole('list',{name:'行程地点'})).toContainText('回归测试地点');
  await page.getByRole('button',{name:'撤销上一项修改'}).click();
  await expect(page.getByRole('list',{name:'行程地点'})).not.toContainText('回归测试地点');
  await page.getByRole('textbox',{name:'手动填写地点名称'}).fill('持久保存地点');
  await page.getByRole('button',{name:'加入',exact:true}).click();
  await expect(page.getByRole('list',{name:'行程地点'})).toContainText('持久保存地点');
  await page.reload();
  await expect(page.getByRole('list',{name:'行程地点'})).toContainText('持久保存地点');
  await page.screenshot({path:info.outputPath('workbench.png'),fullPage:true});
});

test('JSON backup downloads and imports into an empty browser as an independent copy',async({page,browser})=>{
  await page.goto('/');await page.getByRole('button',{name:/查看合成示例/}).click();
  const downloaded=page.waitForEvent('download');
  await page.getByRole('button',{name:'备份 JSON',exact:true}).click();
  const download=await downloaded;const file=await download.path();expect(file).not.toBeNull();
  const text=await readFile(file!,'utf8');const backup=JSON.parse(text);
  expect(backup.format).toBe('morrow-trip-backup');
  expect(backup.document.core.privateNotes).toBeUndefined();
  expect(backup.document.core.trip.members).toBeUndefined();
  const fresh=await browser.newContext({viewport:page.viewportSize()??undefined});
  const target=await fresh.newPage();await target.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
  await target.goto('http://127.0.0.1:4174/');
  await expect(target.getByRole('button',{name:/导入行程备份/})).toBeVisible();
  await target.locator('input[type=file]').setInputFiles({name:'trip.json',mimeType:'application/json',buffer:Buffer.from(text)});
  await expect.poll(async()=>target.evaluate(()=>new Promise<number>((resolve,reject)=>{
    const request=indexedDB.open('morrow-web-v1');request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const tx=db.transaction('trips');const get=tx.objectStore('trips').count();get.onsuccess=()=>{resolve(get.result);db.close();};};
  }))).toBe(1);
  const ids=await target.evaluate(()=>new Promise<IDBValidKey[]>((resolve)=>{const r=indexedDB.open('morrow-web-v1');r.onsuccess=()=>{const d=r.result;const g=d.transaction('trips').objectStore('trips').getAllKeys();g.onsuccess=()=>{resolve(g.result);d.close();};};}));
  expect(ids).not.toContain(backup.document.id);await fresh.close();
});

test('real service stays disabled and mobile views remain usable',async({page},info)=>{
  await page.goto('/');await page.getByRole('button',{name:/查看合成示例/}).click();
  if(info.project.name==='Mobile viewport'){
    await page.getByRole('navigation',{name:'手机视图'}).getByRole('button',{name:'对话'}).click();
    await expect(page.getByRole('heading',{name:'向野助手',exact:true})).toBeVisible();
    await page.getByRole('navigation',{name:'手机视图'}).getByRole('button',{name:'路线',exact:true}).click();
    await expect(page.getByRole('heading',{name:'当日路线',exact:true})).toBeVisible();
  }else{
    await page.getByRole('button',{name:'打开对话',exact:true}).click();
    await expect(page.getByRole('heading',{name:'向野助手',exact:true})).toBeVisible();
  }
  const response=await page.request.get('/api/health');const health=await response.json();
  expect(health.liveEnabled).toBe(false);expect(health.ready).toBe(false);
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth);
  expect(overflow).toBe(false);
});

test('fixture proposal is previewed before commit and the whole change can be undone',async({page},info)=>{
  // This is a UI protocol fixture, not evidence of a live model call.
  await page.route('**/api/health',r=>r.fulfill({json:{ready:true,modelConfigured:true,mapConfigured:true,liveEnabled:true,quotaConfirmed:true,model:'fixture',reasons:[]}}));
  await page.route('**/api/client-config',r=>r.fulfill({json:{amapJsKey:null,amapServiceHost:'/_AMapService'}}));
  await mockPlannerSync(page);
  await page.route('**/api/session',r=>r.fulfill({json:{csrfToken:'fixture-csrf'}}));
  await page.route('**/api/plan-runs',async route=>{
    const request=route.request().postDataJSON();const doc=request.document;
    const now=new Date().toISOString();
    const proposal={id:'fixture-proposal',baseRevision:doc.revision,createdAt:now,expiresAt:new Date(Date.now()+600000).toISOString(),summary:'合成回放：更改行程显示名称',changes:[{kind:'updateVisit',visitId:doc.core.visits[0].id,title:'更轻松的第一站'}],sources:[],validation:validatePlan(doc)};
    const events = [
      { type: 'stage', stage: 'understanding', at: now, runId: 'fixture' },
      { type: 'card', index: 0, card: { kind: 'plan', proposalId: proposal.id, days: [] }, payload: { proposal, role: 'primary' }, runId: 'fixture' },
      { type: 'done', runId: 'fixture', reason: 'completed', outcome: 'proposal_ready' },
    ];
    await route.fulfill({contentType:'text/event-stream',body:events.map(event=>`data: ${JSON.stringify(event)}\n\n`).join('')});
  });
  await page.goto('/');await page.getByRole('button',{name:/查看合成示例/}).click();
  if(info.project.name==='Mobile viewport')await page.getByRole('navigation',{name:'手机视图'}).getByRole('button',{name:'对话'}).click();
  else await page.getByRole('button',{name:'打开对话',exact:true}).click();
  await page.getByLabel('描述你想怎么安排').fill('给第一站换个显示名称');
  await page.getByRole('button',{name:'生成调整建议',exact:true}).click();
  await expect(page.getByRole('heading',{name:'合成回放：更改行程显示名称'})).toBeVisible();
  const titles=()=>page.evaluate(()=>new Promise<string[]>((resolve,reject)=>{const request=indexedDB.open('morrow-web-v1');request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const get=db.transaction('trips').objectStore('trips').getAll();get.onsuccess=()=>{resolve(get.result.flatMap(d=>d.core.visits.map(v=>v.title)));db.close();};};}));
  expect(await titles()).not.toContain('更轻松的第一站');
  await page.getByRole('button',{name:'确认应用',exact:true}).click();
  await expect.poll(titles).toContain('更轻松的第一站');
  await page.getByRole('button',{name:'撤销上一项修改'}).click();
  await expect.poll(titles).not.toContain('更轻松的第一站');
});

test('CORS fallback is explicit and never sends local credentials or booking notes to Fastify', async ({page},info) => {
  const fakeKey = 'browser-fixture-only';
  await page.route('**/api/health', route => route.fulfill({json: {
    ready:true, modelConfigured:true, mapConfigured:true, liveEnabled:true, quotaConfirmed:true, model:'fixture', reasons:[]
  }}));
  await mockPlannerSync(page);
  await page.route('**/api/session', route => route.fulfill({json:{csrfToken:'fixture'}}));
  await page.route('https://model.example.test/**', route => route.abort('failed'));
  let gatewayCalls = 0;
  await page.route('**/api/plan-runs', route => {
    gatewayCalls++;
    const body = route.request().postData() ?? '';
    expect(body.includes(fakeKey)).toBe(false);
    expect(body.includes('private-fixture-note')).toBe(false);
    expect(route.request().headers().authorization).toBeUndefined();
    return route.fulfill({contentType:'text/event-stream',body:'data: ' + JSON.stringify({
      type:'done',reason:'completed',outcome:'needs_input',message:'请补充时间段。'
    }) + '\n\n'});
  });
  await page.goto('/');
  await page.getByRole('button',{name:'查看合成示例'}).click();
  await page.getByRole('button',{name:'已订？填回信息'}).first().click();
  await page.getByLabel('私人备注').fill('private-fixture-note');
  await page.getByRole('button',{name:'保存并保护安排'}).click();
  await page.getByRole('button',{name:'连接设置'}).click();
  await page.getByLabel('OpenAI 兼容 Base URL').fill('https://model.example.test/v1');
  await page.getByLabel('OpenAI 兼容 Model').fill('stream-fixture');
  await page.getByLabel('OpenAI 兼容 API Key').fill(fakeKey);
  await page.getByRole('button',{name:'保存配置'}).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:info.project.name.startsWith('Mobile') ? '对话' : '打开对话',exact:true}).click();
  const send = page.getByRole('button',{name:'生成调整建议'});
  await page.getByLabel('描述你想怎么安排').fill('保留预订，调整下午的节奏');
  await send.click();
  await expect(page.getByRole('alert')).toContainText('CORS');
  expect(gatewayCalls).toBe(0);
  await page.getByRole('button',{name:'改用本机网关'}).click();
  await send.click();
  await expect(page.locator('.answer').last()).toContainText('请补充时间段。');
  expect(gatewayCalls).toBe(1);
});
