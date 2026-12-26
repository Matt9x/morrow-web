import { expect, test, type Page } from '@playwright/test';
import { wupengPose } from '../../../apps/web/src/island3d/suzhou';

const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
const town=(page:Page)=>page.locator('.lake-world[data-city=suzhou][data-state=ready]');
test.beforeEach(async({page,baseURL})=>{
  const origin=new URL(baseURL!).origin;
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
});

test('Suzhou opens its own kit, previews six cities and preserves the saved trip',async({page})=>{
  test.setTimeout(60000);
  const kits:string[]=[],chunks:string[]=[],errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',r=>{
    if(r.url().endsWith('.glb')) kits.push(r.url());
    const chunk = /\/island-([a-z]+)-[\w-]+\.js$/.exec(r.url());
    if (chunk) chunks.push(chunk[1]!);
  });
  await page.goto('./?city=suzhou');
  await expect(town(page)).toBeVisible({timeout:15000});
  expect(kits).toHaveLength(1);
  expect(kits[0]).toContain('suzhou');
  expect(chunks).toEqual(['suzhou']);
  const requested = new Set(['suzhou']);
  for(const [id,name] of [['hangzhou','杭州'],['shanghai','上海'],['chongqing','重庆'],['guangzhou','广州'],['chengdu','成都'],['suzhou','苏州']]){
    await button(page,name).click();
    await expect(page.locator('.cover-world[data-city='+id+'][data-state=ready]')).toBeVisible({timeout:15000});
    requested.add(id);
    expect(chunks).toEqual([...requested]);
    expect(kits.map(url => new URL(url).pathname.split('/').pop()!.split('-')[0])).toEqual([...requested]);
  }
  await button(page,'打开苏州示例行程').click();
  await expect(page.locator('h1')).toHaveText('苏州行程');
  await expect(town(page)).toHaveAttribute('data-models','GardenCourt,Pingjiang');
  await expect(button(page,'平江河环境声')).toBeVisible();
  await page.locator('.day-tab').nth(1).click();
  await expect(town(page)).toHaveAttribute('data-models','Yunyan,Quay');
  await page.locator('.day-tab').nth(2).click();
  await expect(town(page)).toHaveAttribute('data-models','Grove,MoonBridge');
  await page.locator('.trip-switch-button').click();
  await expect(page.locator('.trip-menu time')).toHaveCount(1);
  await page.getByRole('menuitem',{name:'成都浮岛示例'}).click();
  await expect(page.locator('h1')).toHaveText('成都行程');
  await page.goto('./?city=suzhou');
  await button(page,'查看合成示例').click();
  await page.locator('.trip-switch-button').click();
  await expect(page.locator('.trip-menu time')).toHaveCount(2);
  await page.reload();
  await expect(town(page)).toHaveAttribute('data-models','GardenCourt,Pingjiang',{timeout:15000});
  expect(errors).toEqual([]);
});

test('the boat targets the quay and the stone bridge supports add, undo and a night preview',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto('./?city=suzhou');
  await button(page,'打开苏州示例行程').click();
  const world=town(page);
  await expect(world).toHaveAttribute('data-models','GardenCourt,Pingjiang',{timeout:15000});
  const canvas=world.locator('canvas');
  const box=(await canvas.boundingBox())!;
  const unit=Math.min(box.width/11.2,box.height/9.59);
  const hit=(u:number,v:number)=>canvas.click({position:{x:box.width/2+u*unit,y:box.height/2+v*unit}});
  const a=Number(await world.getAttribute('data-angle'));
  const p=wupengPose(0);
  const u=p.x*Math.cos(a)-(p.z-.03)*Math.sin(a);
  const depth=p.x*Math.sin(a)+(p.z-.03)*Math.cos(a);
  const v=depth*Math.cos(1.006)-(p.y+.345-1.05)*Math.sin(1.006);
  await hit(u,v);
  await button(page,'平江河乌篷船 · 加入当天').click();
  await expect(world).toHaveAttribute('data-models','GardenCourt,Pingjiang,Quay');
  await world.locator('[data-visit]').first().click();
  await hit(u,v);
  await expect(page.locator('.island-caption')).toContainText('乌篷船');
  await expect(world.locator('[data-visit]')).toHaveCount(3);
  await button(page,'撤销上一项修改').click();
  await expect(world).toHaveAttribute('data-models','GardenCourt,Pingjiang');
  await hit(.024,-.343);
  await button(page,'平江河石拱桥 · 加入当天').click();
  await expect(world).toHaveAttribute('data-models','GardenCourt,Pingjiang,MoonBridge');
  await button(page,'撤销上一项修改').click();
  await expect(world).toHaveAttribute('data-models','GardenCourt,Pingjiang');
  await button(page,'切换光照').click();
  await button(page,'切换光照').click();
  await button(page,'对话').click();
  await button(page,'下午下雨换室内').click();
  await button(page,'预览').click();
  await expect(world.locator('.world-diff')).toContainText('苏州博物馆');
  await expect(world).toHaveAttribute('data-phase','night');
  await expect(world).toHaveAttribute('data-candidates','SilkHall');
  await button(page,'确认应用').click();
  await expect(world).toHaveAttribute('data-models','GardenCourt,SilkHall');
});

test('six covers fit small screens and the Suzhou fallback can still select a stop',async({page})=>{
  const assets: string[] = [];
  page.on('request', request => {
    if (/\.glb$|\/island-[a-z]+-[\w-]+\.js$/.test(request.url())) assets.push(request.url());
  });
  await page.addInitScript(()=>{
    const get=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(this:HTMLCanvasElement,type:string,...args:unknown[]){
      return type==='webgl2'?null:Reflect.apply(get,this,[type,...args]);
    } as typeof get;
  });
  await page.goto('./?city=suzhou');
  await button(page,'苏州').waitFor();
  await page.evaluate(()=>document.fonts.ready);
  for(const width of [1171,1024,931,768,546,421,414,390,375,360,320]){
    await page.setViewportSize({width,height:812});
    const picker=(await page.locator('.city-picker').boundingBox())!;
    const badge=(await page.locator('.cover-board').boundingBox())!;
    expect(picker.x+picker.width,'picker right edge at '+width).toBeLessThan(badge.x);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await button(page,'打开苏州示例行程').click();
  await expect(page.locator('.island-art')).toHaveCSS('background-image',/suzhou.*webp/);
  await page.locator('.island-marker').nth(1).click();
  await expect(page.locator('.island-caption')).toContainText('平江路');
  expect(assets).toEqual([]);
});
