import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { useFrame, useLoader, useThree, type ThreeEvent } from '@react-three/fiber';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { lakeMaterial } from './water';
import { makeAtmosphere, paintMaterial, basicPaint, glowGeometry, glowMaterial } from './finishes';
import { lightAt } from './light';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { Color, Vector3, Spherical, QuadraticBezierCurve3, TubeGeometry, type OrthographicCamera, type Mesh, type Group, type DirectionalLight, type HemisphereLight } from 'three';
import { gsap } from 'gsap';
import type { PlaceSite, Placed } from './layout';
import type { City } from './cities';
import { monitorFrameRate } from './quality';
import { loadPose, savePose, type Pose } from './camera';

export type Controls = { zoom: (factor: number) => void; reset: () => void };
type Ref<T> = { current: T | null };
type Kit = Record<string, Mesh>;
export type SceneryProps = Content & { kit: Kit };
export type CityScene = {
  url: string;
  place: PlaceSite;
  Scenery: ComponentType<SceneryProps>;
  initialPose: (day: number) => Pose;
  rings?: Record<string, number | [number, number, number]>;
  lights?: Record<string, number>;
  flowers?: [number, number][];
  panda?: { x: number; z: number };
  ferryPose?: typeof import('./river').ferryPose;
  canal?: { shape: typeof import('./suzhou.json').canal; scale: number; boat: string; pose: typeof import('./suzhou').wupengPose };
};
function createPaint(compact: boolean, basic: boolean, air: ReturnType<typeof makeAtmosphere>, city: City, spec: CityScene) {
  const paint = (landscape: boolean) => basic ? basicPaint(air) : paintMaterial(air,compact,landscape,city,false,spec.panda);
  return { compact, basic, air, rings: spec.rings, lights: spec.lights,
    regular:paint(false), landscape:paint(true),
    canton:!basic && city==='guangzhou' ? paintMaterial(air,compact,false,city,true) : null, halo:glowMaterial(air) };
}
const Palette=createContext<ReturnType<typeof createPaint> | null>(null);
export const usePaint=()=>useContext(Palette)!;
type Content = {
  city: City;
  solid: Placed[]; future: Placed[] | null; selected: string;
  select: (id: string) => void; inspect: (name: string) => void;
  reduced: boolean; hour: number;
};
export type Props = Content & {
  spec: CityScene;
  surface: Ref<HTMLDivElement>; controls: Ref<Controls>; day: number; storageKey: string;
  onReady: () => void; onLoss: () => void; onStorageError: () => void; active: boolean; economy: boolean; basic: boolean; lowerLoad?: (seconds: number) => void;
};
const useKit = (url: string) => {
  const { nodes } = useLoader(GLTFLoader, url, loader=>loader.setMeshoptDecoder(MeshoptDecoder));
  return nodes as Kit;
};
const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a,n));

function Navigation({spec, surface, controls, city, day, storageKey, solid, reduced, onStorageError}: Props) {
  const { camera: base, gl, size, invalidate } = useThree();
  const camera = base as OrthographicCamera;
  const orbit = useRef<OrbitControls | null>(null);
  const scale = useRef(1);
  const subject = useRef(spec.initialPose(day));
  const animation = useRef<gsap.core.Tween | null>(null);
  const userMoved = useRef(false);
  const sync = useRef(true);
  const lastDay = useRef('');
  const markerRefs = useRef<HTMLElement[]>([]);
  const projected = useMemo(() => new Vector3(), []);
  useLayoutEffect(() => {
    const c = new OrbitControls(camera, gl.domElement);
    orbit.current = c;
    camera.layers.enable(1);
    c.enablePan = false; c.enableDamping = false; c.rotateSpeed = .68;
    c.minPolarAngle = .28; c.maxPolarAngle = 1.39;
    c.target.set(0, city==='guangzhou' ? .985 : ['chongqing','chengdu','suzhou'].includes(city) ? 1.05 : .835, .03);
    const change = () => { sync.current = true; invalidate(); };
    const start = () => { userMoved.current = true; animation.current?.kill(); };
    c.addEventListener('start', start);
    c.addEventListener('change', change);
    return () => {
      animation.current?.kill();
      c.removeEventListener('change',change); c.removeEventListener('start',start);
      c.dispose(); orbit.current = null;
    };
  }, [camera,gl,invalidate,city]);

  useLayoutEffect(() => {
    const c = orbit.current!;
    const pose = subject.current;
    const refresh = () => {
      camera.position.setFromSpherical(new Spherical(17,pose.polar,pose.angle)).add(c.target);
      camera.zoom = scale.current * pose.zoom;
      camera.updateProjectionMatrix();
      c.update(); sync.current = true; invalidate();
    };
    const read = (): Pose => ({angle:c.getAzimuthalAngle(), polar:c.getPolarAngle(), zoom:camera.zoom/scale.current});
    const persist = () => {
      Object.assign(pose,read());
      if (storageKey) void savePose(storageKey,read()).catch(onStorageError);
    };
    const before = { ...read() };
    const begin = () => Object.assign(before, read());
    const finish = () => {
      const next = read();
      if (Math.abs(before.zoom-next.zoom)+Math.abs(before.angle-next.angle)+Math.abs(before.polar-next.polar) > .0001) persist();
    };
    c.addEventListener('start',begin); c.addEventListener('end',finish);
    let alive = true;
    const turn = (next: Pose, animate: boolean, save = false) => {
      animation.current?.kill();
      if (!animate || reduced) {
        Object.assign(pose, next); refresh(); if (save) persist();
        return;
      }
      Object.assign(pose,read());
      const delta = next.angle - pose.angle;
      const angle = pose.angle + Math.atan2(Math.sin(delta), Math.cos(delta));
      animation.current = gsap.to(pose, { ...next, angle, duration:.68, ease:'power3.inOut', onUpdate:refresh, onComplete: save ? persist : undefined });
    };
    const first = !lastDay.current;
    lastDay.current = storageKey;
    userMoved.current = false;
    const start = spec.initialPose(day);
    if (first) turn(start,false);
    controls.current = {
      reset() { userMoved.current = true; turn(start,true,true); },
      zoom(factor) { userMoved.current = true; const p = read(); turn({...p,zoom:clamp(p.zoom*factor,.75,2.25)},false,true); },
    };
    if (storageKey) void loadPose(storageKey).then(saved => {
      if (alive && !userMoved.current) turn(saved ?? start,!first);
    }).catch(() => { if (alive) { turn(start,!first); onStorageError(); } });
    return () => { alive=false; animation.current?.kill(); c.removeEventListener('start',begin); c.removeEventListener('end',finish); controls.current=null; };
  }, [storageKey, camera, controls, city, spec, day, invalidate, reduced, onStorageError]);

  useLayoutEffect(() => {
    if (!size.width || !size.height) return;
    const c=orbit.current!;
    const factor=subject.current.zoom;
    scale.current = Math.min(size.width / 11.2, size.height / 9.59);
    camera.zoom = scale.current * factor;
    c.minZoom=scale.current*.75; c.maxZoom=scale.current*2.25;
    camera.updateProjectionMatrix();
    sync.current = true; invalidate();
  }, [camera, size.width, size.height, invalidate]);

  useLayoutEffect(() => {
    markerRefs.current = Array.from(surface.current?.querySelectorAll<HTMLElement>('[data-visit]') ?? []);
    sync.current = true; invalidate();
  }, [solid, surface, invalidate]);
  useFrame(() => {
    if (!sync.current || !surface.current || !orbit.current) return;
    sync.current=false;
    const el=surface.current;
    camera.updateMatrixWorld();
    el.dataset.angle=orbit.current.getAzimuthalAngle().toFixed(3);
    el.dataset.zoom=(camera.zoom/scale.current).toFixed(3);
    const occupied: number[][]=[];
    for (const marker of markerRefs.current) {
      const item=solid.find(site=>site.id===marker.dataset.visit);
      if (!item) continue;
      projected.set(item.x,item.y+item.height+(item.locked ? .7 : .07),item.z).project(camera);
      const x=(projected.x+1)*size.width*.5;
      let y=(1-projected.y)*size.height*.5;
      const hidden=x<8||x>size.width-8||y<0||y>size.height;
      for (const [xx,yy] of occupied) if (Math.abs(xx-x)<34 && Math.abs(yy-y)<34) y=yy-36;
      occupied.push([x,y]);
      marker.style.left=x+'px';
      marker.style.top=Math.max(39,y)+'px';
      marker.style.visibility=hidden?'hidden':'visible';
    }
  });
  return null;
}

function Light({hour,reduced}:Pick<Props,'hour'|'reduced'>) {
  const key=useRef<DirectionalLight>(null);
  const bounce=useRef<DirectionalLight>(null);
  const rim=useRef<DirectionalLight>(null);
  const ambient=useRef<HemisphereLight>(null);
  const { gl,invalidate }=useThree();
  const { air } = usePaint();
  useLayoutEffect(() => {
    // Interpolate between authored studio rigs in linear light. Evening keeps a
    // blue edge on the shaded roofs while the low sun and lanterns warm the façades.
    const target=lightAt(hour);
    const sun=key.current!, hemi=ambient.current!;
    const refresh=()=>{gl.shadowMap.needsUpdate=true; invalidate();};
    const tween=gsap.context(()=>{
      const settings={duration:reduced?0:.95,ease:'power2.inOut',onUpdate:refresh};
      const tint=(mat:Color, c:Color)=>gsap.to(mat,{...settings,r:c.r,g:c.g,b:c.b});
      gsap.to(sun.position,{ ...settings, x:target.x,y:target.y,z:target.z });
      gsap.to(sun,{ ...settings, intensity:target.key });
      gsap.to(hemi,{ ...settings, intensity:target.fill });
      gsap.to(rim.current,{ ...settings, intensity:target.rim });
      gsap.to(bounce.current,{...settings, intensity:target.bounce});
      gsap.to(air.lanterns,{...settings,value:target.lamps});
      tint(sun.color,target.sun);
      tint(hemi.color,target.sky);
      tint(hemi.groundColor,target.earth);
      tint(rim.current!.color,target.edge);
    });
    return ()=>tween.kill();
  },[hour,reduced,gl,invalidate,air]);
  return <>
    <hemisphereLight ref={ambient} args={['#e5efff','#ffd5bb',1.45]} />
    <directionalLight ref={rim} position={[3,5,-8]} intensity={1.35} color="#c9f5ff"/>
    <directionalLight ref={bounce} position={[2,1,7]} intensity={.32} color="#ffddc8"/>
    <directionalLight ref={key} position={[-7,10,4]} intensity={2.25} castShadow
      shadow-mapSize-width={1536} shadow-mapSize-height={1536}
      shadow-radius={3.5} shadow-intensity={.88}
      shadow-camera-left={-5.6} shadow-camera-right={5.6} shadow-camera-top={5.6} shadow-camera-bottom={-5.6}
      shadow-camera-near={.1} shadow-camera-far={27} shadow-normalBias={.017} shadow-bias={-.00025}/>
  </>;
}

function Harbor({kit,inspect,reduced,city,spec}: Pick<Props,'inspect'|'reduced'|'city'|'spec'> & {kit:Kit}) {
  const river=city!=='hangzhou';
  const { air, compact, basic }=usePaint();
  const lake=useMemo(()=>lakeMaterial(air,compact,city,spec.canal?.shape,basic),[air,compact,basic,city,spec]);
  const water=useRef<Mesh>(null);
  useEffect(()=>()=>lake.dispose(),[lake]);
  const ship=useRef<Group>(null);
  const flowers=useRef<Group>(null);
  const canal=spec.canal;
  const angle=useRef(canal ? 0 : river ? -.35 : .28);
  useFrame(({gl,scene,camera,clock},dt) => {
    if (!reduced) angle.current += Math.min(dt,.09)*(canal ? 1 : river ? .178 : .29);
    const a=angle.current;
    lake.seconds.value=a*(canal ? 1 : river ? 5.6 : 3.4);
    if (ship.current && canal) {
      const {x,y,z,yaw,roll}=canal.pose(a);
      ship.current.position.set(x,y,z);
      ship.current.rotation.set(0,yaw,roll,'YXZ');
      lake.heading.value.set(Math.sin(yaw),Math.cos(yaw));
    } else if (ship.current && spec.ferryPose) {
      const {x,z,yaw}=spec.ferryPose(a);
      ship.current.position.set(x,.218+.007*Math.cos(a*11),z);
      ship.current.rotation.set(0,yaw,.018*Math.sin(a*13));
    } else if (ship.current) {
      ship.current.position.set(Math.sin(a)*1.32,.149+.013*Math.cos(a*7),Math.cos(a)*.765-.25);
      ship.current.rotation.set(0, Math.atan2(1.37*Math.cos(a),-.785*Math.sin(a)), .04*Math.sin(a*8));
    }
    flowers.current?.children.forEach((f,i) => {
      f.position.y=.229+.009*Math.cos(a*5+i*1.56);
      f.rotation.x=.048*Math.sin(a*4+i);
      f.rotation.z=.043*Math.cos(a*6+i);
    });
    if (ship.current) lake.hull.value.set(ship.current.position.x,ship.current.position.z);
    if (water.current) lake.reflect(gl,scene,camera as OrthographicCamera,water.current,clock.elapsedTime,reduced);
  });
  if(canal) return <>
    <mesh ref={water} geometry={kit.River.geometry} material={lake.material} receiveShadow
      onClick={e=>hit(e,()=>inspect('平江河乌篷船'))}/>
    <group ref={ship} scale={canal.scale}>
      <Piece kit={kit} name={canal.boat} moving onPick={()=>inspect('平江河乌篷船')}/>
    </group>
  </>;
  if(city==='chengdu') return <mesh ref={water} geometry={kit.River.geometry} material={lake.material}
    receiveShadow onClick={e=>hit(e,()=>inspect('锦江绿道'))}/>;
  if(city==='chongqing' || city==='guangzhou') return <mesh ref={water} geometry={kit.River.geometry} material={lake.material}
    receiveShadow onClick={e=>hit(e,()=>inspect(city==='guangzhou'?'珠江夜游':'长江滨江步道'))}/>;
  return <>
    <mesh ref={water} geometry={(river ? kit.River : kit.Lake).geometry} material={lake.material} receiveShadow onClick={e=>hit(e,()=>inspect(river?'黄浦江':'西湖'))} />
    <group ref={ship} scale={river ? 1 : [1.18,1.12,1.54]}>
      <Piece kit={kit} name={river?'Ferry':'Junk'} moving onPick={()=>inspect(river?'黄浦江轮渡':'西湖游船')} />
      {[0,1,2].map(i=><mesh key={i} position={river ? [0,.016,-.51-.137*i] : [0,.081,-.265-.115*i]} rotation={[-Math.PI/2,0,0]} scale={[.22+i*.058,.145,1]}>
        <ringGeometry args={[.88,1,22,1,Math.PI*1.05,Math.PI*.9]}/><meshBasicMaterial color="#d8fff3" transparent opacity={.65-.18*i} depthWrite={false}/>
      </mesh>)}
    </group>
    {spec.flowers && <group ref={flowers}>{spec.flowers.map(([x,z],i) =>
      <group key={i} position={[x,.23,z]} rotation-y={i*2.3} scale={i%2?.7:1}>
        <Piece kit={kit} name="Lotus" onPick={()=>inspect('曲院风荷')} />
      </group>)}</group>}
  </>;
}

export function hit(e:ThreeEvent<MouseEvent>,fn:()=>void) {
  e.stopPropagation();
  if (e.delta < 6) fn();
}
export function Piece({ kit, name, onPick, style='solid', moving=false }: {
  kit: Kit; name: string; onPick?:()=>void; style?: 'solid'|'future'|'past'; moving?:boolean;
}) {
  const future=style==='future';
  const paint=usePaint();
  const geometry=kit[name].geometry;
  const material=name==='Canton' && paint.canton ? paint.canton : paint.regular;
  const lights=useMemo(()=>style==='solid'&&!paint.compact ? glowGeometry(geometry,paint.lights?.[name] ?? .17):null,[geometry,style,name,paint.compact,paint.lights]);
  useEffect(()=>()=>lights?.dispose(),[lights]);
  return <>
    <mesh geometry={geometry} material={style==='solid'?material:undefined} castShadow={!moving && style==='solid'} receiveShadow
      onClick={onPick ? e=>hit(e,onPick) : undefined}>
      {style!=='solid' && <meshStandardMaterial vertexColors={!future} color={future?'#89ffe5':'#ff9f91'}
        transparent opacity={future?.62:.3} depthWrite={false} roughness={.36}
        emissive={future?'#008c8c':'#000000'} emissiveIntensity={.48} />}
    </mesh>
    {lights && lights.getAttribute('position').count>0 && <points geometry={lights} material={paint.halo} raycast={()=>{}}/>}
  </>;
}

const highlightColor = { locked: '#ffd24a', changed: '#20cbff', added: '#3af2aa', conflict: '#ff413d' };

function Parcel({kit,site,selected,ghost,leaving,select,reduced}:{
  kit:Kit;site:Placed;selected:boolean;ghost?:boolean;leaving?:boolean;select:Props['select'];reduced:boolean;
}) {
  const {rings}=usePaint();
  const group=useRef<Group>(null);
  const flag=useRef<Group>(null);
  const {invalidate,gl,camera}=useThree();
  const past=!ghost && (site.diff==='removed'||site.diff==='replaced'||site.diff==='changed');
  useLayoutEffect(() => {
    const target=group.current!;
    const update=()=>{gl.shadowMap.needsUpdate=true;invalidate();};
    const animation=gsap.context(()=>{
      const t={duration:reduced?0:leaving?.36:.55, ease:leaving?'power2.in':'back.out(1.38)', onUpdate:update};
      if (leaving) {
        gsap.to(target.scale,{...t,x:.001,y:.001,z:.001});
        const canvas=gl.domElement.getBoundingClientRect();
        const tool=gl.domElement.closest('.island-stage')?.querySelector('.tool-hub')?.getBoundingClientRect();
        if (tool && canvas.width && canvas.height) {
          const destination = new Vector3(
            ((tool.left + tool.width/2 - canvas.left) / canvas.width) * 2 - 1,
            1 - ((tool.top + tool.height/2 - canvas.top) / canvas.height) * 2, -.64,
          ).unproject(camera);
          gsap.to(target.position,{...t,x:destination.x,y:destination.y,z:destination.z});
        }
      } else {
        gsap.fromTo(target.scale,{x:.68,y:.02,z:.68},{...t,x:1,y:1,z:1});
        gsap.to(target.position,{...t,x:site.x,y:ghost ? site.y+.4 : site.y,z:site.z});
      }
    });
    return () => animation.kill();
  },[site.x,site.y,site.z,leaving,ghost,gl,invalidate,reduced,camera]);
  useLayoutEffect(()=>{
    if(!flag.current)return;
    const rise=gsap.fromTo(flag.current.scale,{y:.01},{y:1,duration:reduced?0:.46,ease:'back.out(1.8)',onUpdate:invalidate});
    return ()=>{rise.kill();};
  },[site.locked,invalidate,reduced]);
  return <group ref={group} position={[site.x,site.y,site.z]} rotation-y={site.yaw}>
    {(!site.permanent || ghost) && <group scale={site.scale*(past?.68:1)}>
      <Piece kit={kit} name={site.model} style={ghost?'future':past?'past':'solid'} onPick={ghost||leaving?undefined:()=>select(site.id)} />
    </group>}
    {site.locked && <group ref={flag} position={[.02,site.height-.04,0]}><Piece kit={kit} name="Pennant" moving /></group>}
    {(ghost||selected||past||site.highlight) && <mesh layers={1} rotation-x={-Math.PI/2} position={[0,.025,0]}
      scale={rings?.[site.model] ?? (site.lot!==undefined ? .78 : 1)}>
      <ringGeometry args={site.highlight ? [.8,.99,48] : [.86,.93,48]}/>
      <meshBasicMaterial color={site.highlight ? highlightColor[site.highlight] : ghost?'#5cfff9':past?'#ff5c55':'#ffd316'} />
    </mesh>}
  </group>;
}

function Connect({sites,ghost,reduced}:{ sites: Placed[]; ghost?:boolean; reduced:boolean }) {
  const {invalidate}=useThree();
  const highlighted = sites.some(site => site.incoming);
  const shape=JSON.stringify(sites.map(s=>[s.id,s.model,s.x,s.y,s.z,s.incoming]));
  const geometry=useMemo(()=>{
    const parts:TubeGeometry[]=[];
    for (let i=1;i<sites.length;i++){
      const a=sites[i-1], b=sites[i];
      const start=new Vector3(a.x,Math.max(.61,a.y+.24),a.z);
      const end=new Vector3(b.x,Math.max(.61,b.y+.24),b.z);
      const length=start.distanceTo(end);
      const mid=start.clone().lerp(end,.5);
      mid.y=Math.max(start.y,end.y)+.35+length*.35+(ghost?.45:0);
      mid.z+=.11*(b.x-a.x);
      parts.push(new TubeGeometry(new QuadraticBezierCurve3(start,mid,end),32,b.incoming ? .064 : ghost ? .034 : .029,8,false));
    }
    return parts;
  },[shape,ghost]);
  useLayoutEffect(()=>{
    if (highlighted) {
      // An inspected leg must be visible immediately, even on a brief hover.
      geometry.forEach(g=>g.setDrawRange(0,g.index!.count));
      invalidate();
      return ()=>geometry.forEach(g=>g.dispose());
    }
    const motion=gsap.context(()=>{
      geometry.forEach((g,i)=>{
        const amount=g.index!.count;
        const progress={t:0};
        g.setDrawRange(0,0);
        gsap.to(progress,{t:1,duration:reduced?0:.42,delay:reduced?0:i*.12,ease:'power2.out',
          onUpdate:()=> {g.setDrawRange(0,Math.floor(amount*progress.t/3)*3);invalidate();}});
      });
    });
    return ()=>{motion.kill();geometry.forEach(g=>g.dispose());};
  },[geometry,invalidate,reduced,highlighted]);
  return <>{geometry.map((g,i)=>ghost && highlighted && !sites[i+1].incoming ? null : <mesh key={i} geometry={g} layers={1}>
    {sites[i+1].incoming ? <meshBasicMaterial color={highlightColor[sites[i+1].incoming!]} toneMapped={false}/> :
      ghost ? <meshBasicMaterial color="#43fbe5" transparent opacity={.85} depthWrite={false}/> :
      <meshStandardMaterial color="#ffe055" emissive="#ffb415" emissiveIntensity={.48} metalness={.25} roughness={.35}/>}
  </mesh>)}</>;
}

function Buildings({kit,solid,future,selected,select,reduced}:Content & {kit:Kit}){
  const [old,setOld]=useState(solid);
  const removed = old.filter(v=>!solid.some(s=>s.id===v.id));
  useEffect(()=>{
    if (!removed.length || reduced) {setOld(solid);return;}
    const id=window.setTimeout(()=>setOld(solid),395);
    return ()=>clearTimeout(id);
  },[solid,reduced]);
  return <>
    {[...solid,...removed].map(site=><Parcel key={site.id+site.model} kit={kit} site={site} selected={site.id===selected} select={select}
      leaving={removed.includes(site)} reduced={reduced} />)}
    {future?.filter(s=>s.diff==='added'||s.diff==='replaced'||s.diff==='changed'||(s.diff==='moved'&&!solid.some(c=>c.id===s.id))).map(site=>
      <Parcel key={'ghost-'+site.id} kit={kit} site={site} selected={false} select={select} ghost reduced={reduced} />)}
    <Connect sites={solid} reduced={reduced}/>
    {future && <Connect sites={future} ghost reduced={reduced} />}
  </>;
}

export default function Scene(props: Props) {
  const { spec } = props;
  const library=useKit(spec.url);
  const kit=useMemo(()=>props.economy ? Object.fromEntries(Object.entries(library).filter(([name])=>name.startsWith('Lite_')).map(([name,mesh])=>[name.substring(5),mesh])) : library,[props.economy,library]);
  const {invalidate,gl}=useThree();
  const {onReady,onLoss,active,reduced,inspect,economy,lowerLoad}=props;
  const air=useMemo(makeAtmosphere,[]);
  const paint=useMemo(()=>createPaint(economy,props.basic,air,props.city,spec),[economy,props.basic,air,props.city,spec]);
  const lampPositions=useMemo(()=>glowGeometry(kit.Ground.geometry, .29),[kit]);
  useLayoutEffect(()=>{
    const position=lampPositions.getAttribute('position');
    air.path.value.forEach((p,i)=>{ if (i<position.count) p.fromBufferAttribute(position,i); else p.set(50,50,50); });
    return ()=>lampPositions.dispose();
  },[lampPositions,air]);
  useEffect(()=>()=>{paint.regular.dispose();paint.landscape.dispose();paint.canton?.dispose();paint.halo.dispose();},[paint]);
  useLayoutEffect(()=>{
    air.lots.value.forEach((lot,i)=>{
      const site=props.solid[i];
      if (site) lot.set(site.x,site.z,site.scale);
      else lot.set(50,50,0);
    });
  },[air,props.solid]);
  useFrame(()=>{
    air.pixelHeight.value=gl.domElement.height;
    paint.halo.visible=air.lanterns.value>.05;
  },-1);
  const pier = props.solid.find(site=>site.landmark==='Pier'||site.landmark==='Quay');
  const sampleFrame = useMemo(()=>monitorFrameRate(economy ? .07 : .046), [active, reduced, economy, lowerLoad]);
  useFrame((_,dt)=>{
    if (lowerLoad && sampleFrame(dt, active && !reduced)) lowerLoad(dt);
  });
  useLayoutEffect(()=>{
    gl.shadowMap.autoUpdate=false; gl.shadowMap.needsUpdate=true;
    gl.domElement.addEventListener('webglcontextlost',onLoss);
    onReady();
    return ()=>gl.domElement.removeEventListener('webglcontextlost',onLoss);
  },[gl,onReady,onLoss]);
  useEffect(()=>{
    if (!active || reduced) return;
    const loop=window.setInterval(invalidate,1000/30);
    return ()=>clearInterval(loop);
  },[active,reduced,invalidate]);
  useLayoutEffect(()=>{gl.shadowMap.needsUpdate=true;invalidate();},[props.solid,props.future,economy,gl,invalidate]);
  return <Palette.Provider value={paint}>
    <Navigation {...props}/>
    <Light hour={props.hour} reduced={props.reduced}/>
    <mesh geometry={kit.Ground.geometry} material={paint.landscape} castShadow receiveShadow
      onClick={e=>hit(e,()=>inspect(props.city==='hangzhou' && e.point.y>.68 && e.point.z<-.95?'龙井茶山':''))} />
    {!economy && <points geometry={lampPositions} material={paint.halo} raycast={()=>{}}/>}
    <Harbor kit={kit} inspect={pier ? ()=>props.select(pier.id) : inspect} reduced={reduced} city={props.city} spec={spec}/>
    <spec.Scenery {...props} kit={kit}/>
    <Buildings key={props.storageKey} {...props} kit={kit}/>
  </Palette.Provider>;
}
