import { expect, test, type Locator, type Page } from '@playwright/test';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function interceptExternal(page: Page, baseURL: string | undefined) {
  expect(baseURL).toBeTruthy();
  const localOrigin = new URL(baseURL!).origin;
  const outside: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== localOrigin) outside.push(request.url());
  });
  await page.route('**/*', (route) => new URL(route.request().url()).origin === localOrigin
    ? route.continue()
    : route.abort());
  return { outside, errors };
}

async function openHangzhouSample(page: Page) {
  await page.goto('./');
  await expect(page.locator('.app-shell[data-edition="island"]')).toBeVisible();
  await button(page, '查看合成示例').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('杭州行程');
  const world = page.locator('.island-stage .lake-world[data-state="ready"]');
  await expect(world).toBeVisible({ timeout: 30_000 });
  return world;
}

async function storedTrip(page: Page): Promise<any> {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('morrow-web-v1');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const request = db.transaction('trips', 'readonly').objectStore('trips').getAll();
      request.onsuccess = () => {
        db.close();
        if (!request.result[0]) reject(new Error('No stored sample trip'));
        else resolve(request.result[0]);
      };
      request.onerror = () => { db.close(); reject(request.error); };
    };
  }));
}

async function sceneNumber(world: Locator, attribute: 'data-zoom' | 'data-angle' | 'data-ghosts' | 'data-flags') {
  return Number(await world.getAttribute(attribute));
}

test('Hangzhou island canvas responds to camera, markers, protection, reorder and manual add/remove', async ({ page, baseURL }) => {
  test.setTimeout(45_000);
  const runtime = await interceptExternal(page, baseURL);
  const world = await openHangzhouSample(page);
  const canvas = world.locator('canvas');
  await expect(canvas).toHaveCount(1);
  const bounds = await canvas.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.width).toBeGreaterThan(100);
  expect(bounds!.height).toBeGreaterThan(100);

  const initialZoom = await sceneNumber(world, 'data-zoom');
  const initialAngle = await sceneNumber(world, 'data-angle');
  await page.mouse.move(bounds!.x + bounds!.width * 0.50, bounds!.y + bounds!.height * 0.52);
  await page.mouse.down();
  await page.mouse.move(bounds!.x + bounds!.width * 0.72, bounds!.y + bounds!.height * 0.56, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => sceneNumber(world, 'data-angle')).not.toBe(initialAngle);

  await button(page, '放大浮岛').click();
  await expect.poll(() => sceneNumber(world, 'data-zoom')).toBeGreaterThan(initialZoom);
  await button(page, '复位视角').click();
  await expect.poll(() => sceneNumber(world, 'data-zoom')).toBe(initialZoom);
  await expect.poll(() => sceneNumber(world, 'data-angle')).toBe(initialAngle);

  const markers = world.locator('.island-marker[data-visit]');
  await expect(markers).toHaveCount(2);
  const secondMarker = markers.nth(1);
  const secondId = await secondMarker.getAttribute('data-visit');
  expect(secondId).toBeTruthy();
  await secondMarker.click();
  await expect(secondMarker).toHaveAttribute('aria-pressed', 'true');
  const protectedRow = page.locator('.visit-item[data-visit-id="' + secondId + '"]');
  const flagsBefore = await sceneNumber(world, 'data-flags');
  await protectedRow.locator('.lock-toggle').click();
  await expect(protectedRow.locator('.lock-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => sceneNumber(world, 'data-flags')).toBeGreaterThan(flagsBefore);

  const routeBefore = await world.getAttribute('data-route');
  const firstRow = page.locator('.visit-item').first();
  await firstRow.getByRole('button', { name: /下移/ }).click();
  await expect.poll(() => world.getAttribute('data-route')).not.toBe(routeBefore);

  const placeInput = page.getByLabel('手动填写地点名称');
  await placeInput.fill('手动测试站');
  await page.locator('.place-search').getByRole('button', { name: '加入', exact: true }).click();
  await expect(markers).toHaveCount(3);
  const addedRow = page.locator('.visit-item[data-visit-id]').filter({ hasText: '手动测试站' });
  page.once('dialog', (dialog) => dialog.accept());
  await addedRow.getByRole('button', { name: '删除手动测试站', exact: true }).click();
  await expect(markers).toHaveCount(2);
  await expect(protectedRow.locator('.lock-toggle')).toHaveAttribute('aria-pressed', 'true');
  expect(runtime.errors).toEqual([]);
  expect(runtime.outside).toEqual([]);
});

test('AI route preview shows ghosts without saving, then applies while retaining a protected stop', async ({ page, baseURL }, info) => {
  test.setTimeout(45_000);
  const runtime = await interceptExternal(page, baseURL);
  const world = await openHangzhouSample(page);
  const marker = world.locator('.island-marker[data-visit]').first();
  const protectedId = await marker.getAttribute('data-visit');
  expect(protectedId).toBeTruthy();
  const row = page.locator('.visit-item[data-visit-id="' + protectedId + '"]');
  await row.locator('.lock-toggle').click();
  await expect(row.locator('.lock-toggle')).toHaveAttribute('aria-pressed', 'true');
  const beforePreview = await storedTrip(page);
  await button(page,'切换光照').click();
  await button(page,'切换光照').click();
  await expect(world).toHaveAttribute('data-phase','night');

  await button(page, '对话').click();
  await button(page, '下午下雨换室内').click();
  await expect(page.locator('.proposal-review')).toBeVisible();
  await page.locator('.proposal-review h3').hover();
  await expect(marker).toHaveAttribute('data-highlight','locked');
  await expect(world.locator('[data-highlight=changed]')).toHaveCount(1);
  await expect(world.locator('.world-diff')).toContainText('变更 1 段');
  await page.mouse.move(1,1);
  await expect(marker).not.toHaveAttribute('data-highlight','locked');
  await button(page, '预览').click();
  await page.mouse.move(1,1);
  await expect(marker).toHaveAttribute('data-highlight','locked');
  await expect(world.locator('.world-diff')).toContainText('锁定 1');
  await world.screenshot({path:info.outputPath('proposal.png'), animations:'disabled'});
  await expect.poll(() => sceneNumber(world, 'data-ghosts'), { timeout: 15_000 }).toBeGreaterThan(0);
  await expect(world.locator('.world-diff')).toContainText('杭州博物馆');
  await expect(world).toHaveAttribute('data-candidates','museum');
  await expect(world).toHaveAttribute('data-phase','night');
  await expect(world).toHaveAttribute('data-models','home,Pavilion');
  expect(await storedTrip(page)).toEqual(beforePreview);

  await button(page, '确认应用').click();
  await expect(page.locator('.proposal-review')).toBeHidden();
  await expect.poll(() => sceneNumber(world, 'data-ghosts')).toBe(0);
  await expect(row.locator('.lock-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(world).toHaveAttribute('data-models','home,museum');
  await expect(world.locator('[data-highlight]')).toHaveCount(0);
  await expect(world).toHaveAttribute('data-phase','night');
  const afterApply = await storedTrip(page);
  expect(afterApply.visitDetails[protectedId!].protection.locked).toBe(true);
  expect(afterApply.revision).toBe(beforePreview.revision + 1);
  expect(runtime.errors).toEqual([]);
  expect(runtime.outside).toEqual([]);
});

test('a mobile change selection shows the added segment without committing it', async ({page,baseURL}, info) => {
  const runtime = await interceptExternal(page,baseURL);
  await page.setViewportSize({width:390,height:844});
  const world = await openHangzhouSample(page);
  const before = await storedTrip(page);
  const nav = page.getByRole('navigation',{name:'手机视图'});
  await nav.getByRole('button',{name:'对话'}).click();
  await button(page,'查顺路晚饭').click();
  await page.locator('.proposal-review .changes button').first().click();
  await expect(world).toBeVisible();
  await expect(world.locator('.world-diff')).toContainText('新增 1 段');
  await expect(world).toHaveAttribute('data-ghosts','1');
  await world.screenshot({path:info.outputPath('addition.png'), animations:'disabled'});
  expect(await storedTrip(page)).toEqual(before);
  expect(runtime).toEqual({ outside: [], errors: [] });
});

test('a hard conflict points to the affected 3D segment without creating an actionable ghost', async ({page,baseURL}, info) => {
  const runtime = await interceptExternal(page, baseURL);
  const world = await openHangzhouSample(page);
  await button(page,'编辑西湖文化广场').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('到达时间').fill('11:00');
  await dialog.getByLabel('离开时间').fill('13:00');
  await button(page,'保存').click();
  await expect(dialog).toBeHidden();
  const before = await storedTrip(page);
  await page.locator('.issue-capsule').click();
  const issue = page.locator('.issue-locator button').filter({hasText:'时间发生重叠'});
  await issue.hover();
  await expect(world.locator('.world-diff')).toContainText('冲突 1 段');
  await issue.click();
  await expect(world.locator('[data-highlight=conflict]')).toHaveCount(2);
  await button(page,'对话').click();
  await button(page,'预算收紧').click();
  const card = page.locator('.proposal-review');
  await expect(card).toContainText('硬冲突');
  const conflict = card.getByRole('button',{name:/时间发生重叠/});
  await conflict.focus();
  await expect(world.locator('.world-diff')).toContainText('冲突 1 段');
  await conflict.press('Enter');
  await page.mouse.move(1,1);
  await expect(world.locator('[data-highlight=conflict]')).toHaveCount(2);
  await expect(world).toHaveAttribute('data-ghosts','0');
  await expect(button(page,'确认应用')).toBeDisabled();
  await world.screenshot({path:info.outputPath('conflict.png'), animations:'disabled'});
  expect(await storedTrip(page)).toEqual(before);
  await button(page,'保留原安排').click();
  await expect(world.locator('[data-highlight]')).toHaveCount(0);
  expect(runtime.errors).toEqual([]);
  expect(runtime.outside).toEqual([]);
});

test('mesh hit tests, saved lens, day camera and time lighting', async ({page,baseURL}) => {
  test.setTimeout(45000);
  const runtime=await interceptExternal(page,baseURL);
  const world=await openHangzhouSample(page);
  const canvas=world.locator('canvas');
  await expect(world).toHaveAttribute('data-phase','day');
  const second=world.locator('[data-visit]').nth(1);
  await expect(second).toBeVisible();
  await page.waitForTimeout(750);
  const markerBox=(await second.boundingBox())!;
  // Click the pavilion under its pin, not the HTML pin itself.
  const px=markerBox.x+markerBox.width/2, py=markerBox.y+markerBox.height+42;
  expect(await page.evaluate(([x,y])=>document.elementFromPoint(x,y)?.tagName,[px,py])).toBe('CANVAS');
  await page.mouse.click(px,py);
  await expect(second).toHaveAttribute('aria-pressed','true');
  await page.locator('.island-caption').click();
  await page.getByLabel('到达时间').fill('17:30');
  await page.getByLabel('离开时间').fill('19:30');
  await button(page,'保存').click();
  await expect(world).toHaveAttribute('data-phase','sunset');
  await button(page,'放大浮岛').click();
  await expect.poll(()=>sceneNumber(world,'data-zoom')).toBeGreaterThan(1);
  const zoom=await sceneNumber(world,'data-zoom');
  await page.reload();
  await expect(world).toBeVisible({timeout:20000});
  await expect.poll(()=>sceneNumber(world,'data-zoom')).toBe(zoom);
  const angle=await sceneNumber(world,'data-angle');
  const originalSize=await canvas.boundingBox();
  await page.locator('.day-tab').nth(1).click();
  await expect.poll(()=>sceneNumber(world,'data-angle')).toBeLessThan(angle-.5);
  await expect(world).toHaveAttribute('data-zoom','1.000');
  await page.locator('.day-tab').first().click();
  await expect.poll(()=>sceneNumber(world,'data-zoom')).toBe(zoom);
  expect((await canvas.boundingBox())!.width).toBe(originalSize!.width);
  await expect(page.locator('.world-fallback')).toHaveCount(0);
  expect(runtime.errors).toEqual([]);
  expect(runtime.outside).toEqual([]);
});

test('sustained slow rendering allows manual recovery without losing the itinerary', async ({page,baseURL}) => {
  const { outside, errors } = await interceptExternal(page, baseURL);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const world = await openHangzhouSample(page);
  const route = await world.getAttribute('data-route');
  // Demand rendering can skip idle RAF callbacks. Drag the camera to request
  // actual frames under load, as in bench-island, and verify that it moved.
  const canvas = world.locator('canvas');
  await canvas.scrollIntoViewIfNeeded();
  const bounds = (await canvas.boundingBox())!;
  const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  try {
    const angles = await canvas.evaluate(async (surface, {x,y}) => {
      const node = surface.closest<HTMLElement>('.lake-world')!;
      const angles = new Set<string>();
      // Software-GL CI runners may already be degraded before the loop, and frames >=0.5s jump straight
      // to 'basic' per lowerQuality(). Drive at least 3 camera samples, stopping at any economy tier.
      for (let i = 0; i < 40 && (i < 3 || node.dataset.quality === 'full'); i++) {
        await new Promise(requestAnimationFrame);
        surface.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse', pointerId: 1, buttons: 1,
          bubbles: true, clientX: x + Math.sin(i * .13) * 120, clientY: y }));
        const end = performance.now() + 65;
        while (performance.now() < end) { /* sustained work */ }
        angles.add(node.dataset.angle!);
      }
      return angles.size;
    }, {x,y});
    expect(angles).toBeGreaterThan(1);
  } finally {
    await page.mouse.up();
  }
  await expect(world).toHaveAttribute('data-quality',/^(compact|basic)$/);
  await world.getByRole('button', {name:/恢复完整画质/}).click();
  await expect(world).toHaveAttribute('data-quality','full');
  await expect(world).toHaveAttribute('data-route',route!);
  await world.getByRole('button', {name:'恢复自动画质'}).click();
  await expect(world.locator('canvas')).toBeVisible();
  await expect(world.getByRole('button', {name:'恢复自动画质'})).toHaveCount(0);
  expect({ outside, errors }).toEqual({ outside: [], errors: [] });
});

test('two extreme stalls simplify effects and retain the live canvas, markers and manual quality control', async ({page,baseURL}) => {
  const runtime = await interceptExternal(page,baseURL);
  const world = await openHangzhouSample(page);
  await world.scrollIntoViewIfNeeded();
  const before = await storedTrip(page);
  await world.evaluate(async node => {
    for (let frame = 0; frame < 8 && node.getAttribute('data-quality') !== 'basic'; frame++) {
      await new Promise(requestAnimationFrame);
      const until = performance.now() + 525;
      while (performance.now() < until) { /* reproduce a sustained renderer stall */ }
    }
  });
  await expect(world).toHaveAttribute('data-quality', 'basic');
  await expect(world.locator('canvas')).toBeVisible();
  await world.locator('.island-marker[data-visit]').nth(1).click();
  await expect(page.locator('.island-caption')).toContainText('西湖文化广场');
  await world.getByRole('button', { name: /恢复完整画质/ }).click();
  await expect(world).toHaveAttribute('data-quality','full');
  expect(await storedTrip(page)).toEqual(before);
  expect(runtime).toEqual({ outside: [], errors: [] });
});

test('loss of WebGL support falls back to a usable 2D itinerary',async({page,baseURL})=>{
  const runtime=await interceptExternal(page,baseURL);
  await page.addInitScript(()=>{
    const original=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(this:HTMLCanvasElement, type:string,...args:unknown[]) {
      return type==='webgl2' ? null : Reflect.apply(original,this,[type,...args]);
    } as typeof original;
  });
  await page.goto('./');
  await button(page,'查看合成示例').click();
  await expect(page.locator('.island-stage')).toContainText('平面示意');
  await page.locator('.island-marker').nth(1).click();
  await expect(page.locator('.island-caption')).toContainText('西湖文化广场');
  await page.locator('.lock-toggle').first().click();
  await expect(page.locator('.lock-toggle').first()).toHaveAttribute('aria-pressed','true');
  expect(runtime.errors).toEqual([]);
});

test('a direct hit on the pagoda adds one real stop and never duplicates the landmark',async({page,baseURL})=>{
  test.setTimeout(45000);
  const runtime=await interceptExternal(page,baseURL);
  const world=await openHangzhouSample(page);
  const before=await storedTrip(page);
  await page.waitForTimeout(900);
  const canvas=world.locator('canvas');
  const box=(await canvas.boundingBox())!;
  await canvas.click({position:{x:box.width*.70,y:box.height*.29}});
  await world.getByRole('button',{name:'雷峰塔 · 加入当天'}).click();
  await expect(world).toHaveAttribute('data-models','home,Pavilion,Leifeng');
  await expect(page.locator('.island-caption')).toContainText('雷峰塔');
  const after=await storedTrip(page);
  expect(after.revision).toBe(before.revision+1);
  expect(after.core.days[0].visitIds.length).toBe(3);
  await button(page,'撤销上一项修改').click();
  await expect(world).toHaveAttribute('data-models','home,Pavilion');
  expect(runtime.errors).toEqual([]);
});

test('mobile Chrome profile supports touch rotation, pinch and tap on a projected stop',async({browser,baseURL})=>{
  test.setTimeout(45000);
  const page=await browser.newPage({baseURL,viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:3});
  try {
    const runtime=await interceptExternal(page,baseURL);
    const world=await openHangzhouSample(page);
    const cdp=await page.context().newCDPSession(page);
    await page.waitForTimeout(950);
    const box=(await world.locator('canvas').boundingBox())!;
    const x=box.x+box.width/2, y=box.y+box.height/2;
    const send=(type:'touchStart'|'touchMove'|'touchEnd',positions:number[])=>
      cdp.send('Input.dispatchTouchEvent',{type,touchPoints:positions.map((dx,id)=>({id,x:x+dx,y}))});
    const angle=await sceneNumber(world,'data-angle');
    await send('touchStart',[0]);
    for(const dx of [12,28,45,62]) await send('touchMove',[dx]);
    await send('touchEnd',[]);
    await expect.poll(()=>sceneNumber(world,'data-angle')).not.toBe(angle);
    await send('touchStart',[-25,25]);
    for(const dx of [33,42,50]) await send('touchMove',[-dx,dx]);
    await send('touchEnd',[]);
    await expect.poll(()=>sceneNumber(world,'data-zoom')).toBeGreaterThan(1.1);
    await button(page,'复位视角').tap();
    await expect.poll(()=>sceneNumber(world,'data-zoom')).toBe(1);
    await world.locator('[data-visit]').nth(1).tap();
    await expect(page.locator('.island-caption')).toContainText('西湖文化广场');
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    expect(runtime.errors).toEqual([]);
    expect(runtime.outside).toEqual([]);
  } finally { await page.close(); }
});
