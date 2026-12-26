import type { Site, Kind } from './projection';
import type { City } from './cities';
import port from './shanghai.json';
import hills from './chongqing.json';
import delta from './guangzhou.json';
import garden from './chengdu.json';
import town from './suzhou.json';
import { ropeYaw } from './transit';

// Eight plots along the lake. Changing visit order re-lays the path without moving the houses.
export const plots = [
  [-2.98, 1.52, .44], [2.52, 1.99, -.48], [-1.41, 3.00, .26], [1.18, 3.03, -.18],
  [3.51, .27, -.99], [-3.52, -.33, .74], [3.45, -1.32, -1.2], [-3.15, -1.87, 1.1],
] as const;
const models: Record<Kind, [string, number, number]> = {
  home: ['home', 1.06, 1.48], tea: ['tea', 1, 1.47], museum: ['museum', 1.07, 1.64], station: ['station', 1, 1.44],
  garden: ['Pavilion', 1, 1.42], bridge: ['Causeway', .52, .93], pagoda: ['Leifeng', .67, 3.3],
};
const urbanModels: Record<Kind, [string, number]> = {
  home: ['Shikumen',1.04], tea: ['Cafe',.92], museum: ['Gallery',1.13], station: ['Station',.99],
  garden: ['Park',.84], pagoda: ['Shikumen',1.04], bridge: ['Park',.84],
};
export const riverLandmarks = Object.entries(port.landmarks).map(([model, pose]) =>
  ({...pose, model, y:.31, scale:1, landmark:model}));
const identities = [
  [/东方明珠|oriental pearl/i,'Pearl'], [/外滩|\b(?:the )?bund\b/i,'Bund'],
  [/陆家嘴|上海中心大厦|金茂大厦|环球金融中心|lujiazui|shanghai tower/i,'Skyline'],
  [/黄浦江|轮渡|huangpu|\bferry\b/i,'Pier'],
] as const;
export const portPlots = port.plots;
export const hillLandmarks = Object.entries(hills.landmarks).map(([model, pose]) =>
  ({...pose, yaw:'yaw' in pose ? pose.yaw : ropeYaw, model, scale:1, landmark:model, permanent:true}));
export const deltaLandmarks = Object.entries(delta.landmarks).map(([model, pose]) =>
  ({...pose, model, scale:1, landmark:model, permanent:true}));
export const gardenLandmarks = Object.entries(garden.landmarks).map(([model,pose]) =>
  ({...pose,model,landmark:model,permanent:true}));
export const canalLandmarks = Object.entries(town.landmarks).map(([model,pose]) =>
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
type Plot = { permanent?: boolean; x: number; z: number; y: number; yaw: number; height: number; scale: number; model: string; landmark?: string; lot?: number };
export type Placed = Site & Plot;

export function arrange(current: Site[], preview: Site[] | null, creationOrder: string[], city: City = 'hangzhou') {
  const sorted = new Map(creationOrder.map((id, i) => [id, i]));
  const ids = current.map(s => s.id).sort((a,b) => (sorted.get(a) ?? Infinity) - (sorted.get(b) ?? Infinity));
  const slots = new Map(ids.map((id,i) => [id,i]));
  const place = (items: Site[]): Placed[] => {
    // A proposal may replace an entire page. Give the outgoing slots to the incoming candidates.
    const used = new Set(items.map(item => slots.get(item.id)));
    const free = plots.map((_,i) => i).filter(i => !used.has(i));
    const landmarks = new Set<string>();
    return items.map(site => {
      const i = slots.get(site.id) ?? free.shift() ?? 0;
      if (city === 'suzhou') {
        const id=canalNames.find(([pattern])=>pattern.test(site.title))?.[1];
        const fixed=canalLandmarks.find(p=>p.model===id);
        if (fixed && !landmarks.has(fixed.landmark)) {
          landmarks.add(fixed.landmark);
          return { ...site,...fixed };
        }
        const {x,z,yaw}=town.plots[i];
        const model=canalModel(site);
        return {...site,x,y:.31,z,yaw,model,scale:1,height:canalHeights[model],lot:i};
      }
      if (city === 'chengdu') {
        const id=gardenNames.find(([pattern])=>pattern.test(site.title))?.[1];
        const fixed=gardenLandmarks.find(p=>p.model===id);
        if (fixed && !landmarks.has(fixed.landmark)) {
          landmarks.add(fixed.landmark);
          return { ...site,...fixed };
        }
        const {x,z,yaw}=garden.plots[i];
        const model=gardenModel(site);
        return { ...site,x,y:.31,z,yaw,model,scale:1,height:gardenHeights[model],lot:i };
      }
      if (city === 'guangzhou') {
        const id=deltaNames.find(([pattern])=>pattern.test(site.title))?.[1];
        const fixed=deltaLandmarks.find(p=>p.model===id);
        if (fixed && !landmarks.has(fixed.landmark)) {
          landmarks.add(fixed.landmark);
          return { ...site,...fixed };
        }
        const {x,z,yaw}=delta.plots[i];
        const model=deltaModel(site);
        return { ...site,x,y:.31,z,yaw,model,scale:1,height:deltaHeights[model],lot:i };
      }
      if (city === 'chongqing') {
        const id=hillNames.find(([pattern])=>pattern.test(site.title))?.[1];
        const fixed=hillLandmarks.find(p=>p.model===id);
        if (fixed && !landmarks.has(fixed.landmark)) {
          landmarks.add(fixed.landmark);
          return { ...site, ...fixed };
        }
        const {x,y,z,yaw}=hills.plots[i];
        const model=hillModel(site);
        return { ...site,x,y,z,yaw,model,scale:1,height:hillHeights[model],lot:i };
      }
      if (city === 'shanghai') {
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
      }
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
    });
  };
  const changed = preview && (current.some(s=>s.diff) || preview.some(s=>s.diff));
  return { solid: place(current), future: changed ? place(preview) : null };
}
