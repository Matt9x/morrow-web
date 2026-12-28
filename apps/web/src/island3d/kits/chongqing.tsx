import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import type { Group } from 'three';
import type { Site } from '../projection';
import hills from '../chongqing.json';
import { cabinPose, trainPose, ropeYaw } from '../transit';
import url from '../assets/chongqing.glb?url';
import type { PlaceSite } from '../layout';
import { Piece, type CityScene, type SceneryProps } from '../Scene';

const hillLandmarks = Object.entries(hills.landmarks).map(([model, pose]) =>
  ({...pose, yaw:'yaw' in pose ? pose.yaw : ropeYaw, model, scale:1, landmark:model, permanent:true}));
const hillNames = [
  [/洪崖洞|洪崖門|hongya/i,'Hongya'], [/李子坝|李子壩|轻轨穿楼|liziba/i,'Liziba'],
  [/长江索道|長江索道|跨江索道|索道|cableway/i,'Pylon'], [/千厮门|千廝門|qiansimen/i,'Qiansimen'],
] as const;
const hillHeights = { TeaHouse:.86, Lodge:.95, Monument:1.25, Garden:.83 };
function hillModel({title,kind}: Site): keyof typeof hillHeights {
  if (/解放碑|纪念碑|人民大礼堂/.test(title)) return 'Monument';
  if (kind==='tea' || /火锅|小面/.test(title)) return 'TeaHouse';
  if (kind==='garden' && !/古镇|老街|民居|会馆/.test(title)) return 'Garden';
  return 'Lodge';
}

const place: PlaceSite = (site, i, landmarks) => {
  const id=hillNames.find(([pattern])=>pattern.test(site.title))?.[1];
  const fixed=hillLandmarks.find(p=>p.model===id);
  if (fixed && !landmarks.has(fixed.landmark)) {
    landmarks.add(fixed.landmark);
    return { ...site, ...fixed };
  }
  const {x,y,z,yaw}=hills.plots[i];
  const model=hillModel(site);
  return { ...site,x,y,z,yaw,model,scale:1,height:hillHeights[model],lot:i };
};

function MountainCity({kit,solid,future,select,inspect,reduced}:SceneryProps) {
  const vehicle=useRef<Group>(null);
  const outbound=useRef<Group>(null);
  const inbound=useRef<Group>(null);
  const seconds=useRef(0);
  const lots=new Set([...solid,...(future ?? [])].map(s=>s.lot));
  const far=hills.farPylon;
  const pick=(model:string)=>{
    const stop=solid.find(s=>s.landmark===model);
    if (stop) select(stop.id);
    else inspect(hillLandmarks.find(p=>p.model===model)!.name);
  };
  // Update the moving meshes before the mirror pass. Only the cabins translate, not the towers.
  useFrame((_,dt)=>{
    if(!reduced) seconds.current+=Math.min(dt,.09);
    const t=seconds.current;
    vehicle.current?.position.copy(trainPose(t));
    outbound.current?.position.copy(cabinPose(t,1));
    inbound.current?.position.copy(cabinPose(t,-1));
  },-.5);
  return <>
    <Piece kit={kit} name="Ridge" onPick={()=>inspect('山城步道')}/>
    <Piece kit={kit} name="Skyline" onPick={()=>inspect('朝天门广场')}/>
    <Piece kit={kit} name="Viaduct" onPick={()=>pick('Liziba')}/>
    <Piece kit={kit} name="Cables" onPick={()=>pick('Pylon')}/>
    {hillLandmarks.map(p=><group key={p.model} position={[p.x,p.y,p.z]} rotation-y={p.yaw}>
      <Piece kit={kit} name={p.model} onPick={()=>pick(p.model)}/>
    </group>)}
    <group position={[far.x,far.y,far.z]} rotation-y={ropeYaw}>
      <Piece kit={kit} name="Pylon" onPick={()=>pick('Pylon')}/>
    </group>
    <group ref={vehicle} rotation-y={hills.landmarks.Liziba.yaw}>
      <Piece kit={kit} name="Train" moving onPick={()=>pick('Liziba')}/>
    </group>
    {[outbound,inbound].map((ref,i)=><group key={i} ref={ref} rotation-y={ropeYaw}>
      <Piece kit={kit} name="Cabin" moving onPick={()=>pick('Pylon')}/>
    </group>)}
    {hills.plots.map((p,i)=>p.model && !lots.has(i) && <group key={i} position={[p.x,p.y,p.z]} rotation-y={p.yaw}>
      <Piece kit={kit} name={p.model} onPick={()=>inspect(p.name!)}/>
    </group>)}
  </>;
}

export default {
  url, place, Scenery: MountainCity,
  initialPose: day => ({ angle: [.09,-.53,.66,-1.2,1.64,2.77,-.23][day % 7], polar: 1.01, zoom: 1 }),
  rings: { Hongya: [1.97,.96,1], Pylon: .62, Qiansimen: [.36,1.46,1] }, lights: { Hongya: .31 },
} satisfies CityScene;
