import { useEffect, useState } from 'react';
import { CloudOff, CloudRain, CloudSun } from 'lucide-react';
import { classifyIndoorOutdoor } from '@morrow/amap';
import { isLocked, readProtection, tripClock } from '@morrow/web-core';
import type { TripDocument } from '@morrow/web-core';
import { Button } from '@/components/ui/button';
import { alignForecastToDate, fetchCityWeather, type WeatherDayView, type WeatherFetchOptions } from '../providers/weather';
import './weather-banner.css';

export type WeatherRepairRequest = { visitId?: string; occasion: 'rain' | 'fatigue' | 'add'; dayId?: string };

export type DayRainTarget = {
  /** Unlocked, non-completed, confirmed-outdoor stop count on this day. */
  outdoorCount: number;
  outdoorNames: string[];
  /** First unlocked outdoor visit id (used by 一键室内改程). */
  firstOutdoorVisitId?: string;
  /** Preferred manual rain target: first unlocked outdoor, else first unlocked non-mustVisit stop on the day. */
  fallbackVisitId?: string;
  dayId?: string;
};

/**
 * Computes unlocked outdoor stops for a specific day using AMap's classifyIndoorOutdoor classifier.
 * Locked (incl. completed) visits are never counted or preselected; unlabeled environment stops are not fabricated as outdoor.
 */
export function selectRainTargetForDay(doc: TripDocument, date: string): DayRainTarget {
  const day = doc.core.days.find(d => d.date === date);
  if (!day) return { outdoorCount: 0, outdoorNames: [] };
  const outdoorVisits: Array<{ id: string; name: string }> = [];
  const unlockedFallback: string[] = [];
  for (const visitId of day.visitIds) {
    const visit = doc.core.visits.find(v => v.id === visitId);
    if (!visit) continue;
    const meta = doc.visitDetails[visit.id];
    const protection = readProtection(meta?.protection);
    if (isLocked(meta?.protection) || protection?.reason === 'completed') continue;
    const candidate = doc.placeDetails[visit.placeId];
    const corePlace = doc.core.places.find(p => p.id === visit.placeId);
    const kind = candidate?.indoorOutdoor ?? classifyIndoorOutdoor(candidate?.category ?? null, candidate?.typecode ?? null, candidate?.name ?? corePlace?.name ?? visit.title);
    if (kind === 'outdoor') outdoorVisits.push({ id: visit.id, name: visit.title });
    if (!meta?.mustVisit) unlockedFallback.push(visit.id);
  }
  return {
    outdoorCount: outdoorVisits.length,
    outdoorNames: outdoorVisits.map(v => v.name),
    ...(outdoorVisits[0] ? { firstOutdoorVisitId: outdoorVisits[0].id } : {}),
    ...(outdoorVisits[0]?.id ?? unlockedFallback[0] ? { fallbackVisitId: outdoorVisits[0]?.id ?? unlockedFallback[0] } : {}),
    dayId: day.id,
  };
}

/** Pure builder for the Repair jump payload (occasion rain + preselected visit + day). */
export function rainRepairRequestFor(target: DayRainTarget, manual = false): WeatherRepairRequest {
  return {
    visitId: manual ? target.fallbackVisitId : (target.firstOutdoorVisitId ?? target.fallbackVisitId),
    occasion: 'rain',
    ...(target.dayId ? { dayId: target.dayId } : {}),
  };
}

export type WeatherBannerProps = {
  view: WeatherDayView | null;
  loading?: boolean;
  timeZone: string;
  target: DayRainTarget;
  variant: 'today' | 'workbench';
  showManualShortcut?: boolean;
  onOpenRainRepair: (request: WeatherRepairRequest) => void;
};

function fetchedClock(iso: string, timeZone: string): string {
  return tripClock(iso, timeZone) || iso;
}

export function WeatherBanner({
  view, loading = false, timeZone, target, variant, showManualShortcut = false, onOpenRainRepair,
}: WeatherBannerProps) {
  const denseClass = variant === 'workbench' ? ' is-workbench' : '';

  if (!view) {
    return (
      <div className={`weather-banner is-loading${denseClass}`} data-weather-kind="loading" role="status" aria-live="polite">
        <CloudSun aria-hidden="true" /><span>{loading ? '正在获取可选天气实况，行程信息可直接使用…' : '天气信息准备中…'}</span>
      </div>
    );
  }

  if (view.kind === 'rain') {
    const namesPreview = target.outdoorNames.slice(0, 3).join('、');
    return (
      <section className={`weather-banner is-rain${denseClass}`} data-weather-kind="rain" aria-label="当日实测有雨提醒">
        <div className="weather-banner-main">
          <CloudRain className="weather-banner-icon" aria-hidden="true" />
          <div className="weather-banner-copy">
            <p className="weather-banner-title">
              <strong>实测预报有雨：{view.weatherText}</strong>
              {view.tempRangeText && <span className="weather-banner-temp num">{view.tempRangeText}</span>}
            </p>
            {view.windText && <p className="weather-banner-detail">{view.windText}</p>}
            <p className="weather-banner-source">
              {view.sourceLabel} · <time dateTime={view.fetchedAt} title={view.fetchedAt}>获取于 {fetchedClock(view.fetchedAt, timeZone)}</time>
              {view.reportTime ? ` · 预报发布 ${view.reportTime}` : ''} · 时区 {timeZone}
            </p>
            <p className="weather-banner-outdoor">
              {target.outdoorCount > 0
                ? `当日仍有 ${target.outdoorCount} 个未锁定户外站点${namesPreview ? `（${namesPreview}${target.outdoorNames.length > 3 ? ' 等' : ''}）` : ''}`
                : '当日暂无已标注的未锁定户外站点（可在面板中手动选择调整对象）'}
            </p>
          </div>
        </div>
        <div className="weather-banner-actions">
          <Button type="button" variant="default" className="weather-rain-btn" onClick={() => onOpenRainRepair(rainRepairRequestFor(target))}>
            一键室内改程
          </Button>
          <span className="weather-action-hint">{target.firstOutdoorVisitId ? '预选首个未锁定户外站' : '面板内选择站点'} · 支持离线比选</span>
        </div>
      </section>
    );
  }

  if (view.kind === 'fair') {
    return (
      <div className={`weather-banner is-fair${denseClass}`} data-weather-kind="fair" aria-label="当日天气预报（非雨天）">
        <CloudSun aria-hidden="true" />
        <span className="weather-fair-summary"><strong>{view.weatherText}</strong>{view.tempRangeText ? ` · ${view.tempRangeText}` : ' · 气温未返回'}</span>
        <span className="weather-banner-source">
          {view.sourceLabel} · <time dateTime={view.fetchedAt} title={view.fetchedAt}>获取 {fetchedClock(view.fetchedAt, timeZone)}</time>
        </span>
      </div>
    );
  }

  const isDemo = view.kind === 'offline' && view.code === 'STATIC_DEMO';
  const dataKind = view.kind;
  let statusText = '';
  let detailText = '';
  if (view.kind === 'out-of-window') {
    const dates = view.availableDates;
    statusText = '未获取该日实测天气：超出 4 天预报窗口';
    detailText = dates.length
      ? `当前实测预报仅覆盖 ${dates[0]} 至 ${dates.at(-1)}，不借用其他日期天气 · ${view.sourceLabel}`
      : `本次预报未返回日期列表 · ${view.sourceLabel}`;
  } else if (view.kind === 'unavailable') {
    statusText = '未获取实测天气（天气服务暂不可用）';
    detailText = view.reason;
  } else {
    statusText = isDemo ? '示例演示：未连接实时天气' : '未获取实测天气';
    detailText = view.code === 'NO_MAP_CHANNEL'
      ? '未配置高德地图 Key 且本机网关未启用，以下行程可直接浏览或手动改程。'
      : view.reason;
  }

  return (
    <section className={`weather-banner is-unavailable${isDemo ? ' is-demo' : ''}${denseClass}`} data-weather-kind={dataKind} aria-label="当日天气状态（未获取实测天气）" role="status">
      <div className="weather-unavailable-copy">
        <p className="weather-unavailable-title"><CloudOff aria-hidden="true" /><span>{statusText}</span></p>
        <p className="weather-banner-source">{detailText}</p>
        {isDemo && <p className="weather-banner-source">示例演示说明：静态 Demo 不发起天气请求，下方快捷入口用于体验雨天改程交互。</p>}
      </div>
      {showManualShortcut && (
        <div className="weather-banner-actions">
          <Button type="button" variant="ghost" className="weather-manual-btn" onClick={() => onOpenRainRepair(rainRepairRequestFor(target, true))}>
            现场变天 / 下雨了 → 快速换室内
          </Button>
          <span className="weather-action-hint">手动入口 · 离线可用 · 不改动锁定项</span>
        </div>
      )}
    </section>
  );
}

export type WeatherBannerContainerProps = {
  doc: TripDocument;
  date: string;
  variant: 'today' | 'workbench';
  weatherOptions?: Omit<WeatherFetchOptions, 'signal'>;
  onOpenRepair: (request: WeatherRepairRequest) => void;
  showManualShortcut?: boolean;
};

/** Connected weather banner that fetches a city forecast once (30m cache) and aligns per viewed day.date locally. */
export function WeatherBannerContainer({
  doc, date, variant, weatherOptions = {}, onOpenRepair, showManualShortcut = false,
}: WeatherBannerContainerProps) {
  const city = doc.request.city || '';
  const timeZone = doc.core.trip.timeZone || 'Asia/Shanghai';
  const directKey = weatherOptions.directKey?.trim() || '';
  const gatewayReady = Boolean(weatherOptions.gatewayReady);
  const csrfToken = weatherOptions.csrfToken ?? '';
  const staticDemo = Boolean(weatherOptions.staticDemo);
  const offlineFlag = Boolean(weatherOptions.offline);
  const needsFetch = Boolean(city) && !staticDemo && !offlineFlag && Boolean(directKey || gatewayReady);

  const [state, setState] = useState<{ date: string; view: WeatherDayView | null; loading: boolean }>(() => {
    const initial = fetchCityWeatherSyncPlaceholder(staticDemo, offlineFlag, Boolean(directKey || gatewayReady));
    return { date, view: initial, loading: !initial };
  });

  useEffect(() => {
    if (!needsFetch) {
      setState({ date, view: offlineViewFor(staticDemo, offlineFlag), loading: false });
      return;
    }
    const controller = new AbortController();
    let active = true;
    setState(prev => ({ date, view: prev.date === date ? prev.view : null, loading: true }));
    void fetchCityWeather(city, {
      directKey: directKey || null, gatewayReady, csrfToken, staticDemo, signal: controller.signal,
    }).then(result => {
      if (active && !controller.signal.aborted) setState({ date, view: alignForecastToDate(result, date), loading: false });
    }, () => {
      if (active && !controller.signal.aborted) {
        setState({ date, view: { kind: 'unavailable', code: 'WEATHER_QUERY_FAILED', reason: '天气查询未完成，未获取实测天气。' }, loading: false });
      }
    });
    return () => { active = false; controller.abort(); };
  }, [needsFetch, city, date, directKey, gatewayReady, csrfToken, staticDemo, offlineFlag]);

  const target = selectRainTargetForDay(doc, date);
  return (
    <WeatherBanner
      view={state.view}
      loading={state.loading}
      timeZone={timeZone}
      target={target}
      variant={variant}
      showManualShortcut={showManualShortcut}
      onOpenRainRepair={onOpenRepair}
    />
  );
}

function offlineViewFor(staticDemo: boolean, offlineFlag: boolean): WeatherDayView {
  if (staticDemo) return { kind: 'offline', code: 'STATIC_DEMO', reason: '静态示例模式不请求在线天气，可手动体验下雨改程。' };
  if (offlineFlag) return { kind: 'offline', code: 'OFFLINE', reason: '当前离线，未请求在线天气。' };
  return { kind: 'offline', code: 'NO_MAP_CHANNEL', reason: '未配置高德地图 Key，且本机网关未启用在线地图。' };
}

function fetchCityWeatherSyncPlaceholder(staticDemo: boolean, offlineFlag: boolean, hasChannel: boolean): WeatherDayView | null {
  if (!hasChannel || staticDemo || offlineFlag) return offlineViewFor(staticDemo, offlineFlag);
  return null;
}
