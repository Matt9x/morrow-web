import { expect, test, type Page } from '@playwright/test';

const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
const port=(page:Page)=>page.locator('.lake-world[data-city=shanghai][data-state=ready]');

test.beforeEach(async({page,baseURL})=>{
  const origin=new URL(baseURL!).origin;
  await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
});

test('switch previews, load only the active kit, then open and revisit both trips', async({page})=>{
  test.setTimeout(45_000);
  const requests:string[]=[];
  const errors:string[]=[];
  page.on('request',req=>{if(req.url().endsWith('.glb')) requests.push(req.url());});
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto('./?city=shanghai');
  await expect(port(page)).toBeVisible({timeout:15000});
  expect(requests).toHaveLength(1);
  expect(requests[0]).toContain('shanghai');
  await button(page,'杭州').click();
  await expect(page.locator('[data-city=hangzhou][data-state=ready]')).toBeVisible({timeout:15000});
  await button(page,'上海').click();
  await expect(port(page)).toBeVisible();
  await button(page,'查看合成示例').click();
  await expect(page.locator('h1')).toHaveText('上海行程');
  await expect(port(page)).toHaveAttribute('data-models','Bund,Gallery');
  await page.locator('.trip-switch-button').click();
  await expect(page.locator('.trip-menu time')).toHaveCount(1);
  await page.getByRole('menuitem',{name:'杭州浮岛示例'}).click();
  await expect(page.locator('.island-stage [data-city=hangzhou]')).toHaveAttribute('data-models','home,Pavilion');
  await page.locator('.trip-switch-button').click();
  await page.getByRole('menuitem',{name:/上海.*\d{4}-\d{2}-\d{2}/}).click();
  await expect(port(page)).toHaveAttribute('data-models','Bund,Gallery');
  await page.locator('.day-tab').nth(1).click();
  await expect(port(page)).toHaveAttribute('data-models','Park,Skyline');
  await page.goto('./?city=hangzhou');
  await expect(page.locator('.cover-world[data-city=hangzhou]')).toBeVisible();
  await button(page,'返回行程').click();
  await expect(port(page)).toBeVisible();
  await page.goto('./?city=shanghai');
  await button(page,'打开上海示例行程').click();
  await page.locator('.trip-switch-button').click();
  await expect(page.locator('.trip-menu time')).toHaveCount(2);
  await page.reload();
  await expect(port(page)).toHaveAttribute('data-models','Bund,Gallery');
  expect(errors).toEqual([]);
});

test('hit the Pearl and the ferry, add and undo real stops, keep the light during a local preview',async({page})=>{
  test.setTimeout(45_000);
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto('./');
  await button(page,'上海').click();
  await button(page,'打开上海示例行程').click();
  const world=port(page);
  await expect(world).toHaveAttribute('data-models','Bund,Gallery',{timeout:15000});
  await expect(button(page,'黄浦江环境声')).toBeVisible();
  const canvas=world.locator('canvas');
  const box=(await canvas.boundingBox())!;
  const scale=Math.min(box.width/11.2,box.height/9.59);
  const clickAt=(x:number,y:number)=>canvas.click({position:{x:box.width/2+x*scale,y:box.height/2+y*scale}});
  await clickAt(-1.58,-2.48);
  await button(page,'东方明珠 · 加入当天').click();
  await expect(world).toHaveAttribute('data-models','Bund,Gallery,Pearl');
  await expect(page.locator('.island-caption')).toContainText('东方明珠');
  await button(page,'撤销上一项修改').click();
  await expect(world).toHaveAttribute('data-models','Bund,Gallery');
  await clickAt(-1.10,1.02);
  await button(page,'黄浦江轮渡 · 加入当天').click();
  await expect(world).toHaveAttribute('data-models','Bund,Gallery,Pier');
  await button(page,'撤销上一项修改').click();
  await expect(world).toHaveAttribute('data-models','Bund,Gallery');
  await button(page,'切换光照').click();
  await expect(world).toHaveAttribute('data-phase','sunset');
  await button(page,'切换光照').click();
  await expect(world).toHaveAttribute('data-phase','night');
  await button(page,'对话').click();
  await button(page,'下午下雨换室内').click();
  await button(page,'预览').click();
  await expect(world).toHaveAttribute('data-candidates','Gallery');
  await expect(world.locator('.world-diff')).toContainText('上海博物馆');
  await expect(world).toHaveAttribute('data-phase','night');
  await button(page,'确认应用').click();
  await expect(world).toHaveAttribute('data-ghosts','0');
  await expect(page.locator('.visit-list')).toContainText('上海博物馆');
});

test('the Shanghai poster and itinerary work on a narrow viewport without WebGL',async({page})=>{
  await page.setViewportSize({width:375,height:812});
  await page.addInitScript(()=>{
    const original=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(this:HTMLCanvasElement,type:string,...args:unknown[]){
      return type==='webgl2'?null:Reflect.apply(original,this,[type,...args]);
    } as typeof original;
  });
  await page.goto('./?city=shanghai');
  await button(page,'打开上海示例行程').click();
  await expect(page.locator('.island-stage')).toContainText('平面示意');
  await expect(page.locator('.island-art')).toHaveCSS('background-image',/shanghai.*webp/);
  await page.locator('.island-marker').nth(1).click();
  await expect(page.locator('.island-caption')).toContainText('人民广场');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
