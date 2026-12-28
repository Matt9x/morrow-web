import type { Site } from '../projection';
import town from '../suzhou.json';
import { wupengPose } from '../suzhou';
import url from '../assets/suzhou.glb?url';
import type { PlaceSite } from '../layout';
import { Piece, type CityScene, type SceneryProps } from '../Scene';

const canalLandmarks = Object.entries(town.landmarks).map(([model,pose]) =>
  ({scale:1,...pose,model,landmark:model,permanent:true}));
const canalNames = [
  [/乌篷|烏篷|游船|摇橹|水上游|wupeng/i,'Quay'],
  [/石拱桥|石桥|平江河桥|stone bridge/i,'MoonBridge'],
  [/虎丘|云岩寺塔|雲岩寺塔|tiger hill/i,'Yunyan'],
  [/拙政园|拙政園|苏州园林|humble administrator/i,'GardenCourt'],
  [/平江路|平江历史街区|平江水巷|pingjiang road/i,'Pingjiang'],
] as const;
const canalHeights={Grove:.75,TeaShop:.89,SilkHall:.93,Residence:.89};
function canalModel({title,kind}:Site):keyof typeof canalHeights {
  if(kind==='museum'||kind==='pagoda'||/展馆|寒山寺|丝绸/.test(title)) return 'SilkHall';
  if(kind==='tea'||/面馆|苏式|糕团/.test(title)) return 'TeaShop';
  if(kind==='home'||kind==='station'||/巷|街|民居|古镇|老宅/.test(title)) return 'Residence';
  return 'Grove';
}

const place: PlaceSite = (site, i, landmarks) => {
  const id=canalNames.find(([pattern])=>pattern.test(site.title))?.[1];
  const fixed=canalLandmarks.find(p=>p.model===id);
  if (fixed && !landmarks.has(fixed.landmark)) {
    landmarks.add(fixed.landmark);
    return { ...site,...fixed };
  }
  const {x,z,yaw}=town.plots[i];
  const model=canalModel(site);
  return {...site,x,y:.31,z,yaw,model,scale:1,height:canalHeights[model],lot:i};
};

function CanalTown({kit,solid,select,inspect}:SceneryProps) {
  return <>
    <Piece kit={kit} name="Willows"/>
    {canalLandmarks.map(p=>{
      const stop=solid.find(s=>s.landmark===p.model);
      return <group key={p.model} position={[p.x,p.y,p.z]} rotation-y={p.yaw} scale={p.scale}>
        <Piece kit={kit} name={p.model} onPick={()=>stop ? select(stop.id) : inspect(p.name)}/>
      </group>;
    })}
  </>;
}

export default {
  url, place, Scenery: CanalTown,
  initialPose: day => ({ angle: [.131,-.51,.747,-1.013,1.412,2.86,-.38][day % 7], polar: 1.006, zoom: 1 }),
  canal: { shape: town.canal, scale: town.voyage.scale, pose: wupengPose, boat: 'Wupeng' },
  rings: { Pingjiang: [2.04,.916,1], GardenCourt: [1.807,1.112,1], MoonBridge: [2.11,.551,1], Quay: .745, Yunyan: 1.186 },
} satisfies CityScene;
