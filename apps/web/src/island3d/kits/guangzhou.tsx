import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Object3D, type Group, type InstancedMesh } from 'three';
import type { Site } from '../projection';
import delta from '../guangzhou.json';
import { blossomCount, blossomPose, tramPose } from '../guangzhou';
import url from '../assets/guangzhou.glb?url';
import type { PlaceSite } from '../layout';
import { Piece, usePaint, type CityScene, type SceneryProps } from '../Scene';

const deltaLandmarks = Object.entries(delta.landmarks).map(([model, pose]) =>
  ({...pose, model, scale:1, landmark:model, permanent:true}));
const deltaNames = [
  [/广州塔|廣州塔|小蛮腰|canton tower/i,'Canton'], [/骑楼|騎樓|qilou/i,'Arcade'],
  [/有轨电车|有軌電車|海珠电车|haizhu tram/i,'TramStop'], [/海心桥|海心橋|haixin bridge/i,'Haixin'],
] as const;
const deltaHeights={Banyan:.86, Museum:.80, DimSum:.88, Xiguan:.89};
function deltaModel({title,kind}:Site):keyof typeof deltaHeights {
  if (kind==='museum'||/纪念堂|会展|展馆/.test(title)) return 'Museum';
  if (kind==='tea'||/早茶|酒家|点心/.test(title)) return 'DimSum';
  return kind==='garden' && !/街|坊|大屋|祠|古镇|老城|旧址/.test(title) ? 'Banyan' : 'Xiguan';
}

const place: PlaceSite = (site, i, landmarks) => {
  const id=deltaNames.find(([pattern])=>pattern.test(site.title))?.[1];
  const fixed=deltaLandmarks.find(p=>p.model===id);
  if (fixed && !landmarks.has(fixed.landmark)) {
    landmarks.add(fixed.landmark);
    return { ...site,...fixed };
  }
  const {x,z,yaw}=delta.plots[i];
  const model=deltaModel(site);
  return { ...site,x,y:.31,z,yaw,model,scale:1,height:deltaHeights[model],lot:i };
};

function PearlRiverCity({kit,solid,future,select,inspect,reduced}:SceneryProps) {
  const { regular, basic }=usePaint();
  const car=useRef<Group>(null);
  const blossoms=useRef<InstancedMesh>(null);
  const transform=useMemo(()=>new Object3D(),[]);
  const seconds=useRef(0);
  const lots=new Set([...solid,...(future ?? [])].map(s=>s.lot));
  const pick=(model:string)=>{
    const stop=solid.find(s=>s.landmark===model);
    if(stop) select(stop.id);
    else inspect(delta.landmarks[model as keyof typeof delta.landmarks].name);
  };
  useFrame((_,dt)=>{
    if(!reduced) seconds.current+=Math.min(dt,.09);
    if(car.current){
      const {x,y,z,yaw}=tramPose(seconds.current);
      car.current.position.set(x,y,z);
      car.current.rotation.y=yaw;
    }
    if(!blossoms.current) return;
    for(let i=0;i<blossoms.current.count;i++){
      const p=blossomPose(i,seconds.current);
      transform.position.set(p.x,p.y,p.z);
      transform.rotation.set(p.tilt,p.yaw,p.roll);
      transform.scale.setScalar(p.scale);
      transform.updateMatrix();
      blossoms.current.setMatrixAt(i,transform.matrix);
    }
    blossoms.current.instanceMatrix.needsUpdate=true;
  },-.5);
  return <>
    <Piece kit={kit} name="Trees"/>
    <Piece kit={kit} name="Skyline" onPick={()=>inspect('珠江新城')}/>
    {deltaLandmarks.map(p=><group key={p.model} position={[p.x,p.y,p.z]} rotation-y={p.yaw}>
      <Piece kit={kit} name={p.model} onPick={()=>pick(p.model)}/>
    </group>)}
    {delta.trees.map(({x,z,yaw,size},i)=><group key={i} position={[x,.368,z]} scale={size} rotation-y={yaw}>
      <Piece kit={kit} name="Kapok" onPick={()=>inspect('木棉花道')}/>
    </group>)}
    {!basic && <instancedMesh ref={blossoms} args={[kit.Blossom.geometry,regular,blossomCount]}
      frustumCulled={false} raycast={()=>{}}/>}
    <group ref={car}><Piece kit={kit} name="Tram" moving onPick={()=>pick('TramStop')}/></group>
    {delta.plots.map((p,i)=>p.model && !lots.has(i) && <group key={i} position={[p.x,.31,p.z]} rotation-y={p.yaw}>
      <Piece kit={kit} name={p.model} onPick={()=>inspect(p.name!)}/>
    </group>)}
  </>;
}

export default {
  url, place, Scenery: PearlRiverCity,
  initialPose: day => ({ angle: [.183,.65,-.62,1.46,-1.28,2.72,-.36][day % 7], polar: .936, zoom: 1 }),
  rings: { Arcade: [2.11,.77,1], Haixin: [.49,1.46,1], TramStop: [.83,.346,1] },
} satisfies CityScene;
