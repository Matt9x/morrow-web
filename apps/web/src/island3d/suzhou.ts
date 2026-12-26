import town from './suzhou.json' with { type: 'json' };

const {canal:c,voyage:v}=town;
export const canalCenter=(z:number)=>c.bend*Math.sin(c.frequency*z)+c.slope*z;
export const canalWidth=(z:number)=>c.halfWidth+c.widen*Math.sin(c.bankFrequency*z)**2;

// The path is a single closed loop. Angle follows its analytic tangent during both
// turns, so the canopy and the wake never flip when the boat changes direction.
export function wupengPose(seconds:number) {
  const a=v.phase+seconds*v.speed;
  const phase=a-v.ease*Math.sin(2*a);
  const s=Math.sin(phase),k=Math.cos(phase);
  const z=v.length*s;
  const lane=v.lane+v.turn*s**4;
  const x=canalCenter(z)+lane*k;
  const dz=v.length*k;
  const dx=(c.bend*c.frequency*Math.cos(c.frequency*z)+c.slope)*dz+4*v.turn*s**3*k*k-lane*s;
  return { x,y:v.waterY+.006*Math.cos(7*a),z,yaw:Math.atan2(dx,dz),roll:.022*Math.sin(6*a) };
}
