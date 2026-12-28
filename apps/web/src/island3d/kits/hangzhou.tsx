import type { Kind } from '../projection';
import url from '../assets/hangzhou.glb?url';
import type { PlaceSite } from '../layout';
import { Piece, type CityScene, type SceneryProps } from '../Scene';

// Eight plots along the lake. Changing visit order re-lays the path without moving the houses.
const plots = [
  [-2.98, 1.52, .44], [2.52, 1.99, -.48], [-1.41, 3.00, .26], [1.18, 3.03, -.18],
  [3.51, .27, -.99], [-3.52, -.33, .74], [3.45, -1.32, -1.2], [-3.15, -1.87, 1.1],
] as const;
const models: Record<Kind, [string, number, number]> = {
  home: ['home', 1.06, 1.48], tea: ['tea', 1, 1.47], museum: ['museum', 1.07, 1.64], station: ['station', 1, 1.44],
  garden: ['Pavilion', 1, 1.42], bridge: ['Causeway', .52, .93], pagoda: ['Leifeng', .67, 3.3],
};

const place: PlaceSite = (site, i, landmarks) => {
  if (site.kind === 'pagoda' && site.title.includes('雷峰塔') && !landmarks.has('tower')) {
    landmarks.add('tower');
    return { ...site, x:1.95,y:.57,z:-2.44,yaw:-.33,model:'Leifeng',scale:1.11,height:3.66,landmark:'tower' };
  }
  if (site.kind === 'bridge' && site.title.includes('断桥') && !landmarks.has('bridge')) {
    landmarks.add('bridge');
    return { ...site, x:0,y:.225,z:1.65,yaw:0,model:'Causeway',scale:1,height:.96,landmark:'bridge' };
  }
  const [x,z,yaw] = plots[i];
  const [model,scale,height] = models[site.kind];
  return { ...site,x,y:.225,z,yaw,model,scale,height:height*scale };
};

const lift = .225;
function WestLake({kit, solid, future, inspect}: SceneryProps) {
  const landmarks = new Set([...solid, ...(future ?? [])].map(site => site.landmark));
  return <>
    <Piece kit={kit} name="Willows"/>
    {!landmarks.has('tower') && <group position={[1.95,.57,-2.44]} rotation-y={-.33} scale={[1.04,1.17,1.04]}>
      <Piece kit={kit} name="Leifeng" onPick={()=>inspect('雷峰塔')}/>
    </group>}
    {!landmarks.has('bridge') && <group position={[0,lift,1.65]}><Piece kit={kit} name="Causeway" onPick={()=>inspect('断桥')}/></group>}
    <group position={[.25,lift,-2.59]} scale={.78} rotation-y={.32}><Piece kit={kit} name="tea" onPick={()=>inspect('龙井茶馆')}/></group>
    <group position={[-.16,lift,3.64]} scale={.64} rotation-y={-.2}><Piece kit={kit} name="home" onPick={()=>inspect('西湖边的民居')}/></group>
  </>;
}

export default {
  url, place, Scenery: WestLake,
  initialPose: day => ({ angle: [.23, -.84, .97, -1.62, 1.91, 2.66, -.38][day % 7], polar: .94, zoom: 1 }),
  flowers: [[-1.91,-.19],[-1.43,.77],[-.67,-1.5],[.97,-1.46],[1.89,-.3],[.16,1.06],[-.48,1.86]],
} satisfies CityScene;
