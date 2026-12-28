import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import type { Mesh, PointLight } from 'three';
import type { Site } from '../projection';
import garden from '../chengdu.json';
import { bambooMaterial, blinkScale, steamOrigin, teaVapor } from '../chengdu';
import url from '../assets/chengdu.glb?url';
import type { PlaceSite } from '../layout';
import { Piece, hit, usePaint, type CityScene, type SceneryProps } from '../Scene';

const gardenLandmarks = Object.entries(garden.landmarks).map(([model,pose]) =>
  ({...pose,model,landmark:model,permanent:true}));
const gardenNames = [
  [/熊猫|熊貓|panda/i,'Panda'], [/宽窄巷子|寬窄巷子|川西民居|kuanzhai/i,'Lanes'],
  [/盖碗茶|蓋碗茶|坝坝茶|gaiwan/i,'Gaiwan'], [/人民公园|人民公園|鹤鸣|茶馆|茶樓|teahouse/i,'Teahouse'],
  [/锦江廊桥|安顺廊桥|九眼桥|anshun bridge/i,'JinBridge'],
] as const;
const gardenHeights={Park:.77,Inn:.83,Hall:.89,House:.83};
function gardenModel({title,kind}:Site):keyof typeof gardenHeights {
  if(kind==='museum'||kind==='pagoda'||/祠|草堂|文化区|遗址馆|展馆/.test(title)) return 'Hall';
  if(kind==='tea'||/火锅|小吃/.test(title)) return 'Inn';
  if(kind==='home'||kind==='station'||/街|里|巷|镇|会馆|民居/.test(title)) return 'House';
  return 'Park';
}

const place: PlaceSite = (site, i, landmarks) => {
  const id=gardenNames.find(([pattern])=>pattern.test(site.title))?.[1];
  const fixed=gardenLandmarks.find(p=>p.model===id);
  if (fixed && !landmarks.has(fixed.landmark)) {
    landmarks.add(fixed.landmark);
    return { ...site,...fixed };
  }
  const {x,z,yaw}=garden.plots[i];
  const model=gardenModel(site);
  return { ...site,x,y:.31,z,yaw,model,scale:1,height:gardenHeights[model],lot:i };
};

function TeaGarden({kit,solid,select,inspect,reduced}:SceneryProps) {
  const {regular,compact,basic,air}=usePaint();
  const clock=useMemo(()=>({value:0}),[]);
  const bamboo=useMemo(()=>basic ? null : bambooMaterial(clock,compact),[clock,compact,basic]);
  const steam=useMemo(()=>basic ? null : teaVapor(clock,air.pixelHeight),[clock,air,basic]);
  const eyes=useRef<Mesh>(null);
  const lantern=useRef<PointLight>(null);
  const tableLight=useRef<PointLight>(null);
  const pivot=garden.eyes;
  const pick=(model:string)=>{
    const stop=solid.find(s=>s.landmark===model);
    if(stop) select(stop.id);
    else inspect(garden.landmarks[model as keyof typeof garden.landmarks].name);
  };
  useEffect(()=>()=>bamboo?.dispose(),[bamboo]);
  useEffect(()=>()=>{steam?.material.dispose();steam?.geometry.dispose();},[steam]);
  useFrame((_,dt)=>{
    if(!reduced) clock.value+=Math.min(.09,dt);
    if(eyes.current) eyes.current.scale.y=reduced?1:blinkScale(clock.value);
    if(lantern.current) lantern.current.intensity=air.lanterns.value*3.72;
    if(tableLight.current) tableLight.current.intensity=air.lanterns.value*1.61;
  },-.5);
  return <>
    <pointLight ref={lantern} position={[-1.84,3.33,1.42]} distance={5.23} intensity={0} color="#ffdaa1"/>
    <pointLight ref={tableLight} position={[2.61,2.37,3.05]} distance={2.9} intensity={0} color="#ffca78"/>
    <Piece kit={kit} name="Garden" />
    <mesh geometry={kit.Bamboo.geometry} material={bamboo ?? regular} receiveShadow
      onClick={e=>hit(e,()=>inspect('竹林步道'))}/>
    {gardenLandmarks.map(p=><group key={p.model} position={[p.x,p.y,p.z]} rotation-y={p.yaw} scale={p.scale}>
      <Piece kit={kit} name={p.model} onPick={()=>pick(p.model)}/>
      {p.model==='Panda' && <mesh ref={eyes} geometry={kit.Eyes.geometry} material={regular}
        position={[0,pivot.y,pivot.z]} rotation-x={pivot.pitch} onClick={e=>hit(e,()=>pick('Panda'))}/>}
    </group>)}
    {steam && <points geometry={steam.geometry} material={steam.material} position={steamOrigin}
      frustumCulled={false} raycast={()=>{}}/>}
  </>;
}

export default {
  url, place, Scenery: TeaGarden,
  initialPose: day => ({ angle: [.13,-.45,.71,-.78,1.14,-1.52,.38][day % 7], polar: 1.016, zoom: 1 }),
  panda: garden.landmarks.Panda,
  rings: { Panda: 1.18, Teahouse: [1.54,1.2,1], Lanes: [1.87,.898,1], JinBridge: [.48,1.45,1], Gaiwan: [1.196,.726,1] },
} satisfies CityScene;
