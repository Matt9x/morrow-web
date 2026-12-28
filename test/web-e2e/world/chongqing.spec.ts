import { expect, test, type Page } from '@playwright/test';
import { cabinPose, trainPose } from '../../../apps/web/src/island3d/transit';

const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
const city=(page:Page)=>page.locator('.lake-world[data-city=chongqing][data-state=ready]');

test.beforeEach(async({page,baseURL})=>{
  const origin=new URL(baseURL!).origin;
  await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
});

test('open Chongqing without the other kits and switch between all three local samples',async({page})=>{
  test.setTimeout(50000);
  const models:string[]=[],errors:string[]=[];
  page.on('request',r=>{if(r.url().endsWith('.glb')) models.push(r.url());});
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto('./?city=chongqing');
  await expect(city(page)).toBeVisible({timeout:15000});
  expect(models).toHaveLength(1);
  expect(models[0]).toContain('chongqing');
  await expect(button(page,'重庆')).toHaveAttribute('aria-pressed','true');
  await button(page,'打开重庆示例行程').click();
  await expect(page.locator('h1')).toHaveText('重庆行程');
  const world=city(page);
  await expect(world).toHaveAttribute('data-models','Hongya,Pylon');
  await expect(button(page,'长江环境声')).toBeVisible();
  await page.locator('.day-tab').nth(1).click();
  await expect(world).toHaveAttribute('data-models','Liziba,Monument');
  await page.locator('.day-tab').nth(2).click();
  await expect(world).toHaveAttribute('data-models','Qiansimen,Garden');
  for(const name of ['上海','杭州']){
    await page.locator('.trip-switch-button').click();
    await page.getByRole('menuitem',{name:name+'浮岛示例'}).click();
    await expect(page.locator('h1')).toHaveText(name+'行程');
    await expect(page.locator('.island-stage [data-state=ready]')).toBeVisible({timeout:15000});
  }
  await page.locator('.trip-switch-button').click();
  await expect(page.locator('.trip-menu time')).toHaveCount(3);
  await page.getByRole('menuitem',{name:/重庆.*\d{4}-\d{2}-\d{2}/}).click();
  await expect(world).toHaveAttribute('data-models','Hongya,Pylon');
  await page.reload();
  await expect(world).toHaveAttribute('data-models','Hongya,Pylon',{timeout:15000});
  expect(errors).toEqual([]);
});

test('a cabin selects its existing stop and the train adds a single undoable station',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto('./');
  await button(page,'重庆').click();
  await button(page,'查看合成示例').click();
  const world=city(page);
  await expect(world).toBeVisible({timeout:15000});
  const canvas=world.locator('canvas');
  const box=(await canvas.boundingBox())!;
  const scale=Math.min(box.width/11.2,box.height/9.59);
  const angle=Number(await world.getAttribute('data-angle'));
  const click=(p:{x:number;y:number;z:number},offset:number)=>{
    const u=p.x*Math.cos(angle)-(p.z-.03)*Math.sin(angle);
    const depth=p.x*Math.sin(angle)+(p.z-.03)*Math.cos(angle);
    const v=depth*Math.cos(1.01)-(p.y+offset-1.05)*Math.sin(1.01);
    return canvas.click({position:{x:box.width/2+scale*u,y:box.height/2+scale*v}});
  };
  await click(cabinPose(0,1),-.51);
  await expect(page.locator('.island-caption')).toContainText('长江索道');
  await expect(world.locator('[data-visit]')).toHaveCount(2);
  await click(trainPose(0),.215);
  await button(page,'李子坝轻轨站 · 加入当天').click();
  await expect(world).toHaveAttribute('data-models','Hongya,Pylon,Liziba');
  await expect(page.locator('.island-caption')).toContainText('李子坝轻轨站');
  await button(page,'撤销上一项修改').click();
  await expect(world).toHaveAttribute('data-models','Hongya,Pylon');
  await button(page,'切换光照').click();
  await button(page,'切换光照').click();
  await expect(world).toHaveAttribute('data-phase','night');
  await button(page,'对话').click();
  await button(page,'下午下雨换室内').click();
  await button(page,'预览').click();
  await expect(world.locator('.world-diff')).toContainText('重庆博物馆');
  await expect(world).toHaveAttribute('data-phase','night');
  await button(page,'确认应用').click();
  await expect(world).toHaveAttribute('data-models','Hongya,Lodge');
});

test('the three-way switch fits a small screen and Chongqing keeps its own flat fallback',async({page})=>{
  await page.setViewportSize({width:360,height:800});
  await page.addInitScript(()=>{
    const get=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(this:HTMLCanvasElement,type:string,...args:unknown[]){
      return type==='webgl2'?null:Reflect.apply(get,this,[type,...args]);
    } as typeof get;
  });
  await page.goto('./');
  await button(page,'重庆').click();
  const picker=(await page.locator('.city-picker').boundingBox())!;
  const entry=(await page.locator('.cover-board').boundingBox())!;
  expect(picker.x+picker.width).toBeLessThan(entry.x);
  await button(page,'打开重庆示例行程').click();
  await expect(page.locator('.island-art')).toHaveCSS('background-image',/chongqing.*webp/);
  await page.locator('.island-marker').nth(1).click();
  await expect(page.locator('.island-caption')).toContainText('长江索道');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});
