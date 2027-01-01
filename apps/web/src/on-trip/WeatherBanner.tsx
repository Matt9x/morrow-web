import { useEffect, useMemo, useState } from 'react';
import { CloudOff, CloudRain, CloudSun } from 'lucide-react';
import { classifyIndoorOutdoor } from '@morrow/amap';
import { tripClock } from '@morrow/web-core';
import type { TripDocument } from '@morrow/web-core';
import { Button } from '@/components/ui/button';
import { canRepairTargetForOccasion } from '../family-repair/assess';
import { alignForecastToDate, fetchCityWeather, type WeatherDayView, type WeatherFetchOptions } from '../providers/weather';
import './weather-banner.css';

export type WeatherRepairRequest = { visitId?: string; occasion: 'rain' | 'fatigue' | 'add'; dayId?: string };

export type DayRainTarget = {
  /** Count of unlocked, non-completed, non-mustVisit (Repair-eligible) outdoor stops on this day. */
  outdoorCount: number;
  outdoorNames: string[];
  /** First eligible outdoor visit id (used by 一键室内改程). */
  firstOutdoorVisitId?: string;
  /** Fallback manual target: first eligible outdoor, else first Repair-eligible stop on the day. */
  fallbackVisitId?: string;
  dayId?: string;
};

/**
 * Computes Repair-eligible outdoor stops for a day. Reuses canRepairTargetForOccasion(doc, id, 'rain')
 * so locked/completed, mustVisit flag and request.mustVisit names are never preselected, matching Repair's own rules.
 * When preferredVisitIds is given (e.g. TodayView current/next non-past order), matching stops are ranked first.
 */
export function selectRainTargetForDay(doc: TripDocument, date: string, preferredVisitIds?: readonly string[]): DayRainTarget {
  const day = doc.core.days.find(d => d.date === date);
  if (!day) return { outdoorCount: 0, outdoorNames: [] };
  const preferredRank = new Map<string, number>();
  preferredVisitIds?.forEach((id, idx) => { if (!preferredRank.has(id)) preferredRank.set(id, idx); });

  const outdoorCandidates: Array<{ id: string; name: string; pref: number; dayIndex: number }> = [];
  const otherCandidates: Array<{ id: string; pref: number; dayIndex: number }> = [];
  day.visitIds.forEach((visitId, dayIndex) => {
    const visit = doc.core.visits.find(v => v.id === visitId);
    if (!visit || !canRepairTargetForOccasion(doc, visit.id, 'rain')) return;
    const candidate = doc.placeDetails[visit.placeId];
    const corePlace = doc.core.places.find(p => p.id === visit.placeId);
    const kind = candidate?.indoorOutdoor ?? classifyIndoorOutdoor(candidate?.category ?? null, candidate?.typecode ?? null, candidate?.name ?? corePlace?.name ?? visit.title);
    const pref = preferredRank.get(visit.id) ?? Number.MAX_SAFE_INTEGER;
    if (kind === 'outdoor') outdoorCandidates.push({ id: visit.id, name: visit.title, pref, dayIndex });
    else otherCandidates.push({ id: visit.id, pref, dayIndex });
  });
  const byPref = (a: { pref: number; dayIndex: number }, b: { pref: number; dayIndex: number }) => a.pref - b.pref || a.dayIndex - b.dayIndex;
  outdoorCandidates.sort(byPref);
  otherCandidates.sort(byPref);

  const firstOutdoorId = outdoorCandidates[0]?.id;
  const firstFallbackId = firstOutdoorId ?? otherCandidates[0]?.id;
  return {
    outdoorCount: outdoorCandidates.length,
    outdoorNames: outdoorCandidates.map(v => v.name),
    ...(firstOutdoorId ? { firstOutdoorVisitId: firstOutdoorId } : {}),
    ...(firstFallbackId ? { fallbackVisitId: firstFallbackId } : {}),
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
  busy?: boolean;
  onOpenRainRepair: (request: WeatherRepairRequest) => void;
};

function fetchedClock(iso: string, timeZone: string): string {
  return tripClock(iso, timeZone) || iso;
}

/** Current browser online state (`!navigator.onLine`), safe for SSR / non-browser environments. */
export function browserOfflineNow(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/** Subscribe to window online/offline transitions and return an unsubscribe cleanup. */
export function subscribeBrowserOffline(onChange: (offline: boolean) => void, target?: EventTarget): () => void {
  const eventTarget = target ?? (typeof window !== 'undefined' ? window : undefined);
  if (!eventTarget) return () => undefined;
  const handleOffline = () => onChange(true);
  const handleOnline = () => onChange(false);
  eventTarget.addEventListener('offline', handleOffline);
  eventTarget.addEventListener('online', handleOnline);
  return () => {
    eventTarget.removeEventListener('offline', handleOffline);
    eventTarget.removeEventListener('online', handleOnline);
  };
}

/** React hook for live offline state: initialized from !navigator.onLine and kept in sync with online/offline events. */
export function useBrowserOffline(): boolean {
  const [offline, setOffline] = useState(browserOfflineNow);
  useEffect(() => {
    setOffline(browserOfflineNow());
    return subscribeBrowserOffline(setOffline);
  }, []);
  return offline;
}

export function WeatherBanner({
  view, loading = false, timeZone, target, variant, showManualShortcut = false, busy = false, onOpenRainRepair,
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
                : '当日暂无未锁定可调整的户外站点（可在面板中手动选择调整对象）'}
            </p>
          </div>
        </div>
        <div className="weather-banner-actions">
          <Button type="button" variant="default" className="weather-rain-btn" disabled={busy} onClick={() => onOpenRainRepair(rainRepairRequestFor(target))}>
            一键室内改程
          </Button>
          <span className="weather-action-hint">{target.firstOutdoorVisitId ? '预选可调整的未锁定户外站' : '面板内选择站点'} · 支持离线比选</span>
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
    statusText = view.code === 'INVALID_CITY' ? '未获取实测天气：缺少城市名称' : '未获取实测天气（天气服务暂不可用）';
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
        {isDemo && <p className="weather-banner-source">
          {showManualShortcut
            ? '示例演示说明：静态 Demo 不发起天气请求，下方快捷入口用于体验雨天改程交互。'
            : variant === 'today'
              ? '示例演示说明：静态 Demo 不发起天气请求，可使用下方「现场下雨换室内」体验改程交互。'
              : '示例演示说明：静态 Demo 不发起天气请求，可直接浏览行程或手动调整站点。'}
        </p>}
      </div>
      {showManualShortcut && (
        <div className="weather-banner-actions">
          <Button type="button" variant="ghost" className="weather-manual-btn" disabled={busy} onClick={() => onOpenRainRepair(rainRepairRequestFor(target, true))}>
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
  busy?: boolean;
  /** Optional priority order of visit ids (e.g. TodayView current/next non-past order) for rain target selection. */
  preferredVisitIds?: readonly string[];
};

/** Deterministic non-network view used both before effects run (SSR/first render) and for non-fetch branches. */
export function nonFetchWeatherView(input: { staticDemo: boolean; offline: boolean; hasChannel: boolean; hasCity: boolean }): WeatherDayView {
  if (input.staticDemo) return { kind: 'offline', code: 'STATIC_DEMO', reason: '静态示例模式不请求在线天气，可手动体验下雨改程。' };
  if (input.offline) return { kind: 'offline', code: 'OFFLINE', reason: '当前离线，未请求在线天气。' };
  if (input.hasChannel && !input.hasCity) return { kind: 'unavailable', code: 'INVALID_CITY', reason: '缺少有效的城市名称，未查询天气。' };
  return { kind: 'offline', code: 'NO_MAP_CHANNEL', reason: '未配置高德地图 Key，且本机网关未启用在线地图。' };
}

/** Pure scope guard: a cached state entry is only rendered for the exact city+date scope that produced it. */
export function resolveScopeWeatherView(
  state: { key: string; view: WeatherDayView | null }, scopeKey: string, fallback: WeatherDayView | null,
): WeatherDayView | null {
  return state.key === scopeKey ? state.view : fallback;
}

export function resolveScopeLoading(state: { key: string; loading: boolean }, scopeKey: string, needsFetch: boolean): boolean {
  return state.key === scopeKey ? state.loading : needsFetch;
}

/** Pure assembly of fetch options passed by WeatherBannerContainer into fetchCityWeather (preserves injected deps). */
export function buildContainerWeatherOptions(
  base: Omit<WeatherFetchOptions, 'signal'> | undefined,
  resolved: { directKey: string | null; gatewayReady: boolean; csrfToken: string; staticDemo: boolean; signal: AbortSignal },
): WeatherFetchOptions {
  return {
    directKey: resolved.directKey || null,
    gatewayReady: resolved.gatewayReady,
    csrfToken: resolved.csrfToken,
    staticDemo: resolved.staticDemo,
    ...(base?.fetchImpl ? { fetchImpl: base.fetchImpl } : {}),
    ...(base?.fetchDirectWeather ? { fetchDirectWeather: base.fetchDirectWeather } : {}),
    ...(base?.now ? { now: base.now } : {}),
    signal: resolved.signal,
  };
}

/** Connected weather banner that fetches a city forecast once (30m cache) and aligns per viewed day.date locally. */
export function WeatherBannerContainer({
  doc, date, variant, weatherOptions = {}, onOpenRepair, showManualShortcut = false, busy = false, preferredVisitIds,
}: WeatherBannerContainerProps) {
  const city = (doc.request.city || '').trim();
  const timeZone = doc.core.trip.timeZone || 'Asia/Shanghai';
  const directKey = weatherOptions.directKey?.trim() || '';
  const gatewayReady = Boolean(weatherOptions.gatewayReady);
  const csrfToken = weatherOptions.csrfToken ?? '';
  const staticDemo = Boolean(weatherOptions.staticDemo);
  const offlineFlag = Boolean(weatherOptions.offline);
  const hasChannel = Boolean(directKey || gatewayReady);
  const needsFetch = Boolean(city) && !staticDemo && !offlineFlag && hasChannel;

  const scopeKey = `${city}\u0000${date}`;
  const nonFetchView = useMemo(
    () => nonFetchWeatherView({ staticDemo, offline: offlineFlag, hasChannel, hasCity: Boolean(city) }),
    [staticDemo, offlineFlag, hasChannel, city],
  );
  const [state, setState] = useState<{ key: string; view: WeatherDayView | null; loading: boolean }>(() => ({
    key: scopeKey, view: needsFetch ? null : nonFetchView, loading: needsFetch,
  }));

  useEffect(() => {
    if (!needsFetch) {
      setState({ key: scopeKey, view: nonFetchView, loading: false });
      return;
    }
    const controller = new AbortController();
    let active = true;
    setState(prev => ({ key: scopeKey, view: prev.key === scopeKey ? prev.view : null, loading: true }));
    void fetchCityWeather(city, buildContainerWeatherOptions(weatherOptions, {
      directKey: directKey || null, gatewayReady, csrfToken, staticDemo, signal: controller.signal,
    })).then(result => {
      if (active) setState({ key: scopeKey, view: alignForecastToDate(result, date), loading: false });
    }, () => {
      if (active) setState({ key: scopeKey, view: { kind: 'unavailable', code: 'WEATHER_QUERY_FAILED', reason: '天气查询未完成，未获取实测天气。' }, loading: false });
    });
    return () => { active = false; controller.abort(); };
    // weatherOptions object identity may change per render; individual fields below capture the effective inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsFetch, scopeKey, city, date, directKey, gatewayReady, csrfToken, staticDemo, offlineFlag, nonFetchView, weatherOptions.fetchImpl, weatherOptions.fetchDirectWeather, weatherOptions.now]);

  // Never render a previous (city, date) scope's view, even during the render before useEffect cleanup runs.
  const currentView = resolveScopeWeatherView(state, scopeKey, needsFetch ? null : nonFetchView);
  const target = useMemo(() => selectRainTargetForDay(doc, date, preferredVisitIds), [doc, date, preferredVisitIds]);
  return (
    <WeatherBanner
      view={currentView}
      loading={resolveScopeLoading(state, scopeKey, needsFetch)}
      timeZone={timeZone}
      target={target}
      variant={variant}
      showManualShortcut={showManualShortcut}
      busy={busy}
      onOpenRainRepair={onOpenRepair}
    />
  );
}
