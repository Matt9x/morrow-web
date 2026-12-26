import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useLoader, useThree, type ThreeEvent } from '@react-three/fiber';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { lakeMaterial } from './water';
import { makeAtmosphere, paintMaterial, glowGeometry, glowMaterial } from './finishes';
import { lightAt } from './light';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { Color, Vector3, Object3D, type InstancedMesh, Spherical, QuadraticBezierCurve3, TubeGeometry, type OrthographicCamera, type Mesh, type Group, type PointLight, type DirectionalLight, type HemisphereLight } from 'three';
import { gsap } from 'gsap';
import hangzhou from './assets/hangzhou.glb?url';
import shanghai from './assets/shanghai.glb?url';
import chongqing from './assets/chongqing.glb?url';
import guangzhou from './assets/guangzhou.glb?url';
import chengdu from './assets/chengdu.glb?url';
import suzhou from './assets/suzhou.glb?url';
import { wupengPose } from './suzhou';
import canalPlan from './suzhou.json';
import teaGarden from './chengdu.json';
import { bambooMaterial, blinkScale, steamOrigin, teaVapor } from './chengdu';
import pearlRiver from './guangzhou.json';
import { blossomCount, blossomPose, tramPose } from './guangzhou';
import hills from './chongqing.json';
import { cabinPose, trainPose, ropeYaw } from './transit';
import { canalLandmarks, deltaLandmarks, gardenLandmarks, hillLandmarks, portPlots, riverLandmarks, type Placed } from './layout';
import type { City } from './cities';
import { ferryPose } from './river';
import { initialPose, loadPose, savePose, type Pose } from './camera';

export type Controls = { zoom: (factor: number) => void; reset: () => void };
type Ref<T> = { current: T | null };
type Kit = Record<string, Mesh>;
function createPaint(compact: boolean, air: ReturnType<typeof makeAtmosphere>, city: City) {
  return { compact, air, regular:paintMaterial(air, compact,false,city), landscape:paintMaterial(air, compact,true,city),
    canton:city==='guangzhou' ? paintMaterial(air,compact,false,city,true) : null, halo:glowMaterial(air) };
}
const Palette=createContext<ReturnType<typeof createPaint> | null>(null);
const usePaint=()=>useContext(Palette)!;
type Content = {
  city: City;
  solid: Placed[]; future: Placed[] | null; selected: string;
  select: (id: string) => void; inspect: (name: string) => void;
  reduced: boolean; hour: number;
};
export type Props = Content & {
  surface: Ref<HTMLDivElement>; controls: Ref<Controls>; day: number; storageKey: string;
  onReady: () => void; onLoss: () => void; onStorageError: () => void; active: boolean; economy: boolean; lowerLoad: () => void;
};
const lift = .225;
const portStreets = [
  ['Shikumen','石库门里弄'], ['Gallery','上海美术馆'], ['Cafe','江畔咖啡馆'], ['Park','滨江公园'], ['Station','上海站'],
] as const;
const models = { hangzhou, shanghai, chongqing, guangzhou, chengdu, suzhou };
const useKit = (city: City) => {
  const { nodes } = useLoader(GLTFLoader, models[city], loader=>loader.setMeshoptDecoder(MeshoptDecoder));
  return nodes as Kit;
};
const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a,n));

function Navigation({surface, controls, city, day, storageKey, solid, reduced, onStorageError}: Props) {
  const { camera: base, gl, size, invalidate } = useThree();
  const camera = base as OrthographicCamera;
  const orbit = useRef<OrbitControls | null>(null);
  const scale = useRef(1);
  const subject = useRef(initialPose(day,city));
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
    const start = initialPose(day,city);
    if (first) turn(start,false);
    controls.current = {
      reset() { userMoved.current = true; turn(start,true,true); },
      zoom(factor) { userMoved.current = true; const p = read(); turn({...p,zoom:clamp(p.zoom*factor,.75,2.25)},false,true); },
    };
    if (storageKey) void loadPose(storageKey).then(saved => {
      if (alive && !userMoved.current) turn(saved ?? start,!first);
    }).catch(() => { if (alive) { turn(start,!first); onStorageError(); } });
    return () => { alive=false; animation.current?.kill(); c.removeEventListener('start',begin); c.removeEventListener('end',finish); controls.current=null; };
  }, [storageKey, camera, controls, city, day, invalidate, reduced, onStorageError]);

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

function Harbor({kit,inspect,reduced,city}: Pick<Props,'inspect'|'reduced'|'city'> & {kit:Kit}) {
  const river=city!=='hangzhou';
  const { air, compact }=usePaint();
  const lake=useMemo(()=>lakeMaterial(air,compact,city),[air,compact,city]);
  const water=useRef<Mesh>(null);
  useEffect(()=>()=>lake.dispose(),[lake]);
  const ship=useRef<Group>(null);
  const flowers=useRef<Group>(null);
  const canal=city==='suzhou';
  const angle=useRef(canal ? 0 : river ? -.35 : .28);
  useFrame(({gl,scene,camera,clock},dt) => {
    if (!reduced) angle.current += Math.min(dt,.09)*(canal ? 1 : river ? .178 : .29);
    const a=angle.current;
    lake.seconds.value=a*(canal ? 1 : river ? 5.6 : 3.4);
    if (ship.current && canal) {
      const {x,y,z,yaw,roll}=wupengPose(a);
      ship.current.position.set(x,y,z);
      ship.current.rotation.set(0,yaw,roll,'YXZ');
      lake.heading.value.set(Math.sin(yaw),Math.cos(yaw));
    } else if (ship.current && river) {
      const {x,z,yaw}=ferryPose(a);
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
    <group ref={ship} scale={canalPlan.voyage.scale}>
      <Piece kit={kit} name="Wupeng" moving onPick={()=>inspect('平江河乌篷船')}/>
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
    {!river && <group ref={flowers}>{[[-1.91,-.19],[-1.43,.77],[-.67,-1.5],[.97,-1.46],[1.89,-.3],[.16,1.06],[-.48,1.86]].map(([x,z],i) =>
      <group key={i} position={[x,.23,z]} rotation-y={i*2.3} scale={i%2?.7:1}>
        <Piece kit={kit} name="Lotus" onPick={()=>inspect('曲院风荷')} />
      </group>)}</group>}
  </>;
}

function hit(e:ThreeEvent<MouseEvent>,fn:()=>void) {
  e.stopPropagation();
  if (e.delta < 6) fn();
}
function Piece({ kit, name, onPick, style='solid', moving=false }: {
  kit: Kit; name: string; onPick?:()=>void; style?: 'solid'|'future'|'past'; moving?:boolean;
}) {
  const future=style==='future';
  const paint=usePaint();
  const geometry=kit[name].geometry;
  const material=name==='Canton' && paint.canton ? paint.canton : paint.regular;
  const lights=useMemo(()=>style==='solid'&&!paint.compact ? glowGeometry(geometry,name==='Pearl'?.43:name==='Hongya'?.31:.17):null,[geometry,style,name,paint.compact]);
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

function CanalTown({kit,solid,select,inspect}:Content & {kit:Kit}) {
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

function TeaGarden({kit,solid,select,inspect,reduced}:Content & {kit:Kit}) {
  const {regular,compact,air}=usePaint();
  const clock=useMemo(()=>({value:0}),[]);
  const bamboo=useMemo(()=>bambooMaterial(clock,compact),[clock,compact]);
  const steam=useMemo(()=>teaVapor(clock,air.pixelHeight),[clock,air]);
  const eyes=useRef<Mesh>(null);
  const lantern=useRef<PointLight>(null);
  const tableLight=useRef<PointLight>(null);
  const pivot=teaGarden.eyes;
  const pick=(model:string)=>{
    const stop=solid.find(s=>s.landmark===model);
    if(stop) select(stop.id);
    else inspect(teaGarden.landmarks[model as keyof typeof teaGarden.landmarks].name);
  };
  useEffect(()=>()=>bamboo.dispose(),[bamboo]);
  useEffect(()=>()=>{steam.material.dispose();steam.geometry.dispose();},[steam]);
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
    <mesh geometry={kit.Bamboo.geometry} material={bamboo} receiveShadow
      onClick={e=>hit(e,()=>inspect('竹林步道'))}/>
    {gardenLandmarks.map(p=><group key={p.model} position={[p.x,p.y,p.z]} rotation-y={p.yaw} scale={p.scale}>
      <Piece kit={kit} name={p.model} onPick={()=>pick(p.model)}/>
      {p.model==='Panda' && <mesh ref={eyes} geometry={kit.Eyes.geometry} material={regular}
        position={[0,pivot.y,pivot.z]} rotation-x={pivot.pitch} onClick={e=>hit(e,()=>pick('Panda'))}/>}
    </group>)}
    <points geometry={steam.geometry} material={steam.material} position={steamOrigin}
      frustumCulled={false} raycast={()=>{}}/>
  </>;
}

function PearlRiverCity({kit,solid,future,select,inspect,reduced}:Content & {kit:Kit}) {
  const { regular }=usePaint();
  const car=useRef<Group>(null);
  const blossoms=useRef<InstancedMesh>(null);
  const transform=useMemo(()=>new Object3D(),[]);
  const seconds=useRef(0);
  const lots=new Set([...solid,...(future ?? [])].map(s=>s.lot));
  const pick=(model:string)=>{
    const stop=solid.find(s=>s.landmark===model);
    if(stop) select(stop.id);
    else inspect(pearlRiver.landmarks[model as keyof typeof pearlRiver.landmarks].name);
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
    {pearlRiver.trees.map(({x,z,yaw,size},i)=><group key={i} position={[x,.368,z]} scale={size} rotation-y={yaw}>
      <Piece kit={kit} name="Kapok" onPick={()=>inspect('木棉花道')}/>
    </group>)}
    <instancedMesh ref={blossoms} args={[kit.Blossom.geometry,regular,blossomCount]}
      frustumCulled={false} raycast={()=>{}}/>
    <group ref={car}><Piece kit={kit} name="Tram" moving onPick={()=>pick('TramStop')}/></group>
    {pearlRiver.plots.map((p,i)=>p.model && !lots.has(i) && <group key={i} position={[p.x,.31,p.z]} rotation-y={p.yaw}>
      <Piece kit={kit} name={p.model} onPick={()=>inspect(p.name!)}/>
    </group>)}
  </>;
}

function MountainCity({kit,solid,future,select,inspect,reduced}:Content & {kit:Kit}) {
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

function Parcel({kit,site,selected,ghost,leaving,select,reduced}:{
  kit:Kit;site:Placed;selected:boolean;ghost?:boolean;leaving?:boolean;select:Props['select'];reduced:boolean;
}) {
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
    {(ghost||selected||past) && <mesh layers={1} rotation-x={-Math.PI/2} position={[0,.025,0]}
      scale={site.model==='Pingjiang' ? [2.04,.916,1] : site.model==='GardenCourt' ? [1.807,1.112,1] :
        site.model==='MoonBridge' ? [2.11,.551,1] : site.model==='Quay' ? .745 : site.model==='Yunyan' ? 1.186 :
        site.model==='Panda' ? 1.18 : site.model==='Teahouse' ? [1.54,1.2,1] :
        site.model==='Lanes' ? [1.87,.898,1] : site.model==='JinBridge' ? [.48,1.45,1] :
        site.model==='Gaiwan' ? [1.196,.726,1] : site.model==='Arcade' ? [2.11,.77,1] : site.model==='Haixin' ? [.49,1.46,1] :
        site.model==='TramStop' ? [.83,.346,1] : site.model==='Hongya' ? [1.97,.96,1] : site.model==='Pylon' ? .62 : site.model==='Qiansimen' ? [.36,1.46,1] :
        site.model==='Bund' ? [2.16,.87,1] : site.model==='Skyline' ? [1.96,1.22,1] : site.lot!==undefined ? .78 : 1}>
      <ringGeometry args={[.86,.93,48]}/>
      <meshBasicMaterial color={ghost?'#5cfff9':past?'#ff5c55':'#ffd316'} />
    </mesh>}
  </group>;
}

function Connect({sites,ghost,reduced}:{ sites: Placed[]; ghost?:boolean; reduced:boolean }) {
  const {invalidate}=useThree();
  const shape=JSON.stringify(sites.map(s=>[s.id,s.model,s.x,s.y,s.z]));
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
      parts.push(new TubeGeometry(new QuadraticBezierCurve3(start,mid,end),32,ghost ? .034 : .029,8,false));
    }
    return parts;
  },[shape,ghost]);
  useLayoutEffect(()=>{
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
  },[geometry,invalidate,reduced]);
  return <>{geometry.map((g,i)=><mesh key={i} geometry={g} layers={1}>
    {ghost ? <meshBasicMaterial color="#43fbe5" transparent opacity={.85} depthWrite={false}/> :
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
  const library=useKit(props.city);
  const river=props.city==='shanghai';
  const kit=useMemo(()=>props.economy ? Object.fromEntries(Object.entries(library).filter(([name])=>name.startsWith('Lite_')).map(([name,mesh])=>[name.substring(5),mesh])) : library,[props.economy,library]);
  const {invalidate,gl}=useThree();
  const {onReady,onLoss,active,reduced,inspect,economy,lowerLoad}=props;
  const air=useMemo(makeAtmosphere,[]);
  const paint=useMemo(()=>createPaint(economy,air,props.city),[economy,air,props.city]);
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
  const placed = [...props.solid,...(props.future ?? [])];
  const landmarks = new Set(placed.map(site=>site.landmark));
  const lots = new Set(placed.map(site=>site.lot));
  const pier = props.solid.find(site=>site.landmark==='Pier'||site.landmark==='Quay');
  // Sample the renderer, not the device name. A single long task must not lower quality.
  const timing=useRef({count:0,slow:0});
  useFrame((_,dt)=>{
    if (economy || !active || reduced || dt>.25) return;
    const w=timing.current;
    if (dt>.046) w.slow++;
    if (++w.count===15) {
      if (w.slow>=10) lowerLoad();
      w.count=w.slow=0;
    }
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
  useLayoutEffect(()=>{gl.shadowMap.needsUpdate=true;invalidate();},[props.solid,props.future,gl,invalidate]);
  return <Palette.Provider value={paint}>
    <Navigation {...props}/>
    <Light hour={props.hour} reduced={props.reduced}/>
    <mesh geometry={kit.Ground.geometry} material={paint.landscape} castShadow receiveShadow
      onClick={e=>hit(e,()=>inspect(props.city==='hangzhou' && e.point.y>.68 && e.point.z<-.95?'龙井茶山':''))} />
    {!economy && <points geometry={lampPositions} material={paint.halo} raycast={()=>{}}/>}
    <Harbor kit={kit} inspect={pier ? ()=>props.select(pier.id) : inspect} reduced={reduced} city={props.city}/>
    {props.city==='suzhou' ? <CanalTown {...props} kit={kit}/> : props.city==='chengdu' ? <TeaGarden {...props} kit={kit}/> : props.city==='guangzhou' ? <PearlRiverCity {...props} kit={kit}/> : props.city==='chongqing' ? <MountainCity {...props} kit={kit}/> : river ? <>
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
    </> : <>
    <Piece kit={kit} name="Willows"/>
    {!landmarks.has('tower') && <group position={[1.95,.57,-2.44]} rotation-y={-.33} scale={[1.04,1.17,1.04]}>
      <Piece kit={kit} name="Leifeng" onPick={()=>inspect('雷峰塔')}/>
    </group>}
    {!landmarks.has('bridge') && <group position={[0,lift,1.65]}><Piece kit={kit} name="Causeway" onPick={()=>inspect('断桥')}/></group>}
    <group position={[.25,lift,-2.59]} scale={.78} rotation-y={.32}><Piece kit={kit} name="tea" onPick={()=>inspect('龙井茶馆')}/></group>
    <group position={[-.16,lift,3.64]} scale={.64} rotation-y={-.2}><Piece kit={kit} name="home" onPick={()=>inspect('西湖边的民居')}/></group>
    </>}
    <Buildings key={props.storageKey} {...props} kit={kit}/>
  </Palette.Provider>;
}
