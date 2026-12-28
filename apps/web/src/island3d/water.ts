import { Color, Matrix4, MeshStandardMaterial, OrthographicCamera, ShaderMaterial, Vector2, Vector3, WebGLRenderTarget,
  type Mesh, type WebGLRenderer, type Scene } from 'three';
import type { City } from './cities';
import type town from './suzhou.json';
import type { Atmosphere } from './finishes';

const level = .218;

// An orthographic mirror needs only the X/Y projection of the original lens. Set the near
// plane to the surface of the lake so the opaque island pedestal cannot occlude its reflection.
export function lakeMaterial(air: Atmosphere, compact: boolean, city: City, canal?: typeof town.canal, basic = false) {
  const river=city!=='hangzhou';
  const heading={value:new Vector2(0,1)};
  const seconds = { value: 0 };
  const hull = { value: city==='chongqing' || city==='guangzhou' || city==='chengdu' ? new Vector2(40,40) : new Vector2() };
  if (basic) {
    const material = new ShaderMaterial({
      uniforms: { uClock:seconds, uLanterns:air.lanterns, uBoat:hull },
      vertexShader: `
        varying vec2 p;
        void main() {
          p = position.xz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
        }`,
      fragmentShader: `
        varying vec2 p;
        uniform float uClock, uLanterns;
        uniform vec2 uBoat;
        void main() {
          float wave = .96 + .04 * sin(dot(p,vec2(6.,15.)) + uClock);
          vec3 water = mix(vec3(.025,.36,.46),vec3(.007,.058,.148),uLanterns);
          gl_FragColor = vec4(water * wave * (.72 + .28 * smoothstep(.1,.5,distance(p,uBoat))),1.);
          #include <colorspace_fragment>
        }`,
    });
    return { material, seconds, hull, heading, reflect() {}, dispose: () => material.dispose() };
  }
  const material = new MeshStandardMaterial({ roughness:canal?.424:.235, metalness:canal?.017:.045 });
  const target = compact ? null : new WebGLRenderTarget(384,320, { depthBuffer:true, stencilBuffer:false });
  const mirror = new OrthographicCamera();
  const projection = new Matrix4();
  const facing = new Vector3();
  const color = new Color();
  let last = -Infinity;
  function reflect(gl:WebGLRenderer, scene:Scene, camera:OrthographicCamera, water:Mesh, now:number, force:boolean) {
    if (!target || (!force && now-last<1/24)) return;
    last=now;
    mirror.copy(camera,false);
    mirror.position.y=2*level-camera.position.y;
    camera.getWorldDirection(facing);
    facing.y=-facing.y;
    mirror.lookAt(facing.add(mirror.position));
    mirror.updateMatrixWorld();
    const p=mirror.projectionMatrix.elements, m=mirror.matrixWorld.elements;
    // Keep rows X, Y and W intact, use height above the water as clip-space depth.
    for (const i of [0,4,8]) p[i+2]=.36*m[i+1];
    p[14]=.36*(m[13]-level-.006)-1;
    mirror.projectionMatrixInverse.copy(mirror.projectionMatrix).invert();
    projection.multiplyMatrices(mirror.projectionMatrix,mirror.matrixWorldInverse);

    const prev=gl.getRenderTarget();
    const alpha=gl.getClearAlpha();
    gl.getClearColor(color);
    const shadowUpdate=gl.shadowMap.needsUpdate;
    const mask=mirror.layers.mask;
    water.visible=false;
    try {
      gl.shadowMap.needsUpdate=false;
      gl.setRenderTarget(target);
      gl.setClearColor(0,0);
      gl.clear();
      // Overlay paths and selection rings do not belong in the landscape reflection.
      mirror.layers.set(0);
      gl.render(scene,mirror);
    } finally {
      mirror.layers.mask=mask;
      gl.setRenderTarget(prev);
      gl.setClearColor(color,alpha);
      gl.shadowMap.needsUpdate=shadowUpdate;
      water.visible=true;
    }
  }
  material.customProgramCacheKey=()=>'lake-mirror-'+Number(!compact)+'/'+city;
  material.onBeforeCompile = program => {
    Object.assign(program.uniforms,{
      uClock:seconds, uBoat:hull, uHeading:heading, uLanterns:air.lanterns,
      uMirror:{value:target?.texture??null}, uReflect:{value:projection},
    });
    program.vertexShader = `
      varying vec2 lakeXZ;
      varying vec2 mirrorUV;
      uniform mat4 uReflect;
    ` + program.vertexShader.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      lakeXZ=position.xz;
      mirrorUV=(uReflect*modelMatrix*vec4(position,1.)).xy*.5+.5;
    `);
    program.fragmentShader = `
      varying vec2 lakeXZ;
      varying vec2 mirrorUV;
      uniform float uClock;
      uniform float uLanterns;
      uniform vec2 uBoat;
      uniform vec2 uHeading;
      uniform sampler2D uMirror;
    ` + program.fragmentShader
      .replace('#include <color_fragment>', `
        vec2 p=lakeXZ;
        float t=uClock;
        float depth=${canal
          ? `abs(p.x-${canal.bend}*sin(p.y*${canal.frequency})-${canal.slope}*p.y)/
             (${canal.halfWidth}+${canal.widen}*pow(abs(sin(p.y*${canal.bankFrequency})),2.))`
          : city==='chengdu' ? 'abs(p.y-.542-.39*sin(.86*p.x)+.034*p.x*p.x)/(.738+.151*cos(.806*p.x))' : city==='guangzhou' ? 'abs(p.y-.55+.045*p.x*p.x-.15*sin(.82*p.x))/.89' : city==='chongqing' ? 'abs(p.y-1.34-.44*cos((p.x+1.15)*.83))/.84' : river
          ? 'abs(p.y-.22+.67*sin(.82*p.x))/(.94+.14*cos(.85*p.x))'
          : 'length(p*vec2(.395,.48))'};
        // Asymmetric short cross-ripples over long, slow swells. A calmer middle reads as depth.
        vec2 d=vec2(sin(dot(p,vec2(4.5,7.3))+t*.91)+.64*sin(dot(p,vec2(-5.4,16.))+t*1.32),
                    cos(dot(p,vec2(-5.,8.))+t*.73)+.56*cos(dot(p,vec2(7.,21.))-t*1.52));
        vec2 micro=vec2(sin(p.x*21.+d.y*2.+p.y*38.+t*2.),cos(p.y*48.+p.x*8.-d.x*3.+t*2.6));
        vec2 wake=p-uBoat;
        float r=length(wake);
        d += (wake/max(.01,r))*sin(r*28.-t*4.)*smoothstep(.2,.34,r)*(1.-smoothstep(.38,1.03,r));
        ${canal ? `
        // Two curved ribbons spread astern in the boat's moving frame.
        float aft=-dot(wake,uHeading);
        float beam=abs(dot(wake,vec2(-uHeading.y,uHeading.x)));
        float delta=beam-(.185+.239*max(0.,aft)+.031*sin(t*4.2-aft*7.));
        float fade=smoothstep(.05,.52,aft)*(1.-smoothstep(.61,1.79,aft))*(1.-smoothstep(.72,.99,depth));
        float foam=exp(-delta*delta*214.)*fade;
        float train=cos(delta*39.-t*2.)*exp(-delta*delta*23.)*fade;
        d+=vec2(.65*train,.92*foam);
        ` : ''}
        vec2 slope=d*.62+micro*.28;
        float glitter=pow(clamp(.41*slope.x+.55*slope.y,0.,1.),6.);
        float shore=smoothstep(.68,1.12,depth+.02*d.x);
        ${canal ? `
        vec3 jade=mix(vec3(.009,.182,.178),vec3(.015,.353,.321),smoothstep(.05,.79,depth));
        diffuseColor.rgb=mix(jade,vec3(.161,.504,.377),shore);
        ` : city==='chengdu' ? `
        vec3 jade=mix(vec3(.007,.206,.197),vec3(.021,.412,.34),smoothstep(.06,.90,depth));
        diffuseColor.rgb=mix(jade,vec3(.158,.566,.38),shore);
        ` : city==='guangzhou' ? `
        vec3 pearl=mix(vec3(.005,.214,.337),vec3(.022,.447,.474),smoothstep(.06,.92,depth));
        diffuseColor.rgb=mix(pearl,vec3(.12,.60,.512),shore);
        ` : city==='chongqing' ? `
        vec3 teal=mix(vec3(.005,.17,.231),vec3(.014,.38,.381),smoothstep(.08,.93,depth));
        diffuseColor.rgb=mix(teal,vec3(.10,.49,.438),shore);
        ` : river ? `
        vec3 blue=mix(vec3(.014,.147,.398),vec3(.014,.36,.544),smoothstep(.05,.9,depth));
        diffuseColor.rgb=mix(blue,vec3(.078,.55,.644),shore);
        ` : `
        vec3 jade=mix(vec3(.004,.168,.332),vec3(.012,.408,.454),smoothstep(.08,.83,depth));
        diffuseColor.rgb=mix(jade,vec3(.13,.66,.54),shore);
        `}
        diffuseColor.rgb*=1.-.36*(1.-smoothstep(.16,.48,r));
        diffuseColor.rgb+=vec3(.003,.022,.03)*slope.x;
      `)
      .replace('#include <normal_fragment_maps>', `
        #include <normal_fragment_maps>
        normal=normalize(normal+vec3(slope.x*.045,slope.y*.066,0.));
      `)
      .replace('#include <opaque_fragment>', `
        ${canal ? `
          // A broad sky highlight leaves the jade river legible at grazing angles.
          vec3 shineTerm=reflectedLight.directSpecular+reflectedLight.indirectSpecular;
          outgoingLight+=shineTerm/(1.+6.*shineTerm)-shineTerm;
        ` : ''}
        ${target ? `
          vec4 image=texture2D(uMirror,clamp(mirrorUV + .008*slope, .001,.999));
          float fresnel=pow(1.-clamp(normal.z,0.,1.),3.);
          float reflection=.20+.18*fresnel+.19*uLanterns;
          outgoingLight=outgoingLight*(1.-image.a*reflection)+image.rgb*reflection;
        ` : ''}
        vec2 shine=vec2(.93*p.x-.32*p.y-1.10+.065*slope.x,p.y*.31);
        float glint=max(0.,1.-dot(shine,shine)*2.);
        outgoingLight+=vec3(.94,.348,.060)*uLanterns*glint*glint*(.044+.115*glitter+.049*max(0.,slope.y));
        outgoingLight+=vec3(.35,.63,.70)*glitter*(1.-uLanterns*.7);
        ${canal ? 'outgoingLight+=vec3(.59,.87,.78)*(.45*foam+.13*max(0.,train))*(1.-.32*uLanterns);' : ''}
        #include <opaque_fragment>
      `);
  };
  return { material, seconds, hull, heading, reflect, dispose(){target?.dispose(); material.dispose();} };
}
