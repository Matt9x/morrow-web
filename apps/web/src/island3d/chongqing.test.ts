import { describe, expect, it } from 'vitest';
import { createSampleTrip } from '@morrow/web-core';
import { islandCity } from './cities';
import { arrange, PLOTS_PER_PAGE } from './layout';
import chongqing from './kits/chongqing';
import { projectDay } from './projection';
import { cabinPose, cablePosition, ropeYaw, trainPose } from './transit';
import hills from './chongqing.json';

describe('Chongqing river terraces and public transit',()=>{
  it('uses landmark plots for the Chongqing sample and keeps repeat visits distinct',()=>{
    for(const city of ['重庆市','Chongqing','重慶']) expect(islandCity(city)).toBe('chongqing');
    const doc=createSampleTrip('重庆');
    const days=doc.core.days.map((_,i)=>projectDay(doc,i,null).current);
    const order=doc.core.visits.map(v=>v.id);
    const lots=days.map(day=>arrange(day,null,order,chongqing.place).solid);
    expect(lots.map(group=>group.map(s=>s.model))).toEqual([
      ['Hongya','Pylon'],['Liziba','Monument'],['Qiansimen','Garden'],
    ]);
    const [a,b]=days[0];
    const {solid,future}=arrange([a,b,{...a,id:'again'}],[a,{...b,title:'李子坝站',diff:'replaced'}],order,chongqing.place);
    expect(solid[2].lot).toBe(2);
    expect(solid[0].y).toBeGreaterThan(solid[1].y);
    expect(future?.[1].model).toBe('Liziba');
    expect(future?.[1].y).toBe(hills.landmarks.Liziba.y);
    expect(solid[1].model).toBe('Pylon');
  });

  it('fits all eight footprints between the river and island rim',()=>{
    expect(hills.plots).toHaveLength(PLOTS_PER_PAGE);
    for(const {x,z,yaw} of hills.plots) for(const u of [-.42,.42]) for(const v of [-.354,.354]){
      const px=x+u*Math.cos(yaw)+v*Math.sin(yaw), pz=z+v*Math.cos(yaw)-u*Math.sin(yaw);
      expect(Math.hypot(px/4.85,pz/4.38)).toBeLessThan(1);
      expect(Math.abs(pz-1.34-.44*Math.cos((px+1.15)*.83))).toBeGreaterThan(.84);
    }
  });

  it('carries each car over the water on its own sagging cable without touching the towers',()=>{
    const {farPylon:far,cable,landmarks:{Pylon:near}}=hills;
    const mid=cablePosition(.5,1);
    expect(mid.y).toBeCloseTo((near.y+far.y)/2+cable.height-cable.sag);
    const span=Math.hypot(far.x-near.x,far.z-near.z);
    let closest=Infinity,lowest=Infinity;
    for(let i=0;i<720;i++) {
      const a=cabinPose(i/30,1), b=cabinPose(i/30,-1);
      closest=Math.min(closest,Math.hypot(a.x-b.x,a.z-b.z));
      lowest=Math.min(lowest,a.y,b.y);
      for(const p of [a,b]) {
        const along=(p.x-near.x)*Math.cos(ropeYaw)-(p.z-near.z)*Math.sin(ropeYaw);
        expect(Math.min(along,span-along)).toBeGreaterThan(.78);
      }
    }
    expect(closest).toBeGreaterThan(.45);
    expect(lowest-.79).toBeGreaterThan(.218);
  });

  it('runs a complete train through the opening in both directions without overrunning the track',()=>{
    const {landmarks:{Liziba:station},track}=hills;
    let before=false,inside=false,after=false,crossings=0;
    let last=0;
    for(let i=0;i<720;i++){
      const p=trainPose(i/30);
      const dx=p.x-station.x, dz=p.z-station.z;
      const d=dx*Math.cos(station.yaw)-dz*Math.sin(station.yaw);
      expect(dx*Math.sin(station.yaw)+dz*Math.cos(station.yaw)).toBeCloseTo(0,6);
      expect(p.y-station.y).toBeCloseTo(track.height);
      expect(d-.945).toBeGreaterThan(track.start);
      expect(d+.945).toBeLessThan(track.end);
      if (last*d<0) crossings++;
      last=d;
      before ||= d<-.78;
      inside ||= Math.abs(d)<.05;
      after ||= d>.78;
    }
    expect(before && inside && after).toBe(true);
    expect(crossings).toBeGreaterThanOrEqual(2);
  });
});
