import { describe, expect, it } from 'vitest';
import { createSampleTrip } from '@morrow/web-core';
import { islandCity } from './cities';
import { arrange, PLOTS_PER_PAGE } from './layout';
import shanghai, { portPlots } from './kits/shanghai';
import hangzhou from './kits/hangzhou';
import { projectDay, type Site } from './projection';
import { ferryPose } from './river';
import port from './shanghai.json';

const urban = (titles:string[]) => titles.map((title,order):Site=>({
  title, order, id:String(order), kind:'garden', locked:false, hour:null,
}));

describe('Shanghai river island', () => {
  it('resolves both city spellings, leaves other cities flat and preserves Hangzhou', () => {
    for (const city of ['上海市','中国上海','SHANGHAI']) expect(islandCity(city)).toBe('shanghai');
    for (const city of ['杭州市','Hangzhou']) expect(islandCity(city)).toBe('hangzhou');
    expect(islandCity('西安')).toBeNull();
    expect(portPlots).toHaveLength(PLOTS_PER_PAGE);
    const sample = createSampleTrip('上海');
    const {current}=projectDay(sample,0,null);
    expect(arrange(current,null,[],shanghai.place).solid.map(s=>s.model)).toEqual(['Bund','Gallery']);
    expect(arrange(projectDay(sample,1,null).current,null,[],shanghai.place).solid[1].model).toBe('Skyline');
    expect(arrange(projectDay(createSampleTrip(),0,null).current,null,[],hangzhou.place).solid.map(s=>s.model)).toEqual(['home','Pavilion']);
  });

  it('keeps four unique landmarks, with separate lots for repeats, reorders and proposals', () => {
    const items=urban(['东方明珠电视塔','外滩','黄浦江轮渡','陆家嘴','东方明珠','夜游黄浦江','石库门','上海站']);
    const order=items.map(s=>s.id);
    const {solid,future}=arrange(items,items.map((s,i)=>i===4?{...s,title:'美术馆',kind:'museum',diff:'replaced'}:s),order,shanghai.place);
    expect(solid.map(s=>s.model)).toEqual(['Pearl','Bund','Pier','Skyline','Park','Park','Shikumen','Station']);
    expect(new Set(solid.map(s=>[s.x,s.z].join()))).toHaveLength(8);
    expect(future?.[4].model).toBe('Gallery');
    expect(future?.[4].x).toBe(solid[4].x);
    expect(arrange([items[1],items[0],...items.slice(2)],null,order,shanghai.place).solid[1]).toEqual(solid[0]);
  });

  it('places all eight generic buildings above the quay and inside the island rim',()=>{
    for(const [x,z,yaw] of portPlots) for(const u of [-.49,.49]) for(const v of [-.415,.415]){
      const px=x+u*Math.cos(yaw)+v*Math.sin(yaw);
      const pz=z+v*Math.cos(yaw)-u*Math.sin(yaw);
      expect(Math.hypot(px/4.85,pz/4.38)).toBeLessThan(1);
      expect(Math.abs(pz-.22+.67*Math.sin(.82*px))).toBeGreaterThan(.94+.14*Math.cos(.85*px));
    }
  });

  it('keeps the hull along the bend while travelling in both directions', () => {
    let minClearance=Infinity, pierGap=Infinity;
    const pier=port.landmarks.Pier;
    for(let i=0;i<720;i++) {
      const {x,z,yaw}=ferryPose(i*Math.PI/360);
      // Hull outline includes the deck corners and the narrow bow/stern.
      for(const [w,l] of [[.183,.5175],[.215,.31],[.035,.58]]) for(const u of [w,-w]) for(const v of [l,-l]){
        const px=x+u*Math.cos(yaw)+v*Math.sin(yaw);
        const pz=z+v*Math.cos(yaw)-u*Math.sin(yaw);
        const shore=.94+.14*Math.cos(.85*px)-Math.abs(pz-.22+.67*Math.sin(.82*px));
        minClearance=Math.min(minClearance,shore);
        if(Math.abs(px-pier.x)<.48) pierGap=Math.min(pierGap,pier.z-.45-pz);
      }
    }
    expect(minClearance).toBeGreaterThan(.1);
    expect(pierGap).toBeGreaterThan(.08);
    expect(Math.sin(ferryPose(0).yaw)).toBeGreaterThan(0);
    expect(Math.sin(ferryPose(Math.PI).yaw)).toBeLessThan(0);
    expect(ferryPose(2*Math.PI).x).toBeCloseTo(ferryPose(0).x);
  });
});
