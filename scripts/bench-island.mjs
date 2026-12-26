// Run after pnpm web:build:demo. An isolated browser profile and synthetic itinerary only.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { strict as assert } from 'node:assert';

const base = 'http://127.0.0.1:4195/morrow-web/';
const port = new URL(base).port;
const output = resolve('.cache/lake-metrics');
await mkdir(output,{recursive:true});
const demo = spawn(process.execPath,['scripts/serve-demo.mjs'],{
  env:{...process.env, MORROW_DEMO_PORT:port},windowsHide:true,stdio:['ignore','pipe','inherit'],
});
const opened = await Promise.race([once(demo.stdout,'data').then(([chunk])=>String(chunk)),once(demo,'exit').then(()=>null)]);
assert(opened?.includes(base),'Isolated demo server failed to start');

const results=[];
try {
 for (const [name,width,height,dpr,cpu,software] of [
   ['desktop',1360,900,1,1,false],['mobile-viewport',390,844,3,4,false],['software',1360,900,1,1,true],
 ]) {
  const browser=await chromium.launch({channel:'chrome',headless:true,args:software?['--use-angle=swiftshader']:[]});
  try {
    const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:dpr,hasTouch:width<768,isMobile:width<768});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.name));
    page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text().slice(0,150))});
    await page.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort());
    const cdp=await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate',{rate:cpu});
    // Sample actual WebGL submissions, grouped by the frame's animation clock, not just RAF callbacks.
    await page.addInitScript(()=>{
      const proto=WebGL2RenderingContext.prototype;
      for (const method of ['drawElements','drawArrays']) {
        const draw=proto[method];
        proto[method]=function(...args){
          if(this.canvas===window.probeCanvas && window.samples) {
            const time=document.timeline.currentTime;
            let last=window.samples.at(-1);
            if (!last || last.time!==time) {
              last={time,calls:0,triangles:0};
              window.samples.push(last);
            }
            last.calls++;
            if(args[0]===this.TRIANGLES)last.triangles+=(method==='drawElements'?args[1]:args[2])/3;
          }
          return draw.apply(this,args);
        };
      }
    });
    await page.goto(base);
    await page.getByRole('button',{name:'查看合成示例',exact:true}).click();
    const world=page.locator('.island-stage .lake-world[data-state=ready]');
    await world.waitFor({timeout:30000});
    await world.scrollIntoViewIfNeeded();
    const canvas=world.locator('canvas');
    await page.waitForTimeout(2700);
    const gpu=await canvas.evaluate(c=>{
      window.probeCanvas=c;
      const gl=c.getContext('webgl2');
      const ext=gl.getExtension('WEBGL_debug_renderer_info');
      return {quality:c.closest('.lake-world').dataset.quality,device:ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
        buffer:[gl.drawingBufferWidth,gl.drawingBufferHeight]};
    });
    await page.waitForTimeout(300);
    const result={name,viewport:[width,height],deviceScaleFactor:dpr,slowdown:cpu,...gpu};
    for (const mode of ['idle','orbit']){
      const rect=await canvas.boundingBox();
      const x=rect.x+rect.width*.5,y=rect.y+rect.height*.47;
      if (mode==='orbit') {
        await page.mouse.move(x,y);await page.mouse.down();
      }
      result[mode]=await canvas.evaluate(async(c,{mode,x,y,width})=>{
        const next=()=>new Promise(requestAnimationFrame);
        const world=c.closest('.lake-world');
        const startAngle=Number(world.dataset.angle);
        const start=await next();
        window.samples=[];
        const angles=[];
        let t=start;
        do {
          t=await next();
          if(mode==='orbit') {
            // One scripted drag update per display frame while an actual pointer is captured.
            const phase=(t-start)*.0018;
            c.dispatchEvent(new PointerEvent('pointermove',{pointerType:'mouse',pointerId:1,buttons:1,bubbles:true,
              clientX:x+Math.sin(phase)*width*.29,clientY:y+Math.sin(phase*1.3)*width*.043}));
            angles.push(Number(world.dataset.angle));
          }
        } while(t-start<4500);
        const samples=window.samples;
        window.samples=null;
        const intervals=samples.slice(1).map((s,i)=>s.time-samples[i].time).sort((a,b)=>a-b);
        const degrees=mode==='orbit'?Math.round((Math.max(...angles,startAngle)-Math.min(...angles,startAngle))*180/Math.PI):0;
        const quantile=q=>Math.round(intervals[Math.floor(intervals.length*q)]*10)/10;
        return {samples:samples.length, durationMs:Math.round(t-start), fps:+(samples.length*1000/(t-start)).toFixed(1),
          p50Ms:quantile(.5),p95Ms:quantile(.95),gapsOver50ms:intervals.filter(n=>n>50.5).length,
          maxCalls:Math.max(...samples.map(s=>s.calls)),maxTriangles:Math.round(Math.max(...samples.map(s=>s.triangles))),degrees};
      },{mode,x,y,width:rect.width});
      if (mode==='orbit') await page.mouse.up();
      assert(result[mode].samples>2 && (mode==='idle'||result[mode].degrees>20),'No visible orbit/scene frames');
    }
    result.errors=errors;results.push(result);
    console.log(JSON.stringify(result));
    await writeFile(resolve(output,'frames.json'),JSON.stringify(results,null,2)+'\n');
    assert.equal(errors.length,0,'Browser error');
  } finally {await browser.close()}
 }
}finally{demo.kill()}
