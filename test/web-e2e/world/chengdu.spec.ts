import { test, expect, type Page } from '@playwright/test';

const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
const garden=(page:Page)=>page.locator('.lake-world[data-city=chengdu][data-state=ready]');

test.beforeEach(async({page,baseURL})=>{
  const origin=new URL(baseURL!).origin;
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
});

test('the five covers open the right kit and Chengdu uses the existing local sample',async({page})=>{
  test.setTimeout(50000);
  const kits:string[]=[],errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',r=>{if(r.url().endsWith('.glb')) kits.push(r.url());});
  await page.goto('./?city=chengdu');
  await expect(garden(page)).toBeVisible({timeout:15000});
  expect(kits).toHaveLength(1);
  expect(kits[0]).toContain('chengdu');
  for(const [id,name] of [['hangzhou','杭州'],['shanghai','上海'],['chongqing','重庆'],['guangzhou','广州'],['chengdu','成都']]){
    await button(page,name).click();
    await expect(page.locator('.cover-world[data-city='+id+'][data-state=ready]')).toBeVisible({timeout:15000});
  }
  await button(page,'打开成都示例行程').click();
  await expect(page.locator('h1')).toHaveText('成都行程');
  await expect(garden(page)).toHaveAttribute('data-models','Lanes,Teahouse');
  await expect(button(page,'锦江环境声')).toBeVisible();
  await page.locator('.day-tab').nth(1).click();
  await expect(garden(page)).toHaveAttribute('data-models','Hall,House');
  await page.locator('.trip-switch-button').click();
  await expect(page.locator('.trip-menu time')).toHaveCount(1);
  await page.getByRole('menuitem',{name:'广州浮岛示例'}).click();
  await expect(page.locator('h1')).toHaveText('广州行程');
  await page.goto('./?city=chengdu');
  await button(page,'查看合成示例').click();
  await page.locator('.trip-switch-button').click();
  await expect(page.locator('.trip-menu time')).toHaveCount(2);
  await page.reload();
  await expect(garden(page)).toHaveAttribute('data-models','Lanes,Teahouse',{timeout:15000});
  expect(errors).toEqual([]);
});

test('hit the panda and the steaming bowl, select the same stop again and keep the night preview',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto('./?city=chengdu');
  await button(page,'打开成都示例行程').click();
  const world=garden(page);
  await expect(world).toHaveAttribute('data-models','Lanes,Teahouse',{timeout:15000});
  const canvas=world.locator('canvas');
  const box=(await canvas.boundingBox())!;
  const unit=Math.min(box.width/11.2,box.height/9.59);
  const hit=(u:number,v:number)=>canvas.click({position:{x:box.width/2+u*unit,y:box.height/2+v*unit}});
  await hit(-1.26,-2.45);
  await button(page,'成都大熊猫繁育研究基地 · 加入当天').click();
  await expect(world).toHaveAttribute('data-models','Lanes,Teahouse,Panda');
  await world.locator('[data-visit]').first().click();
  await hit(-1.26,-2.45);
  await expect(page.locator('.island-caption')).toContainText('大熊猫');
  await expect(world.locator('[data-visit]')).toHaveCount(3);
  await button(page,'撤销上一项修改').click();
  await expect(world).toHaveAttribute('data-models','Lanes,Teahouse');
  await hit(1.633,1.23);
  await button(page,'坝坝茶 · 盖碗茶 · 加入当天').click();
  await expect(world).toHaveAttribute('data-models','Lanes,Teahouse,Gaiwan');
  await button(page,'撤销上一项修改').click();
  await expect(world).toHaveAttribute('data-models','Lanes,Teahouse');
  await button(page,'切换光照').click();
  await button(page,'切换光照').click();
  await button(page,'对话').click();
  await button(page,'下午下雨换室内').click();
  await button(page,'预览').click();
  await expect(world.locator('.world-diff')).toContainText('成都博物馆');
  await expect(world).toHaveAttribute('data-phase','night');
  await expect(world).toHaveAttribute('data-candidates','Hall');
  await button(page,'确认应用').click();
  await expect(world).toHaveAttribute('data-models','Lanes,Hall');
});

test('five choices fit the cover at small widths and the no-WebGL poster remains interactive',async({page})=>{
  await page.addInitScript(()=>{
    const get=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(this:HTMLCanvasElement,type:string,...args:unknown[]){
      return type==='webgl2'?null:Reflect.apply(get,this,[type,...args]);
    } as typeof get;
  });
  await page.goto('./?city=chengdu');
  await button(page,'成都').waitFor();
  await page.evaluate(()=>document.fonts.ready);
  for(const width of [1024,768,421,414,390,375,360,320]){
    await page.setViewportSize({width,height:812});
    const picker=(await page.locator('.city-picker').boundingBox())!;
    const board=(await page.locator('.cover-board').boundingBox())!;
    expect(picker.x+picker.width,'picker right edge at '+width).toBeLessThan(board.x);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await button(page,'打开成都示例行程').click();
  await expect(page.locator('.island-art')).toHaveCSS('background-image',/chengdu.*webp/);
  await page.locator('.island-marker').nth(1).click();
  await expect(page.locator('.island-caption')).toContainText('人民公园');
});
