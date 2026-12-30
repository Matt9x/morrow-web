import { useEffect, useRef, useState } from 'react';
import type { TripDocument } from '@morrow/web-core';
import type { Edition } from '../editions/Edition';
import { CircleAlert } from 'lucide-react';
import { errText, staticDemo, type ClientConfig, type Pane } from './shared';

type MapSdk = { Map: new (el: HTMLElement, options: Record<string, unknown>) => { destroy(): void; setFitView?(overlays?: unknown[]): void; add?(overlays: unknown[]): void; remove?(overlays: unknown[]): void }; Marker: new (options: Record<string, unknown>) => unknown; Polyline: new (options: Record<string, unknown>) => unknown; Pixel: new (x: number, y: number) => unknown };
declare global { interface Window { AMap?: MapSdk; AMapLoader?: { load(options: { key: string; version: string }): Promise<MapSdk> }; _AMapSecurityConfig?: { serviceHost: string }; } }

type Amap2DViewProps = {
  doc: TripDocument; currentDay: TripDocument['core']['days'][number] | undefined;
  clientConfig: ClientConfig | null; mapAvailable: boolean; mobilePane: Pane; assistantOpen: boolean;
  view: Edition; feedback: string; setFeedback: (msg: string) => void;
};

export function Amap2DView(props: Amap2DViewProps) {
  const { doc, currentDay, clientConfig, mapAvailable, mobilePane, assistantOpen, view, feedback, setFeedback } = props;
  const mapHost = useRef<HTMLDivElement>(null);
  const mapRef = useRef<InstanceType<MapSdk['Map']> | null>(null);
  const [mapStatus, setMapStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');

  useEffect(() => {
    if (staticDemo || assistantOpen || !mapAvailable || !clientConfig?.amapJsKey || !doc || !mapHost.current || (mobilePane !== 'map' && !mapHost.current.offsetParent)) return;
    let alive = true;
    const start = async () => {
      if (!window.AMap) await new Promise<void>((resolve, reject) => {
        const existing = document.querySelector<HTMLScriptElement>('script[data-amap-loader]');
        const loaded = async () => {
          if (!window.AMapLoader) { reject(new Error('地图加载器未能初始化。')); return; }
          try { window.AMap = await window.AMapLoader.load({ key: clientConfig.amapJsKey!, version: '2.0' }); resolve(); }
          catch { reject(new Error('地图服务暂不可用。请检查地图配置与浏览器网络。')); }
        };
        if (existing) {
          if (window.AMapLoader) { void loaded(); return; }
          existing.addEventListener('load', () => void loaded(), { once: true }); existing.addEventListener('error', () => reject(new Error('地图服务暂不可用。')), { once: true }); return;
        }
        window._AMapSecurityConfig = { serviceHost: clientConfig.amapServiceHost };
        const script = document.createElement('script'); script.dataset.amapLoader = 'true'; script.src = 'https://webapi.amap.com/loader.js';
        script.onload = () => void loaded(); script.onerror = () => reject(new Error('地图加载失败。请检查地图配置与浏览器网络。')); document.head.append(script);
      });
      if (!alive || !mapHost.current || !window.AMap) return;
      mapRef.current?.destroy();
      const amap = window.AMap;
      if (!amap) throw new Error('地图服务暂不可用。');
      const map = new amap.Map(mapHost.current, { zoom: 12, viewMode: '2D', resizeEnable: true }); mapRef.current = map;
      const positions = currentDay?.visitIds.flatMap((visitId) => {
        const visit = doc.core.visits.find((v) => v.id === visitId);
        if (!visit) return [];
        const place = doc.core.places.find((p) => p.id === visit.placeId);
        return place?.coordinate?.crs === 'GCJ-02' ? [{ position: [place.coordinate.longitude, place.coordinate.latitude], title: place.name }] : [];
      }) ?? [];
      if (positions.length) {
        const markers = positions.map((p) => new amap.Marker({ position: p.position, title: p.title, offset: new amap.Pixel(-8, -20) })); map.add?.(markers); map.setFitView?.(markers);
      }
    };
    setMapStatus('loading');
    void start().then(() => { if (alive) setMapStatus('ready'); }).catch((e: unknown) => { if (alive) { setMapStatus('error'); setFeedback(`地图不可用：${errText(e)}`); } });
    return () => { alive = false; mapRef.current?.destroy(); mapRef.current = null; };
  }, [mapAvailable, clientConfig, doc, currentDay?.id, mobilePane, assistantOpen, view]);

  return (<>
            {mapAvailable && <><div className="map-canvas" data-cursor="map" data-cursor-label="路线" data-status={mapStatus} ref={mapHost} aria-label="高德地图实际地图区域">
              {mapAvailable && mapStatus === 'loading' && <div className="map-state" role="status"><span className="map-symbol"><span className="status-spinner" /></span><div><h3>载入底图</h3></div></div>}
              {mapAvailable && mapStatus === 'error' && <div className="map-state" role="status"><span className="map-symbol"><CircleAlert /></span><div><h3>地图未显示</h3><p>{feedback.startsWith('地图不可用：') ? feedback : '可重试'}</p></div></div>}
            </div>
            {mapAvailable && mapStatus === 'ready' && <div className="map-legend"><span><i className="legend-pin" />有坐标的地点</span><span><i className="legend-hollow" />缺少坐标</span><span className="map-source">地图来源：高德地图</span></div>}</>}
  </>);
}
