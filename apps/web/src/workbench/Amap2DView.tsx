import { useEffect, useMemo, useRef, useState } from 'react';
import type { TripDocument } from '@morrow/web-core';
import { CircleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { errText, staticDemo, type ClientConfig, type Pane } from './shared';

type MapSdk = {
  Map: new (el: HTMLElement, options: Record<string, unknown>) => {
    destroy(): void; setFitView(overlays?: unknown[]): void; add(overlays: unknown[]): void;
  };
  Marker: new (options: Record<string, unknown>) => unknown;
  Polyline: new (options: Record<string, unknown>) => unknown;
  Pixel: new (x: number, y: number) => unknown;
};
declare global {
  interface Window {
    AMap?: MapSdk;
    AMapLoader?: { load(options: { key: string; version: string }): Promise<MapSdk>; reset?(): void };
    _AMapSecurityConfig?: { serviceHost: string };
  }
}

// Share a single in-flight script across mounts. A failed script never fires another load event.
let loading: Promise<MapSdk> | undefined;
function loadAmap(key: string, serviceHost: string): Promise<MapSdk> {
  if (window.AMap) return Promise.resolve(window.AMap);
  if (loading) return loading;
  window._AMapSecurityConfig = { serviceHost };
  let script: HTMLScriptElement | undefined;
  let timeout: number;
  loading = new Promise<MapSdk>((resolve, reject) => {
    const failed = () => reject(new Error('地图加载失败，请检查地图配置与浏览器网络。'));
    timeout = window.setTimeout(failed, 20_000);
    const start = async () => {
      try {
        const sdk = await window.AMapLoader?.load({ key, version: '2.0' });
        if (!sdk?.Map) { failed(); return; }
        resolve(sdk);
      } catch { failed(); }
    };
    if (window.AMapLoader) { void start(); return; }
    script = document.createElement('script');
    script.dataset.amapLoader = 'true';
    script.src = 'https://webapi.amap.com/loader.js';
    script.onload = () => void start();
    script.onerror = failed;
    document.head.append(script);
  }).then(sdk => (window.AMap = sdk), error => {
    script?.remove();
    window.AMapLoader?.reset?.();
    throw error;
  }).finally(() => {
    window.clearTimeout(timeout);
    if (script) { script.onload = null; script.onerror = null; }
    loading = undefined;
  });
  return loading;
}

type Amap2DViewProps = {
  doc: TripDocument; currentDay: TripDocument['core']['days'][number] | undefined;
  clientConfig: ClientConfig | null; mapAvailable: boolean; mobilePane: Pane; assistantOpen: boolean;
  feedback: string; setFeedback: (msg: string) => void;
};

type Stop = { title: string; position: [number, number] } | null;
function mapStops(doc: TripDocument, day: Amap2DViewProps['currentDay']): Stop[] {
  if (!day) return [];
  const details = doc.dayDetails[day.id];
  const visits = new Map(doc.core.visits.map(v => [v.id, v.placeId]));
  const places = new Map(doc.core.places.map(p => [p.id, p]));
  return [details?.anchor, ...day.visitIds.map(id => places.get(visits.get(id)!)), details?.endAnchor]
    .map<Stop>(p => p?.coordinate?.crs === 'GCJ-02' ? { title: p.name, position: [p.coordinate.longitude, p.coordinate.latitude] } : null);
}

function drawStops(amap: MapSdk, map: InstanceType<MapSdk['Map']>, stops: Stop[]) {
  const markers = stops.flatMap(stop => stop ? [new amap.Marker({ ...stop, offset: new amap.Pixel(-8, -20) })] : []);
  if (!markers.length) return;
  // Route facts contain no road geometry. Show only consecutive known endpoints, never bridge a gap.
  const lines = stops.flatMap((to, index) => {
    const from = stops[index - 1];
    return from && to ? [new amap.Polyline({ path: [from.position, to.position], strokeStyle: 'dashed', strokeWeight: 2, showDir: true })] : [];
  });
  map.add([...lines, ...markers]);
  map.setFitView(markers);
}

export function Amap2DView({ doc, currentDay, clientConfig, mapAvailable, mobilePane, assistantOpen, feedback, setFeedback }: Amap2DViewProps) {
  const mapHost = useRef<HTMLDivElement>(null);
  const [mapStatus, setMapStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [retry, setRetry] = useState(0);
  const key = clientConfig?.amapJsKey;
  const serviceHost = clientConfig?.amapServiceHost;
  // Edits and sync replace document objects even when the ordered marker set has not changed.
  const geometry = useMemo(() => mapAvailable ? JSON.stringify(mapStops(doc, currentDay)) : '[]', [mapAvailable, doc, currentDay]);

  useEffect(() => {
    const host = mapHost.current;
    if (staticDemo || assistantOpen || !mapAvailable || !key || !serviceHost || !host || (mobilePane !== 'map' && !host.offsetParent)) return;
    let alive = true;
    let map: InstanceType<MapSdk['Map']> | undefined;
    setMapStatus('loading');
    void loadAmap(key, serviceHost).then(amap => {
      if (!alive) return;
      map = new amap.Map(host, { zoom: 12, viewMode: '2D', resizeEnable: true });
      drawStops(amap, map, JSON.parse(geometry) as Stop[]);
      setMapStatus('ready');
    }).catch((e: unknown) => {
      if (!alive) return;
      map?.destroy(); map = undefined;
      setMapStatus('error'); setFeedback(`地图不可用：${errText(e)}`);
    });
    return () => { alive = false; map?.destroy(); };
  }, [mapAvailable, key, serviceHost, geometry, mobilePane, assistantOpen, retry, setFeedback]);

  if (!mapAvailable) return null;
  return <>
    <div className="map-canvas" data-cursor="map" data-cursor-label="路线" data-status={mapStatus} aria-label="高德地图实际地图区域">
      <div className="absolute inset-0" ref={mapHost} />
      {mapStatus === 'loading' && <div className="map-state relative" role="status"><span className="map-symbol"><span className="status-spinner" /></span><div><h3>载入底图</h3></div></div>}
      {mapStatus === 'error' && <div className="map-state relative" role="status">
        <span className="map-symbol"><CircleAlert /></span>
        <div><h3>地图未显示</h3><p>{feedback.startsWith('地图不可用：') ? feedback : '请检查网络后重试。'}</p>
          <Button variant="outline" size="sm" onClick={() => { setFeedback(''); setRetry(n => n + 1); }}>重试加载地图</Button>
        </div>
      </div>}
    </div>
    {mapStatus === 'ready' && <div className="map-legend"><span><i className="legend-pin" />有坐标的地点</span><span>虚线仅示意行程顺序，不代表实际道路</span><span className="map-source">地图来源：高德地图</span></div>}
  </>;
}
