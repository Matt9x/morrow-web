/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { BufferGeometry, Float32BufferAttribute } from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { describe, expect, it } from 'vitest';
import { lightAt } from './light';
import { glowGeometry } from './finishes';

describe('Island lighting and Blender vertex finishes', () => {
  it('keeps lamps dim at noon, warms them before dusk, and keeps midnight continuous', () => {
    const noon=lightAt(12);
    const sunset=lightAt(17.6);
    const midnight=lightAt(0);
    expect(noon.lamps).toBeLessThan(.05);
    expect(sunset.lamps).toBeGreaterThan(.5);
    expect(midnight.lamps).toBeGreaterThan(sunset.lamps);
    expect(sunset.sun.r).toBeGreaterThan(sunset.sun.b);
    expect(midnight.sun.b).toBeGreaterThan(midnight.sun.r);
    expect(noon.key).toBeGreaterThan(midnight.key);
    expect(lightAt(24)).toEqual(midnight);
    for (const hour of [5,7,10,14,17.5,19.6]) {
      expect(lightAt(hour-.0001).lamps).toBeCloseTo(lightAt(hour+.0001).lamps,3);
    }
  });

  it.each(['hangzhou','shanghai','chongqing','guangzhou','chengdu','suzhou'])('decodes both LODs and checks packed roughness, lamp and finish data for %s', async city => {
    const data=readFileSync(new URL(`./assets/${city}.glb`,import.meta.url));
    expect(data.toString('ascii',0,4)).toBe('glTF');
    expect(data.readUInt32LE(8)).toBe(data.length);
    const end=20+data.readUInt32LE(12);
    const doc=JSON.parse(data.toString('utf8',20,end));
    await MeshoptDecoder.ready;
    const floats=(id:number) => {
      const accessor=doc.accessors[id];
      const v=doc.bufferViews[accessor.bufferView].extensions.EXT_meshopt_compression;
      const output=new Uint8Array(v.byteStride*v.count);
      expect(accessor.componentType).toBe(5126);
      MeshoptDecoder.decodeGltfBuffer(output,v.count,v.byteStride,
        data.subarray(end+8+v.byteOffset,end+8+v.byteOffset+v.byteLength),v.mode);
      return new Float32Array(output.buffer);
    };
    const ids=new Set<string>();
    for (const mesh of doc.meshes) {
      const {POSITION,TEXCOORD_0}=mesh.primitives[0].attributes;
      const uv=floats(TEXCOORD_0);
      const paint=new Set<number>();
      let valid=true;
      for(let i=0;i<uv.length;i+=2) {
        valid &&= uv[i]>.12 && uv[i]<.9 && Math.abs(uv[i+1]*10-Math.round(uv[i+1]*10))<.002;
        paint.add(Math.round(uv[i+1]*10));
      }
      expect(valid,mesh.name).toBe(true);
      ids.add(mesh.name);
      const name=mesh.name.replace(/^Lite_/,'');
      if (['home','tea','station','Leifeng','Junk','museum'].includes(name)) {
        expect(paint.has(9),mesh.name+' has lit windows').toBe(true);
        expect(paint.has(8),mesh.name+' has lanterns').toBe(true);
      }
      if (['Bund','Ferry','Skyline','Gallery','Pier','Hongya','Liziba','Qiansimen','Cabin','Arcade','TramStop','Tram','Teahouse','Lanes','JinBridge','Wupeng','Yunyan','GardenCourt','Pingjiang','MoonBridge'].includes(name)) {
        expect(paint.has(9),mesh.name+' has lit windows').toBe(true);
      }
      if (name==='Pearl') expect(paint.has(8)).toBe(true);
      if (name==='Ground') {
        const ground=new BufferGeometry();
        ground.setAttribute('position',new Float32BufferAttribute(floats(POSITION),3));
        ground.setAttribute('uv',new Float32BufferAttribute(uv,2));
        const lamps=glowGeometry(ground,.29);
        const count=lamps.getAttribute('position').count;
        if(city==='hangzhou') expect(count).toBe(10);
        else expect(count).toBeGreaterThanOrEqual(7);
        ground.dispose(); lamps.dispose();
      }
    }
    expect(ids.size).toBe({hangzhou:26,shanghai:28,chongqing:34,guangzhou:32,chengdu:30,suzhou:28}[city]);
    if(city==='suzhou') for(const id of ['Ground','River','Willows','Yunyan','GardenCourt','Pingjiang','MoonBridge','Wupeng','Quay','Pennant','TeaShop','Grove','SilkHall','Residence']) {
      expect(ids.has(id),id).toBe(true);
    }
    if(city==='chengdu') for(const id of ['Ground','River','Garden','Bamboo','Teahouse','Lanes','Gaiwan','Panda','Eyes','JinBridge','Pennant','Park','Inn','Hall','House']) {
      expect(ids.has(id),id).toBe(true);
    }
    if(city==='guangzhou') for(const id of ['Ground','River','Trees','Skyline','Canton','Arcade','Haixin','Kapok','Blossom','Tram','TramStop','Pennant','Banyan','Museum','DimSum','Xiguan']) {
      expect(ids.has(id),id).toBe(true);
    }
    if (city==='chongqing') for(const id of ['River','Ridge','Hongya','Liziba','Train','Viaduct','Cabin','Pylon','Cables','Qiansimen','TeaHouse','Lodge','Monument','Garden','Skyline','Pennant','Ground']) {
      expect(ids.has(id),id).toBe(true);
    }
    if (city==='shanghai') for(const id of ['River','Pearl','Ferry','Pier','Bund','Skyline','Shikumen','Cafe','Station','Park','Gallery','Trees','Pennant','Ground']) {
      expect(ids.has(id),id).toBe(true);
    }
    for(const id of ids) if(!id.startsWith('Lite_')) expect(ids.has('Lite_'+id)).toBe(true);
  });
});
