import plan from './guangzhou.json' with { type: 'json' };

const { track, trees } = plan;
const end = track.limit - 1 / track.radius;
const station = Math.asin(plan.landmarks.TramStop.x / track.radius);

// Distances follow the rail arc. Ease into each terminus and hold at the platform.
const stops = [
  [0, station], [1.65,station], [8,end], [9,end], [15.35,station], [17,station],
  [20.1,-end], [21.1,-end], [24.2,station],
] as const;
export function tramPose(seconds: number) {
  const time=(seconds+3.54)%stops[stops.length-1][0];
  const i=stops.findIndex(([t])=>t>time);
  const [t0,a]=stops[i-1], [t1,b]=stops[i];
  const t=(time-t0)/(t1-t0);
  const yaw=a+(b-a)*(.5-.5*Math.cos(t*Math.PI));
  return {x:track.radius*Math.sin(yaw),y:track.height,z:track.centerZ+track.radius*Math.cos(yaw),yaw};
}

// Five staggered flowers per tree. A short acceleration gives way to a slower flutter,
// then each flower rests briefly on the ground before fading back into the canopy.
const blooms=Array.from({length:trees.length*5},(_,index)=>{
  const tree=trees[index%trees.length];
  const seed=index*2.39996;
  const u=.395*Math.sin(seed*1.41)*tree.size, v=.14*Math.cos(seed)*tree.size;
  const startX=tree.x+u*Math.cos(tree.yaw)+v*Math.sin(tree.yaw);
  const startZ=tree.z+v*Math.cos(tree.yaw)-u*Math.sin(tree.yaw);
  const windX=(t:number)=>startX+t*(.34+.239*Math.sin(5.2*t+seed)+.17*Math.sin(9*t+seed));
  const windZ=(t:number)=>startZ+t*(.21+.143*Math.cos(seed+5*t));
  const x=windX(1), z=windZ(1);
  const onWater=Math.abs(z-.55+.045*x*x-.15*Math.sin(.82*x))<.89;
  const rest=onWater ? .221 : Math.hypot(x-tree.x,z-tree.z)<.29 ? .382 : .325;
  return {seed,windX,windZ,rest,height:1.16*tree.size+.07*Math.cos(seed),
    cycle:4.45+.53*Math.sin(seed),delay:index*.827+Math.floor(index/trees.length)*1.29};
});
export const blossomCount=blooms.length;
export function blossomPose(index: number, seconds: number) {
  const {seed,windX,windZ,rest,height,cycle,delay}=blooms[index];
  const age=(seconds+delay)%cycle;
  const t=Math.min(1,age/(cycle*.73));
  const travel=t*t*(1.81-.81*t);
  const x=windX(t), z=windZ(t);
  const flutter=Math.sin(t*Math.PI);
  const y=rest+(.368+height-rest)*(1-travel)+.051*Math.sin(t*14+seed)*flutter;
  const scale=Math.max(0,Math.min(1,age*4,(cycle-age)*3.4))*(1.34+.28*Math.cos(seed));
  return {x,y,z,scale,roll:.86*flutter*Math.cos(seed+t*9),yaw:seed+t*4.15,tilt:.732*flutter*Math.sin(seed+t*7)};
}
