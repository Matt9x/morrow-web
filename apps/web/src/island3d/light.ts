import { Color } from 'three';

type Stop = {
  hour:number; x:number; y:number; z:number; key:number; fill:number; rim:number; bounce:number; lamps:number;
  sun:string; sky:string; earth:string; edge:string;
};
const moon = { x:-4,y:7,z:-5, key:1.08, fill:1.20, rim:1.58, bounce:.22, lamps:1,
  sun:'#73adff',sky:'#7c91ed',earth:'#624da4',edge:'#71c8fc' };
const stops: Stop[] = [
  {hour:5,...moon},
  {hour:7,x:-8,y:5.2,z:-1.4,key:2.38,fill:1.79,rim:1.0,bounce:.43,lamps:.23,
    sun:'#ffbd80',sky:'#c8dbff',earth:'#f4ada7',edge:'#ffdbad'},
  {hour:10,x:-6,y:10,z:4,key:2.45,fill:1.39,rim:1.24,bounce:.34,lamps:.025,
    sun:'#fff1d6',sky:'#d4e9ff',earth:'#ffcfb2',edge:'#bcecff'},
  {hour:14,x:5.3,y:11,z:4,key:2.5,fill:1.46,rim:1.1,bounce:.34,lamps:.025,
    sun:'#fff1d6',sky:'#d4ecff',earth:'#ffd1b2',edge:'#c8f7ff'},
  {hour:17.5,x:8.8,y:4.3,z:1,key:2.78,fill:1.62,rim:1.42,bounce:.36,lamps:.59,
    sun:'#ff9852',sky:'#c8bdf2',earth:'#ee988c',edge:'#ffc589'},
  {hour:19.6,...moon},
];

export function lightAt(hour:number) {
  const b = stops.findIndex(s=>s.hour>=hour);
  const right = b<0?stops[stops.length-1]:stops[b];
  const left = b<=0?right:stops[b-1];
  const t = left===right?0:(hour-left.hour)/(right.hour-left.hour);
  const blend=(k:'x'|'y'|'z'|'key'|'fill'|'rim'|'lamps'|'bounce')=>left[k]+(right[k]-left[k])*t;
  const mix=(k:'sun'|'sky'|'earth'|'edge')=>new Color(left[k]).lerp(new Color(right[k]),t);
  return { x:blend('x'),y:blend('y'),z:blend('z'),key:blend('key'),fill:blend('fill'),
    rim:blend('rim'),lamps:blend('lamps'),bounce:blend('bounce'),sun:mix('sun'),sky:mix('sky'),earth:mix('earth'),edge:mix('edge') };
}
