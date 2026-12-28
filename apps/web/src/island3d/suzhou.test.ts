import {describe,it,expect} from 'vitest';
import {createSampleTrip} from '@morrow/web-core';
import {projectDay} from './projection';
import { arrange, PLOTS_PER_PAGE } from './layout';
import suzhou from './kits/suzhou';
import {cityIds,islandCity} from './cities';
import plan from './suzhou.json';
import {canalCenter,canalWidth,wupengPose} from './suzhou';

describe('Suzhou water town',()=>{
  it('opens the sixth kit without confusing Suzhou Creek with a city',()=>{
    expect(cityIds[5]).toBe('suzhou');
    for(const city of ['苏州市','江蘇省蘇州','Suzhou']) expect(islandCity(city)).toBe('suzhou');
    expect(islandCity('上海苏州河')).toBe('shanghai');
    expect(islandCity('苏州河')).toBeNull();
    expect(islandCity('Suzhou Creek')).toBeNull();
    expect(islandCity('西安')).toBeNull();
  });

  it('keeps the movable boat tied to a fixed quay and reuses the actual landmarks',()=>{
    const doc=createSampleTrip('苏州');
    const order=doc.core.visits.map(s=>s.id);
    const days=doc.core.days.map((_,i)=>projectDay(doc,i,null).current);
    const projected=days.map(d=>arrange(d,null,order,suzhou.place).solid);
    expect(projected.map(day=>day.map(stop=>stop.model))).toEqual([
      ['GardenCourt','Pingjiang'],['Yunyan','Quay'],['Grove','MoonBridge'],
    ]);
    const [a,b]=days[0];
    const {solid,future}=arrange([a,b,{...a,id:'again'}],[a,{...b,title:'平江路乌篷船',diff:'replaced'}],order,suzhou.place);
    expect(solid[2].lot).toBe(2);
    expect(future?.[1].landmark).toBe('Quay');
    expect(future?.[1].x).toBe(plan.landmarks.Quay.x);
    expect(solid[1].landmark).toBe('Pingjiang');
  });

  it('keeps all eight footprints clear of the canal and inside the rim',()=>{
    expect(plan.plots.length).toBe(PLOTS_PER_PAGE);
    for(const {x,z,yaw} of plan.plots) for(const u of [-.354,.354]) for(const v of [-.30,.30]){
      const px=x+u*Math.cos(yaw)+v*Math.sin(yaw),pz=z+v*Math.cos(yaw)-u*Math.sin(yaw);
      expect(Math.abs(px-canalCenter(pz))).toBeGreaterThan(canalWidth(pz));
      expect(Math.hypot(px/4.85,pz/4.38)).toBeLessThan(1);
    }
  });

  it('passes beneath the crown in both directions and follows a continuous tangent',()=>{
    const {voyage:v,landmarks:{MoonBridge:b}}=plan;
    const cycle=2*Math.PI/v.speed;
    const initial=wupengPose(0);
    let crossings=0,last=0,closest=Infinity,edge=0;
    for(let i=0;i<=720;i++){
      const t=cycle*i/720;
      const p=wupengPose(t),q=wupengPose(t+.001);
      const dx=q.x-p.x,dz=q.z-p.z;
      expect((dx*Math.sin(p.yaw)+dz*Math.cos(p.yaw))/Math.hypot(dx,dz)).toBeGreaterThan(.999);
      const along=(p.x-b.x)*Math.sin(b.yaw)+(p.z-b.z)*Math.cos(b.yaw);
      if(along*last<0) crossings++;
      last=along;
      for(const [x,z] of [[0,-.73],[0,.73],[-.265,0],[.265,0],[-.215,.48],[.215,.48],[-.215,-.48],[.215,-.48]]){
        const px=p.x+v.scale*(x*Math.cos(p.yaw)+z*Math.sin(p.yaw));
        const pz=p.z+v.scale*(z*Math.cos(p.yaw)-x*Math.sin(p.yaw));
        closest=Math.min(closest,canalWidth(pz)-Math.abs(px-canalCenter(pz)));
        edge=Math.max(edge,Math.hypot(px/4.85,pz/4.38));
      }
    }
    expect(closest).toBeGreaterThan(0);
    expect(edge).toBeLessThan(1);
    expect(crossings).toBe(2);
    expect(wupengPose(cycle).x).toBeCloseTo(initial.x,8);
    expect(wupengPose(cycle).z).toBeCloseTo(initial.z,8);
  });
});
