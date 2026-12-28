import { Component, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Canvas } from '@react-three/fiber';
import { Flag, Focus, Moon, Plus, Minus, Sun, Waves, X } from 'lucide-react';
import type { PlanProposal, TripDocument } from '@morrow/web-core';
import { tactileSound } from '../ui/tactile-sound';
import { projectDay, type Site } from './projection';
import { highlightDay } from './projection/highlight';
import type { ReviewTarget } from '../conversation/diff';
import { cities, type City } from './cities';
import { arrange, PLOTS_PER_PAGE } from './layout';
import { lowerQuality, type Quality } from './quality';
import Scene, { type CityScene, type Controls } from './Scene';

// Keep every model, layout and animation behind the active city's import.
const scenes: Record<City, () => Promise<{ default: CityScene }>> = {
  hangzhou: () => import('./kits/hangzhou'),
  shanghai: () => import('./kits/shanghai'),
  chongqing: () => import('./kits/chongqing'),
  guangzhou: () => import('./kits/guangzhou'),
  chengdu: () => import('./kits/chengdu'),
  suzhou: () => import('./kits/suzhou'),
};

class RendererBoundary extends Component<{ children: ReactNode; onFail: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onFail(); }
  render() { return this.state.failed ? null : this.props.children; }
}

type Props = {
  city: City;
  review?: ReviewTarget; onClearReview?: () => void;
  doc?: TripDocument; dayIndex?: number; proposal?: PlanProposal | null; selected?: string; batch?: number;
  onSelect?: (id:string) => void; onAdd?: () => void; onLandmark?: (name:string) => void;
  onFocusPage?: (page:number) => void; fallback?: ReactNode; sound?: boolean;
};

const cover: Site[] = (['home','garden','tea','station'] as const).map((kind,order)=>({
  kind,order,id:kind,title:'',locked:false,hour:10,
}));

function webglAvailable() {
  try {
    const canvas=document.createElement('canvas');
    const context=canvas.getContext('webgl2');
    if (!context) return false;
    context.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch { return false; }
}
let supported: boolean | undefined;

export default function LakeWorld({city, doc, dayIndex=0, proposal=null, review, onClearReview, selected='', batch=0, onSelect, onAdd,
  onLandmark, onFocusPage, fallback, sound=false}:Props) {
  const { city: name, water, ambience: soundLabel } = cities[city];
  const surface = useRef<HTMLDivElement>(null);
  const controls = useRef<Controls>(null);
  const [state,setState] = useState<'loading'|'ready'|'fallback'>(()=>(supported ??= webglAvailable())?'loading':'fallback');
  const [spec, setSpec] = useState<CityScene | null>(null);
  const [quality, setQuality] = useState<Quality>('auto');
  const basic = quality === 'basic';
  const economy = quality === 'compact' || basic;
  const lowerLoad = useCallback((dt: number) => setQuality(value => lowerQuality(value, dt)), []);
  useEffect(() => {
    if (!supported) return;
    let current = true;
    scenes[city]().then(module => {
      if (current) setSpec(module.default);
    }).catch(() => { if (current) setState('fallback'); });
    return () => { current = false; };
  }, [city]);
  const [visible,setVisible]=useState(true);
  const [reduced,setReduced]=useState(()=>matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [storageUnavailable,setStorageUnavailable]=useState(false);
  const [ambience,setAmbience]=useState(false);
  const [landmark,inspect]=useState('');
  const [sunOverride,setSunOverride]=useState<number | null>(null);
  const [expired,setExpired]=useState('');
  const onReady=useCallback(()=>setState('ready'),[]);
  const onLoss=useCallback(()=>setState('fallback'),[]);
  const onStorageError=useCallback(()=>setStorageUnavailable(true),[]);

  useEffect(()=>{
    const query=matchMedia('(prefers-reduced-motion: reduce)');
    const change=()=>setReduced(query.matches);
    query.addEventListener('change',change);
    let inView=true;
    const sync=()=>setVisible(inView && !document.hidden);
    const obs=new IntersectionObserver(([entry])=>{inView=entry.isIntersecting;sync();});
    if (surface.current) obs.observe(surface.current);
    document.addEventListener('visibilitychange',sync);
    return ()=>{obs.disconnect(); query.removeEventListener('change',change);document.removeEventListener('visibilitychange',sync);};
  },[]);
  useEffect(()=>{
    tactileSound.setLakeAmbience(ambience && visible && sound && state==='ready');
    return ()=>tactileSound.setLakeAmbience(false);
  },[ambience,visible,sound,state]);
  useEffect(()=>{
    if (!proposal) return;
    const timer=window.setTimeout(()=>setExpired(proposal.id), Math.min(2147483647,Math.max(0,Date.parse(proposal.expiresAt)-Date.now())));
    return ()=>clearTimeout(timer);
  },[proposal]);

  const stale = proposal && (proposal.id === expired || proposal.baseRevision !== doc?.revision);
  const projected=useMemo(()=>doc ? projectDay(doc,dayIndex,stale ? null : proposal)
    : {current:city==='hangzhou' ? cover : [],preview:null},[doc,dayIndex,proposal,stale,city]);
  const projection=useMemo(()=>doc && review && !stale
    ? highlightDay(projected, doc.core.days[dayIndex]!.id, review) : projected, [doc, dayIndex, projected, review, stale]);
  const {solid,future}=useMemo(()=>{
    if (!spec) return { solid: [], future: null };
    const start=batch*PLOTS_PER_PAGE;
    const page=(items:Site[])=>items.slice(start,start+PLOTS_PER_PAGE);
    return arrange(page(projection.current),projection.preview ? page(projection.preview) : null,doc?.core.visits.map(v=>v.id) ?? [],spec.place);
  },[projection,doc,batch,spec]);
  const changes=future?.filter(c=>c.diff) ?? [];
  const removals=solid.filter(c=>c.diff==='removed'||(c.diff==='moved'&&!future?.some(f=>f.id===c.id)));
  const ghosts=changes.filter(s=>s.diff!=='moved'||!solid.some(c=>c.id===s.id));
  const conflict = solid.some(s=>s.highlight==='conflict');
  const locks = solid.filter(s=>s.locked && s.highlight).length;
  const legs = (future && !removals.length ? future : solid).slice(1).filter(s=>s.incoming);
  const added = legs.filter(s=>s.incoming==='added').length;
  const changed = legs.filter(s=>s.incoming==='changed').length;
  const primary=solid.find(s=>s.id===selected);
  const plannedHour=primary?.hour ?? Number(doc?.request.dailyStart.split(':')[0] ?? 10);
  const hour=sunOverride ?? plannedHour;
  const phase=hour<6||hour>=19?'night':hour>=16.5?'sunset':hour<9?'dawn':'day';
  const key=doc ? doc.id+'|'+doc.core.days[dayIndex].id : '';
  useEffect(()=>{inspect('');},[selected,key,proposal?.id]);
  // Compare both itineraries under the same light until the selected time changes.
  useEffect(()=>setSunOverride(null),[selected,key,plannedHour]);
  useEffect(()=>{
    if (!onFocusPage) return;
    const target=projection.current.find(v=>v.highlight==='conflict') ??
      projection.preview?.find(v=>v.highlight==='added' || v.highlight==='changed') ??
      projection.preview?.find(v=>v.diff) ?? projection.current.find(v=>v.diff);
    if (target) onFocusPage(Math.floor(target.order/PLOTS_PER_PAGE));
  },[projection, onFocusPage]);
  const choose=(id:string)=>{
    inspect('');setSunOverride(null);
    if (onSelect) {tactileSound.perform('island','select',solid.find(s=>s.id===id)?.order); onSelect(id);}
  };
  const cycleSun=()=>{
    setSunOverride(phase==='day'?17.6:phase==='sunset'?20:phase==='night'?7.5:12);
  };
  if(state==='fallback') return <>{fallback}<span className="world-fallback">3D 不可用 · 平面示意</span></>;

  return <div ref={surface} className={'lake-world'+(!doc?' cover-world':'')} data-state={state}
    data-quality={economy ? quality : 'full'} data-phase={phase} data-ghosts={ghosts.length} data-models={solid.map(s=>s.model).join(',')} data-candidates={ghosts.map(s=>s.model).join(',')} data-flags={solid.filter(s=>s.locked).length}
    data-route={solid.map(s=>s.id).join('|')} data-draft={changes.length+removals.length>0}
    data-active={visible} data-city={city} aria-label={name+' · '+water+'微缩世界'}>
    <div className="islet-shadow" aria-hidden="true"/>
    {spec && <RendererBoundary onFail={onLoss}>
      <Canvas orthographic shadows={!economy} flat dpr={basic ? .5 : economy ? .60 : [1,1.6]} frameloop="demand"
        gl={{antialias:true,alpha:true,powerPreference:'default'}} camera={{position:[3,10,13],near:.1,far:55}}
        onPointerMissed={()=>inspect('')}>
        <Suspense fallback={null}>
          <Scene spec={spec} city={city} economy={economy} basic={basic} lowerLoad={quality === 'full' || basic ? undefined : lowerLoad}
            solid={solid} future={future} selected={selected} select={choose} inspect={doc?inspect:()=>{}}
            surface={surface} controls={controls} active={visible} reduced={reduced} hour={hour} day={dayIndex}
            storageKey={key} onReady={onReady} onLoss={onLoss} onStorageError={onStorageError}/>
        </Suspense>
      </Canvas>
    </RendererBoundary>}
    {quality !== 'auto' && <button type="button" className="world-quality"
      onClick={() => setQuality(economy ? 'full' : 'auto')}>
      {basic ? '精简特效 · 恢复完整画质' : economy ? '流畅模式 · 恢复完整画质' : '恢复自动画质'}
    </button>}
    {state==='loading' && <div className="island-art world-loading" aria-label={'正在打开'+name+'浮岛'} />}
    {doc && <>
      <div className="world-controls" role="group" aria-label="浮岛视角">
        <button type="button" onClick={()=>controls.current?.zoom(1.22)} aria-label="放大浮岛" title="放大"><Plus /></button>
        <button type="button" onClick={()=>controls.current?.zoom(1/1.22)} aria-label="缩小浮岛" title="缩小"><Minus /></button>
        <button type="button" onClick={()=>controls.current?.reset()} aria-label="复位视角" title="复位视角"><Focus /></button>
        <button type="button" onClick={cycleSun} onDoubleClick={()=>setSunOverride(null)}
          aria-label="切换光照" title="切换光照，双击恢复行程时间">{phase==='night'?<Moon/>:<Sun/>}</button>
        <button type="button" onClick={()=>setAmbience(v=>!v)} disabled={!sound} aria-label={water+'环境声'}
          title={sound?soundLabel:'请先开启声效'} aria-pressed={ambience && sound}><Waves /></button>
      </div>
      {solid.map(s=><button key={s.id} type="button" className="island-marker" aria-pressed={s.id===selected}
        data-highlight={s.highlight}
        data-performance data-note={s.order} data-visit={s.id} data-cursor="map" data-cursor-label={s.title}
        aria-label={'定位第 '+(s.order+1)+' 站 '+s.title} onClick={()=>choose(s.id)}>
        {s.locked?<Flag />:String(s.order+1).padStart(2,'0')}
      </button>)}
      {spec && !solid.length && !landmark && !ghosts.length && <button type="button" className="island-marker empty" onClick={onAdd}><Plus/>加一站</button>}
      {landmark && <div className="landmark-choice">
        <button onClick={()=>{onLandmark?.(landmark);inspect('');}}><Plus />{landmark} · 加入当天</button>
        <button aria-label="取消地点选择" onClick={()=>inspect('')}><X /></button>
      </div>}
      {storageUnavailable && <span className="world-fallback">视角仅在本次保留</span>}
      {(changes.length + removals.length > 0 || conflict || locks > 0 || legs.length > 0) && <div className="world-diff" role="status">
        {!conflict && (ghosts.length > 0 || removals.length > 0 || changes.length > 0) &&
          <span><i/>{ghosts.length?'候选 · '+ghosts.map(s=>s.title).join('、'):removals.length?'拟移除 · '+removals.map(s=>s.title).join('、'):'候选路线'}</span>}
        {locks > 0 && <span data-key="locked"><i/>锁定 {locks}</span>}
        {added > 0 && <span data-key="added"><i/>新增 {added} 段</span>}
        {changed > 0 && <span data-key="changed"><i/>变更 {changed} 段</span>}
        {conflict && <span data-key="conflict"><i/>{legs.length ? `冲突 ${legs.length} 段` : '冲突 · ' + solid.find(s=>s.highlight==='conflict')?.title}</span>}
        {conflict && <button type="button" onClick={onClearReview} aria-label="关闭冲突高亮"><X /></button>}
      </div>}
    </>}
  </div>;
}
