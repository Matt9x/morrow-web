import { BufferGeometry, Float32BufferAttribute, MeshLambertMaterial, MeshStandardMaterial,
  ShaderMaterial, type IUniform } from 'three';
import plan from './chengdu.json' with { type: 'json' };

const { Gaiwan }=plan.landmarks;
export const steamOrigin:[number,number,number]=[Gaiwan.x,Gaiwan.y+plan.teaLevel*Gaiwan.scale,Gaiwan.z];

export function blinkScale(seconds:number) {
  const t=seconds%8.7;
  const distance=Math.min(Math.abs(t-2.76),Math.abs(t-6.61),Math.abs(t-6.98));
  return .046+.954*Math.sin(Math.min(1,distance/.115)*Math.PI/2)**2;
}

// The wind acts on the actual vertices of both canes and leaves. Movement increases
// towards the top of each stem, with no sideways travel in the rooted section.
export function bambooMaterial(clock:IUniform<number>,compact:boolean) {
  const material=compact ? new MeshLambertMaterial({vertexColors:true})
    : new MeshStandardMaterial({vertexColors:true,roughness:.62});
  material.customProgramCacheKey=()=>'chengdu-breeze-'+Number(compact);
  material.onBeforeCompile=shader=>{
    shader.uniforms.uBreeze=clock;
    shader.vertexShader='uniform float uBreeze;\n'+shader.vertexShader.replace('#include <begin_vertex>',`
      #include <begin_vertex>
      float h=max(0.,position.y-.31);
      float phase=dot(position.xz,vec2(.81,.37));
      float wave=sin(uBreeze*1.57+phase)+.32*sin(uBreeze*2.51+phase*1.63);
      float sway=.024*h*h*wave;
      transformed.xz+=vec2(sway,.009*h*h*cos(uBreeze*1.64+phase));
      transformed.y-=.5*sway*sway/max(h,.01);
    `);
  };
  return material;
}

// Three interleaved plumes drift up from the open bowl. Each point is a soft-edged puff
// in world space so the vapor can be occluded by the cups and is visible when orbiting.
export function teaVapor(clock:IUniform<number>,pixelHeight:IUniform<number>) {
  const geometry=new BufferGeometry();
  const vertices=[];
  for(let lane=0;lane<3;lane++) for(let i=0;i<24;i++) vertices.push(i/24,lane,0);
  geometry.setAttribute('position',new Float32BufferAttribute(vertices,3));
  const material=new ShaderMaterial({
    uniforms:{ uTime:clock,uHeight:pixelHeight },
    transparent:true,depthWrite:false,toneMapped:false,
    vertexShader:`
      uniform float uTime;
      uniform float uHeight;
      varying float vAlpha;
      void main(){
        float lane=position.y;
        float t=fract(position.x+uTime*(.404+lane*.037)+lane*.31);
        float s=t*(1.23-.23*t);
        float a=lane*2.0944+uTime*1.76-6.4*t;
        float r=.038+.094*t;
        vec3 puff=vec3(r*cos(a),.021+1.15*s,r*sin(a));
        puff.x+=.177*sin(uTime*2.21-8.77*t)*s+.147*s*s;
        puff.z+=.108*cos(uTime*1.87-4.2*t)*s;
        vAlpha=smoothstep(0.,.128,t)*(1.-smoothstep(.31,1.,t))*.287;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(puff,1.);
        gl_PointSize=clamp((.145+.32*t)*uHeight*projectionMatrix[1][1]*.5,1.,192.);
      }`,
    fragmentShader:`
      varying float vAlpha;
      void main(){
        vec2 p=gl_PointCoord-.5;
        gl_FragColor=vec4(1.,.968,.858,vAlpha*exp(-21.*dot(p,p)));
        #include <colorspace_fragment>
      }`,
  });
  return {geometry,material};
}
