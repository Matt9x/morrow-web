import type { Kind } from '../projection';
import port from '../shanghai.json';
import { ferryPose } from '../river';
import url from '../assets/shanghai.glb?url';
import type { PlaceSite } from '../layout';
import { Piece, type CityScene, type SceneryProps } from '../Scene';

const urbanModels: Record<Kind, [string, number]> = {
  home: ['Shikumen',1.04], tea: ['Cafe',.92], museum: ['Gallery',1.13], station: ['Station',.99],
  garden: ['Park',.84], pagoda: ['Shikumen',1.04], bridge: ['Park',.84],
};
const riverLandmarks = Object.entries(port.landmarks).map(([model, pose]) =>
  ({...pose, model, y:.31, scale:1, landmark:model}));
const identities = [
  [/东方明珠|oriental pearl/i,'Pearl'], [/外滩|\b(?:the )?bund\b/i,'Bund'],
  [/陆家嘴|上海中心大厦|金茂大厦|环球金融中心|lujiazui|shanghai tower/i,'Skyline'],
  [/黄浦江|轮渡|huangpu|\bferry\b/i,'Pier'],
] as const;
export const portPlots = port.plots;

const place: PlaceSite = (site, i, landmarks) => {
  const id = identities.find(([pattern]) => pattern.test(site.title))?.[1];
  const fixed = riverLandmarks.find(p => p.model === id);
  if (fixed && !landmarks.has(fixed.landmark)) {
    landmarks.add(fixed.landmark);
    return { ...site, ...fixed };
  }
  const [x,z,yaw] = portPlots[i];
  const kind = site.title.includes('展馆') ? 'museum' : site.title.includes('石库门') ? 'home'
    : site.title.includes('上海站') ? 'station' : site.kind;
  const [model,height] = urbanModels[kind];
  return { ...site,x,y:.31,z,yaw,model,scale:1,height,lot:i };
};

const portStreets = [
  ['Shikumen','石库门里弄'], ['Gallery','上海美术馆'], ['Cafe','江畔咖啡馆'], ['Park','滨江公园'], ['Station','上海站'],
] as const;
function Bund({kit, solid, future, inspect}: SceneryProps) {
  const placed = [...solid, ...(future ?? [])];
  const landmarks = new Set(placed.map(site => site.landmark));
  const lots = new Set(placed.map(site => site.lot));
  return <>
    <Piece kit={kit} name="Trees"/>
    {riverLandmarks.map(p=>!landmarks.has(p.landmark) &&
      <group key={p.model} position={[p.x,p.y,p.z]} rotation-y={p.yaw}>
        <Piece kit={kit} name={p.model} onPick={()=>inspect(p.name)}/>
      </group>)}
    {portStreets.map(([model,title],i)=>{
      const [x,z,yaw]=portPlots[i];
      return !lots.has(i) && <group key={i} position={[x,.31,z]} rotation-y={yaw}>
        <Piece kit={kit} name={model} onPick={()=>inspect(title)}/>
      </group>;
    })}
  </>;
}

export default {
  url, place, Scenery: Bund,
  initialPose: day => ({ angle: [-.105, -.84, .97, -1.62, 1.91, 2.66, -.38][day % 7], polar: day % 7 === 0 ? .90 : .94, zoom: 1 }),
  ferryPose, rings: { Bund: [2.16,.87,1], Skyline: [1.96,1.22,1] }, lights: { Pearl: .43 },
} satisfies CityScene;
