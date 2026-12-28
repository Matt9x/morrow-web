import { describe, expect, it } from 'vitest';
import { createSampleTrip } from '@morrow/web-core';
import { cityIds, islandCity } from './cities';
import { arrange, PLOTS_PER_PAGE } from './layout';
import guangzhou from './kits/guangzhou';
import { projectDay } from './projection';
import { blossomCount, blossomPose, tramPose } from './guangzhou';
import plan from './guangzhou.json';

describe('Guangzhou on the Pearl River',()=>{
  it('recognizes the fourth city and assigns the four landmarks without duplicating them',()=>{
    expect(cityIds).toEqual(['hangzhou','shanghai','chongqing','guangzhou','chengdu','suzhou']);
    for(const name of ['广州','广州市','廣州','Guangzhou','Canton']) expect(islandCity(name)).toBe('guangzhou');
    expect(islandCity('西安')).toBeNull();
    const trip=createSampleTrip('广州');
    const order=trip.core.visits.map(v=>v.id);
    const days=trip.core.days.map((_,i)=>projectDay(trip,i,null).current);
    expect(days.map(items=>arrange(items,null,order,guangzhou.place).solid.map(s=>s.model))).toEqual([
      ['Canton','Arcade'],['TramStop','Haixin'],['Museum','Banyan'],
    ]);
    const [a,b]=days[0];
    const {solid,future}=arrange([b,a,{...a,id:'repeat'}],[b,{...a,title:'海珠有轨电车',diff:'replaced'}],order,guangzhou.place);
    expect(solid[1].landmark).toBe('Canton');
    expect(solid[2].lot).toBe(2);
    expect(future?.[1].landmark).toBe('TramStop');
  });

  it('keeps visit plots, tree beds, and both rail ends on the island',()=>{
    const {track}=plan;
    const shore=(x:number,z:number)=>Math.abs(z-.55+.045*x*x-.15*Math.sin(.82*x))-.89;
    expect(plan.plots).toHaveLength(PLOTS_PER_PAGE);
    for(const {x,z,yaw} of plan.plots) for(const u of [-.4,.4]) for(const v of [-.31,.31]){
      const px=x+u*Math.cos(yaw)+v*Math.sin(yaw),pz=z+v*Math.cos(yaw)-u*Math.sin(yaw);
      expect(Math.hypot(px/4.85,pz/4.38)).toBeLessThan(1);
      expect(shore(px,pz)).toBeGreaterThan(0);
      expect(Math.abs(Math.hypot(px,pz-track.centerZ)-track.radius)).toBeGreaterThan(.20);
    }
    for(const {x,z} of plan.trees) expect(shore(x,z)).toBeGreaterThan(.22);
    for(const r of [track.radius-.12, track.radius+.12]){
      expect(Math.hypot(r*Math.sin(track.limit)/4.85,(track.centerZ+r*Math.cos(track.limit))/4.38)).toBeLessThan(1);
    }
  });

  it('follows the rail around both bends, stopping next to the boarding platform',()=>{
    const {track,landmarks:{TramStop:platform}}=plan;
    let low=Infinity,high=-Infinity,parked=0;
    for(let i=0;i<726;i++){
      const p=tramPose(i/30);
      expect(Math.hypot(p.x,p.z-track.centerZ)).toBeCloseTo(track.radius,6);
      expect(Math.abs(p.yaw)+.94/track.radius).toBeLessThan(track.limit);
      low=Math.min(low,p.x); high=Math.max(high,p.x);
      if(Math.abs(p.x-platform.x)<.001) parked++;
    }
    expect(low).toBeLessThan(-3);
    expect(high).toBeGreaterThan(3);
    expect(parked).toBeGreaterThanOrEqual(90);
    expect(tramPose(24.2).x).toBeCloseTo(tramPose(0).x,8);
  });

  it('stays continuous while a flower is visible and lands each bloom before recycling',()=>{
    expect(blossomCount).toBe(plan.trees.length*5);
    for(let i=0;i<blossomCount;i++){
      let previous=blossomPose(i,0), low=Infinity, high=-Infinity, maxJump=0;
      for(let k=1;k<=165;k++){
        const next=blossomPose(i,k/30);
        if(Math.min(previous.scale,next.scale)>.1){
          maxJump=Math.max(maxJump,Math.hypot(next.x-previous.x,next.y-previous.y,next.z-previous.z));
        }
        low=Math.min(low,next.y); high=Math.max(high,next.y);
        previous=next;
      }
      expect(maxJump).toBeLessThan(.1);
      expect(high-low).toBeGreaterThan(.92);
      expect(low).toBeGreaterThanOrEqual(.218);
      expect(low).toBeLessThan(.39);
    }
  });
});
