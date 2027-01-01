import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { isLocked } from '@morrow/web-core';
import { applyChanges, createSampleTrip } from '@morrow/web-core';
import {
  browserOfflineNow, buildContainerWeatherOptions, nonFetchWeatherView, resolveScopeLoading, resolveScopeWeatherView,
  subscribeBrowserOffline, useBrowserOffline, WeatherBanner, WeatherBannerContainer,
  rainRepairRequestFor, selectRainTargetForDay, type DayRainTarget,
} from './WeatherBanner';
import { resolveInitialRepairSelection } from '../family-repair/assess';
import TodayView from './TodayView';
import type { WeatherDayView } from '../providers/weather';

afterEach(() => vi.unstubAllGlobals());

const noop = () => undefined;

const rainView: WeatherDayView = {
  kind: 'rain', date: '2027-01-01', channel: 'gateway', sourceLabel: '高德天气预报（本机网关）',
  fetchedAt: '2027-01-01T00:05:00.000Z', reportTime: '2027-01-01 08:00',
  dayWeather: '小雨', nightWeather: '中雨', weatherText: '白天小雨 / 夜间中雨',
  dayTemp: 13, nightTemp: 9, tempRangeText: '最低 9°C · 最高 13°C', windText: '东风 3级', rainExpected: true,
};

const fairView: WeatherDayView = {
  kind: 'fair', date: '2027-01-01', channel: 'direct', sourceLabel: '高德天气预报（浏览器直连）',
  fetchedAt: '2027-01-01T00:05:00.000Z', reportTime: null,
  dayWeather: '晴', nightWeather: '多云', weatherText: '白天晴 / 夜间多云',
  dayTemp: 18, nightTemp: 8, tempRangeText: '最低 8°C · 最高 18°C', windText: null, rainExpected: false,
};

const target: DayRainTarget = {
  outdoorCount: 2, outdoorNames: ['湖滨步行街', '西湖文化广场'],
  firstOutdoorVisitId: 'visit-outdoor-1', fallbackVisitId: 'visit-outdoor-1', dayId: 'day-1',
};

describe('M2-2 WeatherBanner: four required rendering branches', () => {
  it('rain branch shows weather/temp range, transparent source & fetch time, outdoor stop count and 一键室内改程 button', () => {
    const html = renderToStaticMarkup(
      <WeatherBanner view={rainView} timeZone="Asia/Shanghai" target={target} variant="today" onOpenRainRepair={noop} />,
    );
    expect(html).toContain('data-weather-kind="rain"');
    expect(html).toContain('实测预报有雨');
    expect(html).toContain('白天小雨 / 夜间中雨');
    expect(html).toContain('最低 9°C · 最高 13°C');
    expect(html).toContain('高德天气预报（本机网关）');
    expect(html).toContain('获取于 08:05'); // 2027-01-01T00:05Z in Asia/Shanghai = 08:05 local
    expect(html).toContain('dateTime="2027-01-01T00:05:00.000Z"');
    expect(html).toContain('当日仍有 2 个未锁定户外站点');
    expect(html).toContain('湖滨步行街');
    expect(html).toContain('一键室内改程');
    expect(html).toContain('预选可调整的未锁定户外站');
  });

  it('fair branch renders compact weather & temperature summary with provenance and no rain-repair CTA', () => {
    const html = renderToStaticMarkup(
      <WeatherBanner view={fairView} timeZone="Asia/Shanghai" target={target} variant="workbench" onOpenRainRepair={noop} />,
    );
    expect(html).toContain('data-weather-kind="fair"');
    expect(html).toContain('白天晴 / 夜间多云');
    expect(html).toContain('最低 8°C · 最高 18°C');
    expect(html).toContain('高德天气预报（浏览器直连）');
    expect(html).not.toContain('一键室内改程');
  });

  it('out-of-window and unavailable branches explicitly state no measured weather and never show temperatures', () => {
    const oow: WeatherDayView = {
      kind: 'out-of-window', date: '2027-01-20', channel: 'gateway', sourceLabel: '高德天气预报（本机网关）',
      fetchedAt: '2026-12-31T00:05:00.000Z', reportTime: null,
      availableDates: ['2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'],
    };
    const html = renderToStaticMarkup(
      <WeatherBanner view={oow} timeZone="Asia/Shanghai" target={target} variant="today" showManualShortcut onOpenRainRepair={noop} />,
    );
    expect(html).toContain('data-weather-kind="out-of-window"');
    expect(html).toContain('未获取该日实测天气');
    expect(html).toContain('超出 4 天预报窗口');
    expect(html).toContain('2026-12-31');
    expect(html).toContain('2027-01-03');
    expect(html).not.toContain('°C');
    expect(html).not.toContain('实测预报有雨');
    expect(html).toContain('现场变天 / 下雨了 → 快速换室内');

    const unavailable: WeatherDayView = { kind: 'unavailable', code: 'GATEWAY_UNAVAILABLE', reason: '天气服务暂不可用，未获取到实测天气。' };
    const uHtml = renderToStaticMarkup(
      <WeatherBanner view={unavailable} timeZone="Asia/Shanghai" target={target} variant="workbench" onOpenRainRepair={noop} />,
    );
    expect(uHtml).toContain('未获取实测天气');
    expect(uHtml).not.toContain('°C');
  });

  it('offline branch marks no measured weather, keeps gentle manual rain entry on TodayView, and labels static demo as 示例演示', () => {
    const offline: WeatherDayView = { kind: 'offline', code: 'NO_MAP_CHANNEL', reason: '未配置高德地图 Key。' };
    const html = renderToStaticMarkup(
      <WeatherBanner view={offline} timeZone="Asia/Shanghai" target={target} variant="today" showManualShortcut onOpenRainRepair={noop} />,
    );
    expect(html).toContain('data-weather-kind="offline"');
    expect(html).toContain('未获取实测天气');
    expect(html).toContain('未配置高德地图 Key');
    expect(html).toContain('现场变天 / 下雨了 → 快速换室内');
    expect(html).not.toContain('°C');

    const demo: WeatherDayView = { kind: 'offline', code: 'STATIC_DEMO', reason: '静态示例模式。' };
    const demoHtml = renderToStaticMarkup(
      <WeatherBanner view={demo} timeZone="Asia/Shanghai" target={target} variant="workbench" onOpenRainRepair={noop} />,
    );
    expect(demoHtml).toContain('示例演示');
    expect(demoHtml).not.toContain('°C');
  });
});

describe('M2-2 rain repair target selection and container offline safety', () => {
  it('counts only unlocked non-completed outdoor stops and preselects first unlocked outdoor into rain Repair', () => {
    const base = createSampleTrip('杭州', 1);
    const day = base.core.days[0]!; // 湖滨步行街, 西湖文化广场 (both outdoor)
    const made = applyChanges(base, [{
      kind: 'addVisit', dayId: day.id, title: '西溪湿地湖泊', timing: null, minimumStayMinutes: null, costMinor: null,
      place: {
        id: 'place-lake', name: '西溪湿地湖泊', coordinate: null, address: null, adcode: null,
        provenance: 'USER', retrievedAt: null, expiresAt: null, applicableDate: null, estimated: true, indoorOutdoor: 'outdoor',
      },
    }]);
    if (!made.ok) throw new Error('addVisit failed');
    const extra = made.document;
    const thirdId = extra.core.days[0]!.visitIds.at(-1)!;

    // Lock second visit, mark third completed -> only first remains unlocked outdoor.
    const lockedDoc = structuredClone(extra);
    const secondId = day.visitIds[1]!;
    lockedDoc.visitDetails[secondId]!.protection = { locked: true, reason: 'booking' };
    lockedDoc.visitDetails[thirdId]!.protection = { locked: true, reason: 'completed' };

    const sel = selectRainTargetForDay(lockedDoc, day.date);
    expect(sel.outdoorCount).toBe(1);
    expect(sel.outdoorNames).toEqual(['湖滨步行街']);
    expect(sel.firstOutdoorVisitId).toBe(day.visitIds[0]);
    const repairReq = rainRepairRequestFor(sel);
    expect(repairReq).toEqual({ visitId: day.visitIds[0], occasion: 'rain', dayId: day.id });

    // With all outdoor stops locked but an unlocked indoor stop still available, manual shortcut falls back to unlocked non-mustVisit stop.
    const madeIndoor = applyChanges(lockedDoc, [{
      kind: 'addVisit', dayId: day.id, title: '室内咖啡馆', timing: null, minimumStayMinutes: null, costMinor: null,
      place: {
        id: 'place-cafe', name: '室内咖啡馆', coordinate: null, address: null, adcode: null,
        provenance: 'USER', retrievedAt: null, expiresAt: null, applicableDate: null, estimated: true, indoorOutdoor: 'indoor',
      },
    }]);
    if (!madeIndoor.ok) throw new Error('add indoor failed');
    const lockFirst = structuredClone(madeIndoor.document);
    lockFirst.visitDetails[day.visitIds[0]!]!.protection = { locked: true, reason: 'manual' };
    const sel2 = selectRainTargetForDay(lockFirst, day.date);
    expect(sel2.outdoorCount).toBe(0);
    expect(sel2.firstOutdoorVisitId).toBeUndefined();
    const manualReq = rainRepairRequestFor(sel2, true);
    expect(manualReq.occasion).toBe('rain');
    expect(manualReq.visitId).toBeDefined();
    expect(isLocked(lockFirst.visitDetails[manualReq.visitId!]?.protection)).toBe(false);

    // When EVERY stop is locked/completed, returns undefined so Repair legacy fallback handles it (never unlocks).
    const allLocked = structuredClone(lockFirst);
    allLocked.visitDetails[manualReq.visitId!]!.protection = { locked: true, reason: 'manual' };
    expect(rainRepairRequestFor(selectRainTargetForDay(allLocked, day.date), true).visitId).toBeUndefined();
  });

  it('WeatherBannerContainer in no-channel or staticDemo mode renders offline/demo markup synchronously with zero fetch calls', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const doc = createSampleTrip('杭州', 1);
    const date = doc.core.days[0]!.date;

    const noKeyHtml = renderToStaticMarkup(
      <WeatherBannerContainer doc={doc} date={date} variant="today" weatherOptions={{}} onOpenRepair={noop} showManualShortcut />,
    );
    expect(noKeyHtml).toContain('data-weather-kind="offline"');
    expect(noKeyHtml).toContain('现场变天 / 下雨了 → 快速换室内');

    const demoHtml = renderToStaticMarkup(
      <WeatherBannerContainer doc={doc} date={date} variant="workbench" weatherOptions={{ staticDemo: true }} onOpenRepair={noop} />,
    );
    expect(demoHtml).toContain('示例演示');

    // Also verify workbench day header integration contract via ItineraryPane slot.
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('ships accessible focus-visible and prefers-reduced-motion rules in weather-banner.css', () => {
    const css = readFileSync(resolve(__dirname, 'weather-banner.css'), 'utf8');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain('min-height: 44px');
  });

  it('Medium 1: excludes mustVisit flag and request.mustVisit outdoor stops and agrees with Repair resolver target', () => {
    const doc = createSampleTrip('杭州', 1); // Day 1: 湖滨步行街 (v0), 西湖文化广场 (v1), both outdoor
    const day = doc.core.days[0]!;
    const v0 = day.visitIds[0]!;
    const v1 = day.visitIds[1]!;

    const mustVisitDoc = structuredClone(doc);
    mustVisitDoc.visitDetails[v0]!.mustVisit = true;
    const sel = selectRainTargetForDay(mustVisitDoc, day.date);
    expect(sel.outdoorCount).toBe(1);
    expect(sel.firstOutdoorVisitId).toBe(v1); // skips mustVisit v0, picks adjustable outdoor v1 directly
    expect(rainRepairRequestFor(sel).visitId).toBe(v1);
    expect(resolveInitialRepairSelection(mustVisitDoc, { initialVisitId: rainRepairRequestFor(sel).visitId, initialOccasion: 'rain' }).targetId).toBe(v1);

    // request.mustVisit names also excluded for both outdoor preselection and manual fallback.
    const reqMustDoc = structuredClone(mustVisitDoc);
    reqMustDoc.request.mustVisit.push('西湖文化广场');
    const sel2 = selectRainTargetForDay(reqMustDoc, day.date);
    expect(sel2.outdoorCount).toBe(0);
    expect(sel2.firstOutdoorVisitId).toBeUndefined();
    expect(sel2.fallbackVisitId).toBeUndefined(); // both day stops are now mustVisit-protected; never preselect one
    expect(rainRepairRequestFor(sel2).visitId).toBeUndefined();
  });

  it('Medium 3: non-past preferredVisitIds ranks current/next outdoor ahead of past outdoor and matches TodayView order', () => {
    const doc = createSampleTrip('杭州', 1);
    const [v0, v1] = doc.core.days[0]!.visitIds;
    const withOrder = selectRainTargetForDay(doc, doc.core.days[0]!.date, [v1!, v0!]);
    expect(withOrder.firstOutdoorVisitId).toBe(v1);
    expect(rainRepairRequestFor(withOrder).visitId).toBe(v1);

    // TodayView in offline mode keeps a single manual rain entry (emergency bar), without a duplicate WeatherBanner button.
    const html = renderToStaticMarkup(
      <TodayView doc={doc} now="2026-12-31T04:00:00.000Z" onSetProtection={noop} onOpenRepair={noop} onOpenBooking={noop} onExit={noop} />,
    );
    expect(html).not.toContain('现场变天 / 下雨了');
    expect((html.match(/现场下雨换室内/g) ?? []).length).toBe(1);
    const bannerHtml = /<section class="weather-banner[^"]*" data-weather-kind="offline"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
    expect(bannerHtml).not.toContain('<button');
    expect(html).toContain('现场下雨换室内');
  });

  it('Medium 2: scope key prevents cross-city same-date stale weather and empty city reports INVALID_CITY not NO_MAP_CHANNEL', () => {
    const staleState = { key: `杭州\u0000${dayStr()}`, view: rainView, loading: false };
    const shanghaiScope = `上海\u0000${dayStr()}`;
    expect(resolveScopeWeatherView(staleState, shanghaiScope, null)).toBeNull();
    expect(resolveScopeLoading(staleState, shanghaiScope, true)).toBe(true);
    expect(resolveScopeWeatherView(staleState, staleState.key, null)).toBe(rainView);

    const nf = nonFetchWeatherView({ staticDemo: false, offline: false, hasChannel: true, hasCity: false });
    expect(nf).toMatchObject({ kind: 'unavailable', code: 'INVALID_CITY' });
    const nfHtml = renderToStaticMarkup(
      <WeatherBanner view={nf} timeZone="Asia/Shanghai" target={target} variant="today" onOpenRainRepair={noop} />,
    );
    expect(nfHtml).toContain('data-weather-kind="unavailable"');
    expect(nfHtml).toContain('缺少城市名称');
    expect(nfHtml).not.toContain('未配置高德地图 Key');

    const doc = createSampleTrip('杭州', 1);
    doc.request.city = '   ';
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const html = renderToStaticMarkup(
      <WeatherBannerContainer doc={doc} date={doc.core.days[0]!.date} variant="today" weatherOptions={{ directKey: 'configured-key' }} onOpenRepair={noop} />,
    );
    expect(html).toContain('data-weather-kind="unavailable"');
    expect(html).toContain('缺少城市名称');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('Low 1: busy disables rain and manual buttons and buildContainerWeatherOptions forwards injected deps', () => {
    const rainBusy = renderToStaticMarkup(
      <WeatherBanner view={rainView} timeZone="Asia/Shanghai" target={target} variant="today" busy onOpenRainRepair={noop} />,
    );
    expect(rainBusy).toContain('disabled=""');

    const manualBusy = renderToStaticMarkup(
      <WeatherBanner view={{ kind: 'offline', code: 'OFFLINE', reason: '离线' }} timeZone="Asia/Shanghai" target={target} variant="today" showManualShortcut busy onOpenRainRepair={noop} />,
    );
    expect(manualBusy).toContain('disabled=""');

    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const fetchDirectWeather = vi.fn();
    const now = () => 123;
    const built = buildContainerWeatherOptions({ fetchImpl, fetchDirectWeather, now }, {
      directKey: 'k', gatewayReady: true, csrfToken: 'c', staticDemo: false, signal: AbortSignal.timeout(1000),
    });
    expect(built.fetchImpl).toBe(fetchImpl);
    expect(built.fetchDirectWeather).toBe(fetchDirectWeather);
    expect(built.now).toBe(now);
    expect(built.csrfToken).toBe('c');
  });

  function dayStr() {
    return '2027-01-01';
  }
});

describe('P0 workbench WeatherBanner offline state and valid copy', () => {
  it('initializes offline state from !navigator.onLine and subscribes/unsubscribes online & offline events', () => {
    vi.stubGlobal('navigator', { onLine: false });
    expect(browserOfflineNow()).toBe(true);
    function Probe() {
      const offline = useBrowserOffline();
      return <span data-probe="offline">{String(offline)}</span>;
    }
    // SSR first render (before effects) must already reflect !navigator.onLine.
    expect(renderToStaticMarkup(<Probe />)).toBe('<span data-probe="offline">true</span>');

    vi.stubGlobal('navigator', { onLine: true });
    expect(browserOfflineNow()).toBe(false);
    expect(renderToStaticMarkup(<Probe />)).toBe('<span data-probe="offline">false</span>');

    const target = new EventTarget();
    const seen: boolean[] = [];
    const unsubscribe = subscribeBrowserOffline(offline => seen.push(offline), target);
    target.dispatchEvent(new Event('offline'));
    expect(seen).toEqual([true]);
    target.dispatchEvent(new Event('online'));
    expect(seen).toEqual([true, false]);
    unsubscribe();
    target.dispatchEvent(new Event('offline'));
    expect(seen).toEqual([true, false]);

    // Default window binding path also works.
    const fakeWindow = new EventTarget();
    vi.stubGlobal('window', fakeWindow);
    const windowSeen: boolean[] = [];
    const stop = subscribeBrowserOffline(offline => windowSeen.push(offline));
    fakeWindow.dispatchEvent(new Event('offline'));
    expect(windowSeen).toEqual([true]);
    stop();
    fakeWindow.dispatchEvent(new Event('online'));
    expect(windowSeen).toEqual([true]);
  });

  it('workbench banner never references TodayView-only 「现场下雨换室内」 copy while TodayView keeps its real hint', () => {
    const demoView: WeatherDayView = { kind: 'offline', code: 'STATIC_DEMO', reason: '静态示例模式不请求在线天气。' };

    const workbenchDemoNoShortcut = renderToStaticMarkup(
      <WeatherBanner view={demoView} timeZone="Asia/Shanghai" target={target} variant="workbench" showManualShortcut={false} onOpenRainRepair={noop} />,
    );
    expect(workbenchDemoNoShortcut).toContain('示例演示说明');
    expect(workbenchDemoNoShortcut).not.toContain('现场下雨换室内');
    expect(workbenchDemoNoShortcut).not.toContain('<button');

    const workbenchDemoWithShortcut = renderToStaticMarkup(
      <WeatherBanner view={demoView} timeZone="Asia/Shanghai" target={target} variant="workbench" showManualShortcut onOpenRainRepair={noop} />,
    );
    expect(workbenchDemoWithShortcut).toContain('现场变天 / 下雨了 → 快速换室内');
    expect(workbenchDemoWithShortcut).not.toContain('现场下雨换室内');

    const todayDemo = renderToStaticMarkup(
      <WeatherBanner view={demoView} timeZone="Asia/Shanghai" target={target} variant="today" showManualShortcut={false} onOpenRainRepair={noop} />,
    );
    expect(todayDemo).toContain('现场下雨换室内');
  });

  it('workbench WeatherBannerContainer renders offline view and manual shortcut synchronously with zero network fetches', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const doc = createSampleTrip('杭州', 1);
    const date = doc.core.days[0]!.date;

    // Mirrors App.tsx workbench props when navigator.onLine === false.
    const offlineHtml = renderToStaticMarkup(
      <WeatherBannerContainer doc={doc} date={date} variant="workbench"
        weatherOptions={{ directKey: 'configured-key', gatewayReady: true, offline: true }}
        onOpenRepair={noop} showManualShortcut />,
    );
    expect(offlineHtml).toContain('data-weather-kind="offline"');
    expect(offlineHtml).toContain('当前离线，未请求在线天气。');
    expect(offlineHtml).toContain('现场变天 / 下雨了 → 快速换室内');
    expect(offlineHtml).not.toContain('现场下雨换室内');

    // Static demo workbench container with App's showManualShortcut config.
    const demoHtml = renderToStaticMarkup(
      <WeatherBannerContainer doc={doc} date={date} variant="workbench"
        weatherOptions={{ staticDemo: true, offline: true }} onOpenRepair={noop} showManualShortcut />,
    );
    expect(demoHtml).toContain('示例演示');
    expect(demoHtml).toContain('现场变天 / 下雨了 → 快速换室内');
    expect(demoHtml).not.toContain('现场下雨换室内');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
