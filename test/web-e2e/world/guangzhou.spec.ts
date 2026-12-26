import { expect,test,type Page } from '@playwright/test';
import { tramPose } from '../../../apps/web/src/island3d/guangzhou';

const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
const live=(page:Page)=>page.locator('.lake-world[data-city=guangzhou][data-state=ready]');

test.beforeEach(async({page,baseURL})=>{
  const origin=new URL(baseURL!).origin;
  await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
});

test('loads just Guangzhou, switches all four covers and reopens the saved itinerary',async({page})=>{
  test.setTimeout(50000);
  const models:string[]=[],errors:string[]=[];
  page.on('request',r=>{if(r.url().endsWith('.glb')) models.push(r.url());});
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto('./?city=guangzhou');
  await expect(live(page)).toBeVisible({timeout:15000});
  expect(models).toHaveLength(1);
  expect(models[0]).toContain('guangzhou');
  for(const [id,name] of [['shanghai','上海'],['chongqing','重庆'],['hangzhou','杭州'],['guangzhou','广州']]){
    await button(page,name).click();
    await expect(page.locator('.cover-world[data-city='+id+'][data-state=ready]')).toBeVisible({timeout:15000});
  }
  await button(page,'打开广州示例行程').click();
  await expect(page.locator('h1')).toHaveText('广州行程');
  await expect(live(page)).toHaveAttribute('data-models','Canton,Arcade');
  await expect(button(page,'珠江环境声')).toBeVisible();
  await page.locator('.day-tab').nth(1).click();
  await expect(live(page)).toHaveAttribute('data-models','TramStop,Haixin');
  await page.locator('.day-tab').nth(2).click();
  await expect(live(page)).toHaveAttribute('data-models','Museum,Banyan');
  await page.locator('.trip-switch-button').click();
  await expect(page.locator('.trip-menu time')).toHaveCount(1);
  await page.getByRole('menuitem',{name:'重庆浮岛示例'}).click();
  await expect(page.locator('h1')).toHaveText('重庆行程');
  await page.locator('.trip-switch-button').click();
  await page.getByRole('menuitem',{name:/广州.*\d{4}-\d{2}-\d{2}/}).click();
  await expect(live(page)).toHaveAttribute('data-models','Canton,Arcade');
  await page.reload();
  await expect(live(page)).toHaveAttribute('data-models','Canton,Arcade',{timeout:15000});
  expect(errors).toEqual([]);
});

test('tapping the tram adds or selects one stop and a night preview leaves the tower intact',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto('./?city=guangzhou');
  await button(page,'查看合成示例').click();
  const world=live(page);
  await expect(world).toHaveAttribute('data-models','Canton,Arcade',{timeout:15000});
  const canvas=world.locator('canvas');
  const box=(await canvas.boundingBox())!;
  const scale=Math.min(box.width/11.2,box.height/9.59);
  const angle=Number(await world.getAttribute('data-angle'));
  const p=tramPose(0);
  const u=p.x*Math.cos(angle)-(p.z-.03)*Math.sin(angle);
  const depth=p.x*Math.sin(angle)+(p.z-.03)*Math.cos(angle);
  const v=depth*Math.cos(.936)-(p.y+.332-.985)*Math.sin(.936);
  const tap=()=>canvas.click({position:{x:box.width/2+u*scale,y:box.height/2+v*scale}});
  await tap();
  await button(page,'海珠有轨电车 · 加入当天').click();
  await expect(world).toHaveAttribute('data-models','Canton,Arcade,TramStop');
  await world.locator('[data-visit]').first().click();
  await tap();
  await expect(page.locator('.island-caption')).toContainText('海珠有轨电车');
  await expect(world.locator('[data-visit]')).toHaveCount(3);
  await button(page,'撤销上一项修改').click();
  await expect(world).toHaveAttribute('data-models','Canton,Arcade');
  await button(page,'切换光照').click();
  await button(page,'切换光照').click();
  await expect(world).toHaveAttribute('data-phase','night');
  await button(page,'对话').click();
  await button(page,'下午下雨换室内').click();
  await button(page,'预览').click();
  await expect(world.locator('.world-diff')).toContainText('广州博物馆');
  await expect(world).toHaveAttribute('data-phase','night');
  await expect(world).toHaveAttribute('data-models','Canton,Arcade');
  await button(page,'确认应用').click();
  await expect(world).toHaveAttribute('data-models','Canton,Museum');
});

test('keeps four cities and the sample controls apart on small screens without WebGL',async({page})=>{
  await page.addInitScript(()=>{
    const get=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(this:HTMLCanvasElement,type:string,...args:unknown[]){
      return type==='webgl2'?null:Reflect.apply(get,this,[type,...args]);
    } as typeof get;
  });
  await page.goto('./?city=guangzhou');
  await button(page,'广州').waitFor();
  await page.evaluate(()=>document.fonts.ready);
  for (const width of [768,414,390,375,360,320]){
    await page.setViewportSize({width,height:812});
    const picker=(await page.locator('.city-picker').boundingBox())!;
    const entry=(await page.locator('.cover-board').boundingBox())!;
    expect(picker.x+picker.width,'picker right edge at '+width).toBeLessThan(entry.x);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await button(page,'打开广州示例行程').click();
  await expect(page.locator('.island-art')).toHaveCSS('background-image',/guangzhou.*webp/);
  await page.locator('.island-marker').nth(1).click();
  await expect(page.locator('.island-caption')).toContainText('西关骑楼');
});
