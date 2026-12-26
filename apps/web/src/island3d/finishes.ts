import type { City } from './cities';
import {
  AdditiveBlending, BufferGeometry, Float32BufferAttribute, MeshLambertMaterial,
  MeshStandardMaterial, ShaderMaterial, Vector3, type IUniform,
} from 'three';

export type Atmosphere = {
  lanterns: IUniform<number>;
  pixelHeight: IUniform<number>;
  lots: IUniform<Vector3[]>;
  path: IUniform<Vector3[]>;
};

export function makeAtmosphere(): Atmosphere {
  return {
    lanterns: { value: 0 },
    pixelHeight: { value: 0 },
    path: { value: Array.from({ length: 10 }, () => new Vector3(50, 50, 0)) },
    lots: { value: Array.from({ length: 8 }, () => new Vector3(50, 50, 0)) },
  };
}

// On severe stalls use the model's baked occlusion and vertex lighting. Keep
// day/night contrast and illuminated windows without per-pixel lighting loops.
export function basicPaint(air: Atmosphere) {
  return new ShaderMaterial({
    vertexColors: true, uniforms: { uLamps: air.lanterns },
    vertexShader: `
      uniform float uLamps;
      varying vec3 vPaint;
      void main() {
        vec3 n = normalize(mat3(modelMatrix) * normal);
        float sun = max(0., dot(n, normalize(vec3(-.7,1.,.4))));
        vec3 sky = mix(vec3(.54,.56,.60), vec3(.10,.14,.27), uLamps);
        vPaint = color.rgb * (sky + sun * mix(vec3(.98,.89,.72),vec3(.25,.27,.48),uLamps));
        vPaint += uLamps * step(.77,uv.y) * mix(vec3(1.,.07,.01),vec3(1.6,.64,.14),step(.85,uv.y));
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
      }`,
    fragmentShader: `
      varying vec3 vPaint;
      void main() {
        gl_FragColor = vec4(vPaint, 1.);
        #include <colorspace_fragment>
      }`,
  });
}

// Each vertex carries roughness and a discrete finish in UV0. The original paint and baked
// occlusion stay in COLOR_0, so a whole building still shares one indexed geometry and draw.
export function paintMaterial(air: Atmosphere, compact: boolean, landscape = false, city: City = 'hangzhou', canton = false, panda?: { x: number; z: number }) {
  const river=city==='shanghai';
  const material = compact
    ? new MeshLambertMaterial({ vertexColors: true })
    : new MeshStandardMaterial({ vertexColors: true });
  material.customProgramCacheKey = () => 'paint/' + Number(compact) + '/' + Number(landscape) + '/' + city + '/' + Number(canton);
  material.onBeforeCompile = program => {
    program.uniforms.uLamps = air.lanterns;
    program.uniforms.uLots = air.lots;
    program.uniforms.uPath = air.path;
    program.vertexShader = 'varying vec2 finishPair; varying vec3 paintedPosition;\n' + program.vertexShader
      .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        finishPair = uv;
        paintedPosition = position;
      `);
    program.fragmentShader = `
      varying vec2 finishPair;
      varying vec3 paintedPosition;
      uniform float uLamps;
      uniform vec3 uLots[8];
      uniform vec3 uPath[10];
      float swatch(float code) { return 1.-step(.04, abs(finishPair.y-code)); }
    ` + program.fragmentShader
      .replace('#include <color_fragment>', `
        #include <color_fragment>
        float gilding = swatch(.6), glass = swatch(.7), silk = swatch(.8), pane = swatch(.9);
        float leaf = swatch(.2), wood = swatch(.3), glaze = swatch(.4)+swatch(.5);
        vec3 p = paintedPosition;
        ${compact ? '' : `
          // The grain is object-space, and follows a stop when its plot moves.
          float pores = fract(52.982 * fract(dot(floor((p.xy + p.zy*.73)*85.), vec2(.0671,.00584))));
          float grain = sin(p.y*115. + 3.*sin(9.*(p.x+p.z)) + pores*1.6);
          diffuseColor.rgb *= 1. + (pores-.5)*(.065*swatch(.1)+.025*leaf) + .065*grain*wood;
        `}
        ${landscape ? `
          if (p.y > .15 && p.y < .81 && uLamps > .05) {
            float warm = 0.;
            for (int i=0; i<10; i++){
              vec2 d=p.xz-uPath[i].xz;
              float f=max(1.-dot(d,d)*1.95,0.);
              warm+=f*f;
            }
            ${city!=='hangzhou' ? '' : `
            // A low pool around the tower stairs and the two bridge approaches.
            vec2 stair = p.xz-vec2(1.66,-1.6);
            vec2 bridge = vec2(abs(p.x)-1.49,p.z-1.65);
            warm+=max(1.-dot(stair,stair)*1.19,0.)*.6+max(1.-dot(bridge,bridge)*2.0,0.)*.48;
            `}
            totalEmissiveRadiance += (vec3(.32,.112,.024)+.25*diffuseColor.rgb)*warm*uLamps*(1.-smoothstep(.29,.8,p.y));
          }
          ${panda ? `
          // The permanent panda is present even on days without a corresponding visit.
          if (leaf > .5 && p.y > .71) {
            vec2 local = p.xz - vec2(${panda.x},${panda.z});
            vec2 paws = vec2(abs(dot(local,vec2(.949,-.315)))-.64,dot(local,vec2(.315,.949))-.52);
            float shadow = .40*(1.-smoothstep(.09,1.133,dot(local,local)));
            shadow += .43*(1.-smoothstep(.015,.176,dot(paws,paws)));
            diffuseColor.rgb *= 1.-shadow;
          }
          ` : ''}
          if (p.y > .18 && p.y < ${river ? '.34' : '.28'} && leaf > .5) {
            float contact = 0.;
            for (int i=0; i<8; i++){
              vec2 delta = (p.xz-uLots[i].xy);
              contact = max(contact, 1.-smoothstep(.14, 1.32, dot(delta,delta)));
            }
            float turf = sin(4.*p.x + 1.3*cos(p.z*6.))*cos(4.7*p.z);
            diffuseColor.rgb *= mix(vec3(1.+.045*turf),vec3(.42,.51,.62),contact);
          }
        ` : ''}
        ${city==='guangzhou' ? `
        float kapok = leaf * smoothstep(.08,.37,diffuseColor.r-diffuseColor.g);
        totalEmissiveRadiance += kapok * diffuseColor.rgb * uLamps * .425;
        ` : ''}
        ${canton ? `
        // Spectral lighting runs along the tower's height, including the crossing steel ribs.
        float band=smoothstep(.19,.36,p.y)*(1.-smoothstep(3.72,3.88,p.y));
        vec3 hue=.51+.49*cos(p.y*1.82+vec3(.51,2.604,4.699));
        totalEmissiveRadiance += uLamps * (pow(hue,vec3(2.3))*(.48+.83*glass)*band
          + vec3(1.5,.12,.028)*silk + vec3(.052,.13,.215)*glass);
        ` : city==='chongqing' || city==='guangzhou' || city==='chengdu' || city==='suzhou' ? `
        float street = fract(39.1*fract(dot(floor(vec2(p.x*4.+p.z*2.,p.y*4.)),vec2(.073,.142))));
        float light = smoothstep(.07+.46*street,.40+.46*street,uLamps);
        totalEmissiveRadiance += pane * vec3(1.68,.65,.10) * light
          + silk * vec3(1.11,.078,.009) * uLamps
          + glass * vec3(.035,.19,.26) * uLamps;
        ` : river ? `
        // A stable threshold for each floor makes windows come on in waves at dusk.
        vec2 cell = floor(vec2(p.x*4. + p.z*3., p.y*7.));
        float shift = fract(52.982 * fract(dot(cell, vec2(.0671,.00584))));
        float dusk = smoothstep(.07+.61*shift,.29+.61*shift,uLamps);
        totalEmissiveRadiance += pane * vec3(1.87,.80,.175) * dusk
          + silk * (vec3(.45,.009,.085)+.22*diffuseColor.rgb) * uLamps
          + glass * (vec3(.027,.136,.32)+vec3(.04,.18,.23)*shift) * uLamps;
        ` : `
        totalEmissiveRadiance += uLamps * (
            pane * vec3(1.68,.61,.106)
          + silk * vec3(1.9,.205,.023)
          + glass * vec3(.42,.196,.061)
        );
        `}
      `)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = finishPair.x;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = .62*gilding + .09*glass;')
      .replace('#include <opaque_fragment>', `
        ${compact ? '' : `
          // A broad overhead softbox rolls across curved lacquer and the edges of the tiles.
          vec3 eye = isOrthographic ? vec3(0.,0.,1.) : normalize(vViewPosition);
          vec3 worldReflection = inverseTransformDirection(reflect(-eye, normal), viewMatrix);
          float rim = pow(1.-clamp(dot(normal,eye),0.,1.),3.);
          float softbox = smoothstep(.66, .98, dot(worldReflection, normalize(vec3(-.32,.9,.21))));
          float polish = .052 + .061*glaze + .1*glass + .17*gilding + .026*leaf;
          vec3 gleam = mix(vec3(1.,.924,.765),vec3(.38,.55,1.),uLamps);
          outgoingLight += gleam * (1.-uLamps*.4) * (rim+.55*softbox) * polish;
          outgoingLight += gilding * vec3(.44,.21,.042) * (.19+softbox);
        `}
        #include <opaque_fragment>
      `);
  };
  return material;
}

// Consolidate the vertices of one light into one soft point. No readback, texture, bloom buffer
// or camera-facing planes on the buildings themselves. Actual panes remain visible on compact.
export function glowGeometry(geometry: BufferGeometry, radius = .17) {
  const uv = geometry.getAttribute('uv');
  const pos = geometry.getAttribute('position');
  const lights: Vector3[] = [];
  for (let i = 0; i < pos.count; i++) {
    if (uv.getY(i) < .76) continue;
    const point = new Vector3().fromBufferAttribute(pos,i);
    if (lights.every(other => other.distanceToSquared(point) > radius*radius)) lights.push(point);
  }
  return new BufferGeometry().setAttribute('position', new Float32BufferAttribute(lights.flatMap(l=>l.toArray()), 3));
}

export function glowMaterial(air: Atmosphere) {
  return new ShaderMaterial({
    uniforms: { uLamps:air.lanterns, uHeight:air.pixelHeight },
    vertexShader: `
      uniform float uHeight;
      void main(){
        vec4 v = modelViewMatrix * vec4(position,1.);
        v.z += .18;
        gl_Position = projectionMatrix * v;
        gl_PointSize = clamp(.31 * uHeight * projectionMatrix[1][1], 2., 128.);
      }`,
    fragmentShader: `
      uniform float uLamps;
      void main(){
        vec2 d = gl_PointCoord - .5;
        float falloff = exp(-22.*dot(d,d));
        gl_FragColor = vec4(1.,.44,.11,falloff * uLamps * .34);
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite:false, blending:AdditiveBlending, toneMapped:false,
  });
}
