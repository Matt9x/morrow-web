import { describe,expect,it } from 'vitest';
import { createSampleTrip } from '@morrow/web-core';
import { cityIds, islandCity } from './cities';
import { arrange, PLOTS_PER_PAGE } from './layout';
import chengdu from './kits/chengdu';
import { projectDay } from './projection';
import { blinkScale, steamOrigin } from './chengdu';
import plan from './chengdu.json';

describe('Chengdu tea garden',()=>{
  it('maps the existing sample without editing its stops or changing other destinations',()=>{
    expect(cityIds[4]).toBe('chengdu');
    for(const name of ['成都','四川省成都市','Chengdu']) expect(islandCity(name)).toBe('chengdu');
    expect(islandCity('西安')).toBeNull();
    const trip=createSampleTrip('成都',7);
    const original=JSON.stringify(trip);
    const order=trip.core.visits.map(v=>v.id);
    const days=trip.core.days.map((_,i)=>projectDay(trip,i,null).current);
    const models=days.map(items=>arrange(items,null,order,chengdu.place).solid.map(s=>s.model));
    expect(models[0]).toEqual(['Lanes','Teahouse']);
    expect(models[1]).toEqual(['Hall','House']);
    expect(models[6]).toEqual(['Panda','Park']);
    expect(JSON.stringify(trip)).toBe(original);
  });

  it('anchors bamboo, the panda and tea while leaving room for alternate visits',()=>{
    const [a,b]=projectDay(createSampleTrip('成都'),0,null).current;
    const items=[a,b,...['熊猫基地','坝坝茶 · 盖碗茶','锦江廊桥','熊猫基地','茶馆','博物馆'].map((title,i)=>({...a,id:String(i),title}))];
    const {solid,future}=arrange(items,items.map((s,i)=>i===1?{...s,diff:'replaced',kind:'museum',title:'成都博物馆'}:s),[],chengdu.place);
    expect(solid.slice(0,5).map(s=>s.model)).toEqual(['Lanes','Teahouse','Panda','Gaiwan','JinBridge']);
    expect(new Set(solid.map(s=>[s.x,s.z].join())).size).toBe(8);
    expect(future?.[1].model).toBe('Hall');
    expect(solid[1].model).toBe('Teahouse');
    const tea=solid[3];
    expect(steamOrigin).toEqual([tea.x,tea.y+tea.scale*plan.teaLevel,tea.z]);
  });

  it('keeps ordinary plots and bamboo roots on the banks',()=>{
    const clearance=(x:number,z:number)=>Math.abs(z-.542-.39*Math.sin(.86*x)+.034*x*x)-(.738+.151*Math.cos(.806*x));
    expect(plan.plots).toHaveLength(PLOTS_PER_PAGE);
    for(const {x,z,yaw} of plan.plots) for(const u of [-.354,.354]) for(const v of [-.29,.29]){
      const px=x+u*Math.cos(yaw)+v*Math.sin(yaw), pz=z+v*Math.cos(yaw)-u*Math.sin(yaw);
      expect(Math.hypot(px/4.85,pz/4.38)).toBeLessThan(1);
      expect(clearance(px,pz)).toBeGreaterThan(0);
    }
    for (const [x,z] of plan.groves) expect(clearance(x,z)).toBeGreaterThan(.1);
  });

  it('closes and reopens the eyes without collapsing their transform',()=>{
    expect(blinkScale(0)).toBe(1);
    expect(blinkScale(2.76)).toBeGreaterThan(.01);
    expect(blinkScale(2.76)).toBeLessThan(.06);
    expect(blinkScale(3)).toBe(1);
    expect(blinkScale(6.61)).toBeCloseTo(blinkScale(6.61+8.7));
  });
});
