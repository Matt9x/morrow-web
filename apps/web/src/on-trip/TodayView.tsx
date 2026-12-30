import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, CloudRain, Footprints, Navigation, RotateCcw, X } from 'lucide-react';
import { readProtection, tripClock } from '@morrow/web-core';
import type { ProtectionReason, SetStopProtectionCommand, TripDocument } from '@morrow/web-core';
import { Button } from '@/components/ui/button';
import { canRepairTargetForOccasion, type Occasion } from '../family-repair/assess';
import { buildBookingLinks } from '../booking/links';
import type { WeatherFetchOptions } from '../providers/weather';
import { rainRepairRequestFor, selectRainTargetForDay, WeatherBannerContainer } from './WeatherBanner';
import { ON_TRIP_STATUS_LABELS, computeOnTripTimeline, sortedTripDays, summarizeFocusCountdown, type OnTripTimeline } from './timeline';
import './on-trip.css';

export type OnTripRepairRequest = { visitId?: string; occasion: Occasion; dayId?: string };

export type TodayViewProps = {
  doc: TripDocument;
  /** Optional real clock override (tests); omit to use live clock refreshed every 30 seconds. */
  now?: Date | number | string;
  /** Initial preview time-of-day (HH:mm) for non-trip-day demos. Null/undefined starts with real time. */
  initialPreviewTime?: string | null;
  /** Optional day id for initial preview clock (defaults to real focused day). */
  initialPreviewDayId?: string;
  /** Existing workspace setProtection path (calls store.setProtection → setStopProtection, undo stack and LAN sync push); resolves true on save. */
  onSetProtection: (visitId: string, locked: boolean, reason?: ProtectionReason) => void | boolean | Promise<boolean | void>;
  /** Open Repair dialog preselected to an affected unlocked stop and scenario. */
  onOpenRepair: (request: OnTripRepairRequest) => void;
  /** Open BookingDialog for the given stop. */
  onOpenBooking: (visitId: string) => void;
  /** Switch back to the main workbench. */
  onExit: () => void;
  busy?: boolean;
  /** Weather channel options (direct key / gateway readiness / staticDemo); omitted renders offline manual mode with zero requests. */
  weatherOptions?: Omit<WeatherFetchOptions, 'signal'>;
};

export type PreviewSelection = { dayId: string; time: string | null };

export type PreviewAction =
  | { type: 'set-time'; time: string | null }
  | { type: 'set-day'; dayId: string }
  | { type: 'reset'; dayId: string };

/** Pure reducer for preview clock selection; exported so preview transitions are unit-testable without DOM. */
export function previewSelectionReducer(state: PreviewSelection, action: PreviewAction): PreviewSelection {
  switch (action.type) {
    case 'set-time': return { ...state, time: action.time };
    case 'set-day': return { ...state, dayId: action.dayId };
    case 'reset': return { dayId: action.dayId, time: null };
  }
}

export const PREVIEW_TIME_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '09:00', label: '09:00 · 上午出发' },
  { value: '10:30', label: '10:30 · 上午行程中' },
  { value: '12:00', label: '12:00 · 午间' },
  { value: '13:00', label: '13:00 · 午后（示例题面时刻）' },
  { value: '14:30', label: '14:30 · 下午' },
  { value: '15:30', label: '15:30 · 傍晚前' },
  { value: '16:00', label: '16:00 · 进站前夕' },
];

function toMs(value: Date | number | string | undefined): number {
  if (value === undefined) return Date.now();
  const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : Date.now();
}

export function defaultPreviewDayId(doc: TripDocument, now?: Date | number | string): string {
  const real = computeOnTripTimeline(doc, { now: toMs(now) });
  return real.day?.id ?? doc.core.days[0]?.id ?? '';
}

/**
 * Pure check-in command per M1 spec:
 * - not completed → write { locked: true, reason: 'completed' }
 * - completed + visitDetails.booking present → restore booking lock ({ locked: true, reason: 'booking' };
 *   for category 'transit' restores 'transit' to match BookingDialog's own protection reason)
 * - completed + no booking → restore unlocked (locked: false, no reason)
 */
export function checkInCommandFor(doc: TripDocument, visitId: string): SetStopProtectionCommand | null {
  if (!doc.core.visits.some(v => v.id === visitId)) return null;
  const details = doc.visitDetails[visitId];
  const protection = readProtection(details?.protection);
  const isCompleted = protection?.locked === true && protection.reason === 'completed';
  if (!isCompleted) return { kind: 'SET_STOP_PROTECTION', visitId, locked: true, reason: 'completed' };
  if (details?.booking) return { kind: 'SET_STOP_PROTECTION', visitId, locked: true, reason: details.booking.category === 'transit' ? 'transit' : 'booking' };
  return { kind: 'SET_STOP_PROTECTION', visitId, locked: false };
}

/** Executes a check-in toggle through the injected setProtection callback and returns the emitted command. */
export function runCheckInToggle(
  doc: TripDocument,
  visitId: string,
  onSetProtection: (visitId: string, locked: boolean, reason?: ProtectionReason) => void,
): SetStopProtectionCommand | null {
  const command = checkInCommandFor(doc, visitId);
  if (!command) return null;
  onSetProtection(command.visitId, command.locked, command.reason);
  return command;
}

export function emergencyRepairRequestFor(doc: TripDocument, timeline: OnTripTimeline, occasion: Occasion): OnTripRepairRequest {
  return { visitId: selectEmergencyRepairTarget(doc, timeline, occasion), occasion, dayId: timeline.day?.id };
}

/** Runs a check-in toggle and resolves the truthful user notice only after the persistence callback settles. */
export async function performCheckInToggle(
  doc: TripDocument,
  visitId: string,
  onSetProtection: (visitId: string, locked: boolean, reason?: ProtectionReason) => void | boolean | Promise<boolean | void>,
): Promise<{ command: SetStopProtectionCommand | null; saved: boolean; notice: string }> {
  const command = checkInCommandFor(doc, visitId);
  if (!command) return { command: null, saved: false, notice: '' };
  try {
    const res = await onSetProtection(command.visitId, command.locked, command.reason);
    if (res === false) return { command, saved: false, notice: '打卡保存未完成，未改变打卡状态，请查看错误提示后重试。' };
    const notice = command.locked && command.reason === 'completed'
      ? '已打卡完成（已加入撤销栈与同步队列）'
      : command.reason === 'booking' || command.reason === 'transit'
        ? '已取消打卡，并恢复该站预订锁定'
        : '已取消打卡，恢复为未锁定';
    return { command, saved: true, notice };
  } catch {
    return { command, saved: false, notice: '打卡保存未完成，请稍后重试。' };
  }
}

/** Picks the current/next affected stop that is unlocked and valid for the given repair occasion. */
export function selectEmergencyRepairTarget(doc: TripDocument, timeline: OnTripTimeline, occasion: Occasion): string | undefined {
  const ordered = [timeline.focus, timeline.next, ...timeline.stops.filter(s => s.dayId === timeline.day?.id)];
  const seen = new Set<string>();
  for (const stop of ordered) {
    if (!stop || seen.has(stop.id)) continue;
    seen.add(stop.id);
    if (canRepairTargetForOccasion(doc, stop.id, occasion)) return stop.id;
  }
  return undefined;
}

export function TodayView({ doc, now, initialPreviewTime = null, initialPreviewDayId, onSetProtection, onOpenRepair, onOpenBooking, onExit, busy = false, weatherOptions }: TodayViewProps) {
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    if (now !== undefined) return;
    const id = window.setInterval(() => setTick(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [now]);

  const [preview, setPreview] = useState<PreviewSelection>(() => ({
    dayId: initialPreviewDayId ?? defaultPreviewDayId(doc, now),
    time: initialPreviewTime,
  }));
  const [notice, setNotice] = useState('');
  const prevDocIdRef = useRef(doc.id);
  useEffect(() => {
    if (prevDocIdRef.current !== doc.id) {
      prevDocIdRef.current = doc.id;
      setPreview({ dayId: defaultPreviewDayId(doc), time: null });
      setNotice('');
    }
  }, [doc]);

  const realNowMs = toMs(now ?? tick);
  const orderedDays = useMemo(() => sortedTripDays(doc), [doc]);
  const realTimeline = useMemo(() => computeOnTripTimeline(doc, { now: realNowMs }), [doc, realNowMs]);
  const previewBarVisible = realTimeline.realPhase !== 'during' || Boolean(preview.time);
  const timeline = useMemo(() => {
    const previewClock = preview.time ? { dayId: preview.dayId, time: preview.time } : null;
    return previewBarVisible
      ? computeOnTripTimeline(doc, { now: realNowMs, previewClock, focusDayId: preview.dayId })
      : realTimeline;
  }, [doc, realNowMs, previewBarVisible, preview.dayId, preview.time, realTimeline]);
  const countdownSummary = useMemo(() => summarizeFocusCountdown(timeline), [timeline]);

  const timeZone = timeline.timeZone;
  const focus = timeline.focus;
  const focusLinks = focus ? buildBookingLinks(doc, focus.id) : [];
  const navHref = focusLinks.find(l => l.label === '高德导航')?.href ?? focusLinks.find(l => l.label === '高德搜索')?.href;
  const placeLinkHref = focusLinks.find(l => l.label === '高德地点')?.href;

  const handleCheckIn = async (visitId: string) => {
    const result = await performCheckInToggle(doc, visitId, onSetProtection);
    if (result.notice) setNotice(result.notice);
  };

  // Shared priority order (current/next and other non-past stops first) keeps WeatherBanner rain CTA and the emergency rain button aligned.
  const nonPastPriorityIds = useMemo(() => {
    const ordered = [
      timeline.focus?.id, timeline.next?.id,
      ...timeline.stops.filter(s => s.status === 'active' || s.status === 'next' || s.status === 'upcoming').map(s => s.id),
    ].filter((id): id is string => Boolean(id));
    return [...new Set(ordered)];
  }, [timeline]);

  const handleEmergency = (occasion: Occasion) => {
    const request = occasion === 'rain' && timeline.day
      ? rainRepairRequestFor(selectRainTargetForDay(doc, timeline.day.date, nonPastPriorityIds))
      : emergencyRepairRequestFor(doc, timeline, occasion);
    setNotice(request.visitId ? '' : '当前没有可自动调整的未锁定站点，已为你打开改程面板（不会改动锁定项）。');
    onOpenRepair(request);
  };

  const realDaysUntil = timeline.realPhase === 'before' ? computeDaysUntilFromToday(doc, timeline.realNowMs) : 0;

  return <section className="today-view" aria-labelledby="today-view-title" data-phase={timeline.phase} data-preview={timeline.isPreview ? 'true' : 'false'}>
    <header className="today-header">
      <div>
        <p className="today-eyebrow">当日随行 · 行程时区 {timeZone}</p>
        <h2 id="today-view-title">{doc.request.city || doc.core.trip.title} · 随行视图</h2>
        <p className="today-subline">
          {timeline.day ? `${timeline.day.label}（${timeline.day.date}）` : '暂无行程日期'}
          {timeline.phase === 'before' && timeline.realPhase === 'before' && !timeline.isPreview && timeline.day ? ` · 距出发 ${realDaysUntil} 天` : ''}
          {timeline.phase === 'after' ? ' · 行程回顾' : ''}
          {timeline.isPreview ? ' · 预览体验态' : ''}
        </p>
      </div>
      <Button type="button" variant="outline" className="today-exit-btn" onClick={onExit} aria-label="返回行程工作台">
        <X aria-hidden="true" />退出随行
      </Button>
    </header>

    {timeline.day && <WeatherBannerContainer doc={doc} date={timeline.day.date} variant="today" weatherOptions={weatherOptions} onOpenRepair={onOpenRepair} preferredVisitIds={nonPastPriorityIds} busy={busy} />}

    <section className="today-emergency" aria-label="应急改程快捷条">
      <div className="today-emergency-copy">
        <strong>应急改程</strong>
        <span>离线零密钥可用 · 自动避开锁定与必去站点</span>
      </div>
      <div className="today-emergency-actions">
        <Button type="button" variant="outline" className="today-emergency-btn" disabled={busy} onClick={() => handleEmergency('rain')}>
          <CloudRain aria-hidden="true" />现场下雨换室内
        </Button>
        <Button type="button" variant="outline" className="today-emergency-btn" disabled={busy} onClick={() => handleEmergency('fatigue')}>
          <Footprints aria-hidden="true" />走累了减步行
        </Button>
      </div>
    </section>

    {previewBarVisible ? <section className="today-preview-bar" aria-label="非行程日预览时刻">
      <div className="today-preview-summary">
        <strong>{timeline.realPhase === 'before'
          ? `距出发还有 ${realDaysUntil} 天`
          : `行程已结束 · 可切换预览时刻体验随行态`}</strong>
        {timeline.realPhase === 'before' && timeline.day ? <span>出发日期 {orderedDays[0]?.date ?? doc.request.startDate} · 当前查看 {timeline.day?.label ?? 'Day 1'}</span> : <span>选择日期与预览时刻，按行程时区模拟当日随行</span>}
      </div>
      <div className="today-preview-controls">
        <label>预览日期
          <select aria-label="预览日期" value={preview.dayId} onChange={e => setPreview(prev => previewSelectionReducer(prev, { type: 'set-day', dayId: e.target.value }))}>
            {orderedDays.map((d, idx) => <option key={d.id} value={d.id}>{d.date} · Day {idx + 1}</option>)}
          </select>
        </label>
        <label>预览时刻
          <select aria-label="预览时刻" value={preview.time ?? ''} onChange={e => setPreview(prev => previewSelectionReducer(prev, { type: 'set-time', time: e.target.value || null }))}>
            <option value="">关闭预览（跟随真实时间）</option>
            {PREVIEW_TIME_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
          </select>
        </label>
        {preview.time
          ? <Button type="button" variant="ghost" className="today-preview-clear" onClick={() => setPreview(prev => previewSelectionReducer(prev, { type: 'set-time', time: null }))}>
            <RotateCcw aria-hidden="true" />退出预览时刻
          </Button>
          : <Button type="button" variant="default" className="today-preview-start" onClick={() => setPreview(prev => previewSelectionReducer(prev, { type: 'set-time', time: '13:00' }))}>
            一键体验随行态
          </Button>}
      </div>
      {timeline.isPreview && <p className="today-preview-active" role="status">预览时刻生效中：{tripClock(new Date(timeline.nowMs).toISOString(), timeZone)}（行程时区 {timeZone}），非真实当前时间</p>}
    </section> : null}

    <section className="today-focus-card" aria-labelledby="today-focus-heading" data-stop-id={focus?.id ?? ''} data-timed={focus ? String(focus.timed) : 'none'}>
      {focus ? <>
        <div className="today-focus-badges">
          <span className={`today-status-pill is-${focus.status}`}>
            {focus.timed ? ON_TRIP_STATUS_LABELS[focus.status] : (focus.isCompleted ? '已完成' : `顺序打卡${focus.queuePosition !== null ? ` · 第 ${focus.queuePosition} 项` : ''}`)}
          </span>
          {focus.isLocked && !focus.isCompleted && <span className="today-lock-pill">已保护锚点</span>}
          {focus.booking && <span className="today-booking-pill">预订：{focus.booking.text}</span>}
        </div>
        <h3 id="today-focus-heading" className="today-focus-title">{focus.title}</h3>
        <p className="today-focus-time">
          {focus.timeWindowText}
          {focus.timed ? ` · ${focus.dayDate}` : ' · 无固定时刻，按顺序进行'}
        </p>

        {focus.timed && focus.departure ? (
          <div className="today-countdown-grid" aria-label={countdownSummary.live ? '进站余量与最晚出发' : '行程日倒计时预览说明'}>
            <div className="today-countdown-main">
              <span className="today-countdown-label">{countdownSummary.primaryLabel}</span>
              <strong className="today-countdown-value num">{countdownSummary.primaryValue ?? '进入行程日后显示'}</strong>
              <span className="today-countdown-sub">{countdownSummary.primarySub}</span>
            </div>
            <div className="today-depart-box" data-secondary-kind={countdownSummary.secondaryKind}>
              <span className="today-countdown-label">{countdownSummary.secondaryHeading}</span>
              {countdownSummary.secondaryStopTitle && <span className="today-next-hint-title">{countdownSummary.secondaryStopTitle}</span>}
              <strong className={`today-depart-value num${countdownSummary.secondaryValueMuted ? ' is-muted' : ''}`}>{countdownSummary.secondaryValueText}</strong>
              {countdownSummary.secondaryLines.map(line => <span key={line} className="today-countdown-sub">{line}</span>)}
            </div>
          </div>
        ) : (
          <p className="today-no-countdown" data-no-countdown="true">无起止时刻 · 按顺序打卡（不生成时间点或倒计时）</p>
        )}

        {countdownSummary.anchorNoteText && <p className="today-next-anchor">{countdownSummary.anchorNoteText}</p>}

        <div className="today-focus-actions">
          {navHref && <a className="today-nav-primary" href={navHref} target="_blank" rel="noopener noreferrer" aria-label={`高德导航去${focus.title}`}>
            <Navigation aria-hidden="true" /><span>高德导航</span>
          </a>}
          <Button type="button" className="today-checkin-btn" variant={focus.isCompleted ? 'outline' : 'secondary'} disabled={busy}
            aria-pressed={focus.isCompleted} aria-label={focus.isCompleted ? `取消打卡 ${focus.title}` : `打卡完成 ${focus.title}`}
            onClick={() => { void handleCheckIn(focus.id); }}>
            <CheckCircle2 aria-hidden="true" />{focus.isCompleted ? '取消打卡' : '打卡完成'}
          </Button>
          <Button type="button" className="today-detail-btn" variant="outline" onClick={() => onOpenBooking(focus.id)}
            aria-label={`查看${focus.title}预订详情`}>
            预订详情
          </Button>
          {placeLinkHref && <a className="today-place-link" href={placeLinkHref} target="_blank" rel="noopener noreferrer">高德地点页</a>}
        </div>
      </> : <div className="today-all-done">
        <h3 id="today-focus-heading">{timeline.phase === 'after' ? '行程已结束' : timeline.totalCount === 0 ? '今日暂无站点' : '今日站点已全部打卡'}</h3>
        <p>{timeline.phase === 'after' ? '下方可回顾全部安排与打卡状态。' : '辛苦了！如需补充临时安排，可使用上方应急改程或返回工作台添加。'}</p>
      </div>}
    </section>

    <p className="today-notice" role="status" aria-live="polite">{notice}</p>

    <section className="today-timeline" aria-label="当日完整时间线与顺序打卡">
      <header className="today-timeline-head">
        <h3>当日行程（{timeline.day?.date}）</h3>
        <span>{timeline.completedCount}/{timeline.totalCount} 已完成</span>
      </header>
      <ul className="today-stop-list">
        {timeline.stops.map(stop => <li key={stop.id} className={`today-stop-row is-${stop.status}${stop.timed ? '' : ' is-untimed'}`} data-stop-id={stop.id} data-timed={String(stop.timed)}>
          <div className="today-stop-main">
            <span className="today-stop-meta">
              <span className={`today-mini-badge is-${stop.status}`}>
                {stop.timed ? ON_TRIP_STATUS_LABELS[stop.status] : (stop.isCompleted ? '已完成' : `顺序 ${stop.queuePosition ?? '—'}`)}
              </span>
              <span className="today-stop-clock">{stop.timeWindowText}</span>
            </span>
            <strong className="today-stop-title">{stop.title}</strong>
            {stop.booking && <span className="today-stop-booking">{stop.booking.text}</span>}
          </div>
          <div className="today-stop-actions">
            <Button type="button" size="sm" variant={stop.isCompleted ? 'outline' : 'ghost'} disabled={busy}
              aria-pressed={stop.isCompleted} aria-label={stop.isCompleted ? `取消打卡 ${stop.title}` : `打卡完成 ${stop.title}`}
              onClick={() => { void handleCheckIn(stop.id); }}>
              {stop.isCompleted ? '取消打卡' : '打卡'}
            </Button>
            <Button type="button" size="sm" variant="ghost" aria-label={`${stop.title}预订详情`} onClick={() => onOpenBooking(stop.id)}>
              预订
            </Button>
          </div>
        </li>)}
      </ul>
      {timeline.untimedStops.length > 0 && <p className="today-untimed-note">其中 {timeline.untimedStops.length} 项未填写起止时刻，已按行程顺序归入顺序打卡，不生成倒计时。</p>}
    </section>
  </section>;
}

export default TodayView;

/** Calendar days until trip start using the trip's local start date (never host timezone). */
function computeDaysUntilFromToday(doc: TripDocument, realNowMs: number): number {
  const real = computeOnTripTimeline(doc, { now: realNowMs });
  return Math.max(0, real.daysUntilStart);
}

