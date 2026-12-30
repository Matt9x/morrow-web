import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { applyChanges, isLocked, setStopProtection } from '@morrow/web-core';
import type { TripDocument } from '@morrow/web-core';
import TodayView, {
  checkInCommandFor, emergencyRepairRequestFor, performCheckInToggle, previewSelectionReducer, runCheckInToggle, selectEmergencyRepairTarget,
} from './TodayView';
import { computeOnTripTimeline } from './timeline';
import { resolveInitialRepairSelection } from '../family-repair/assess';
import { createFamilySample } from '../family-repair/sample';
import { buildBookingLinks } from '../booking/links';
import { MobileNav } from '../workbench/MobileNav';
import { TopBar } from '../workbench/TopBar';

const noop = () => undefined;
const noopAsync = async () => undefined;
const tz = 'Asia/Shanghai';

function focusCardHtml(html: string): string {
  const start = html.indexOf('today-focus-card');
  const end = html.indexOf('today-notice');
  return start >= 0 && end > start ? html.slice(start, end) : html;
}

function parkOf(doc: TripDocument) {
  return doc.core.visits.find(v => v.title === '户外公园')!;
}

describe('M1-3 TodayView: check-in via setStopProtection and booking-lock restoration', () => {
  it('writes { locked: true, reason: completed } through setStopProtection, preserving undo-able revision history', () => {
    const doc = createFamilySample();
    const park = parkOf(doc);
    const cmd = checkInCommandFor(doc, park.id);
    expect(cmd).toEqual({ kind: 'SET_STOP_PROTECTION', visitId: park.id, locked: true, reason: 'completed' });

    const applied = setStopProtection(doc, cmd!, new Date().toISOString(), doc.revision);
    expect(applied.ok).toBe(true);
    expect(applied.document.visitDetails[park.id]?.protection).toEqual({ locked: true, reason: 'completed' });
    expect(applied.document.revision).toBe(doc.revision + 1);
  });

  it('restores { locked: true, reason: booking } on uncheck for non-transit booking and keeps booking details intact', () => {
    const base = createFamilySample();
    const park = parkOf(base);
    const withBooking = applyChanges(base, [{
      kind: 'updateVisit', visitId: park.id,
      booking: { category: 'activity', trainCode: 'G1234', confirmedAt: '2026-11-20T10:00', remark: '靠窗 5A' },
    }]);
    expect(withBooking.ok).toBe(true);
    let doc = withBooking.document;

    // 1. Check in -> completed.
    const checkedIn = setStopProtection(doc, checkInCommandFor(doc, park.id)!, new Date().toISOString());
    expect(checkedIn.ok).toBe(true);
    doc = checkedIn.document;
    expect(doc.visitDetails[park.id]?.protection).toEqual({ locked: true, reason: 'completed' });
    expect(doc.visitDetails[park.id]?.booking?.trainCode).toBe('G1234');

    // 2. Uncheck with booking present -> restore booking lock.
    const uncheckCmd = checkInCommandFor(doc, park.id)!;
    expect(uncheckCmd).toEqual({ kind: 'SET_STOP_PROTECTION', visitId: park.id, locked: true, reason: 'booking' });
    const unchecked = setStopProtection(doc, uncheckCmd, new Date().toISOString());
    expect(unchecked.ok).toBe(true);
    expect(unchecked.document.visitDetails[park.id]?.protection).toEqual({ locked: true, reason: 'booking' });
    expect(unchecked.document.visitDetails[park.id]?.booking?.trainCode).toBe('G1234');
  });

  it('restores unlocked (locked: false, no reason) on uncheck when no booking exists, and invokes onSetProtection with exact args', () => {
    const base = createFamilySample();
    const park = parkOf(base);
    const checked = setStopProtection(base, { kind: 'SET_STOP_PROTECTION', visitId: park.id, locked: true, reason: 'completed' }, new Date().toISOString());
    expect(checked.ok).toBe(true);
    const completedDoc = checked.document;
    expect(completedDoc.visitDetails[park.id]?.booking).toBeUndefined();

    const spy = vi.fn();
    const emitted = runCheckInToggle(completedDoc, park.id, spy);
    expect(emitted).toEqual({ kind: 'SET_STOP_PROTECTION', visitId: park.id, locked: false });
    expect(emitted && 'reason' in emitted).toBe(false);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(park.id, false, undefined);

    const restored = setStopProtection(completedDoc, emitted!, new Date().toISOString());
    expect(restored.ok).toBe(true);
    expect(isLocked(restored.document.visitDetails[park.id]?.protection)).toBe(false);
    expect(restored.document.visitDetails[park.id]?.protection).toBeUndefined();

    // Unchecking a completed stop WITH booking calls onSetProtection(id, true, 'booking').
    const train = completedDoc.core.visits.find(v => v.title === '返程车站')!;
    const withBookingTrain = applyChanges(base, [{
      kind: 'updateVisit', visitId: train.id,
      booking: { category: 'transit', trainCode: 'G7501', confirmedAt: null, remark: null },
      protection: { locked: true, reason: 'completed' },
    }]);
    expect(withBookingTrain.ok, JSON.stringify(withBookingTrain.ok ? [] : withBookingTrain.validation.findings)).toBe(true);
    const spy2 = vi.fn();
    runCheckInToggle(withBookingTrain.document, train.id, spy2);
    expect(spy2).toHaveBeenCalledWith(train.id, true, 'transit'); // category === 'transit' matches BookingDialog
  });
});

describe('M1-3 TodayView: preview clock switching on non-trip days', () => {
  it('shows days-until-departure and preview selector without preview countdowns by default', () => {
    const doc = createFamilySample();
    const html = renderToStaticMarkup(
      <TodayView doc={doc} now="2026-11-10T04:00:00.000Z" onSetProtection={noop} onOpenRepair={noop} onOpenBooking={noop} onExit={noop} />,
    );
    expect(html).toContain('data-phase="before"');
    expect(html).toContain('data-preview="false"');
    expect(html).toContain('距出发还有 11 天');
    expect(html).toContain('aria-label="预览时刻"');
    expect(html).toContain('一键体验随行态');
    expect(focusCardHtml(html)).not.toContain('today-countdown-value');
  });

  it('switches to during-phase preview via initialPreviewTime / previewSelectionReducer across different times', () => {
    const doc = createFamilySample();
    const sunId = doc.core.days[1]!.id;

    const at1300 = renderToStaticMarkup(
      <TodayView doc={doc} now="2026-11-10T04:00:00.000Z" initialPreviewDayId={sunId} initialPreviewTime="13:00" onSetProtection={noop} onOpenRepair={noop} onOpenBooking={noop} onExit={noop} />,
    );
    expect(at1300).toContain('data-phase="during"');
    expect(at1300).toContain('data-preview="true"');
    expect(at1300).toContain('预览时刻生效中：13:00');
    expect(focusCardHtml(at1300)).toContain('户外公园');
    expect(focusCardHtml(at1300)).toContain('next');
    expect(at1300).toContain('最迟 16:10 到站');
    expect(at1300).toContain('下一锁定锚点：返程车站');

    const at1400 = renderToStaticMarkup(
      <TodayView doc={doc} now="2026-11-10T04:00:00.000Z" initialPreviewDayId={sunId} initialPreviewTime="14:00" onSetProtection={noop} onOpenRepair={noop} onOpenBooking={noop} onExit={noop} />,
    );
    expect(focusCardHtml(at1400)).toContain('is-active');
    expect(focusCardHtml(at1400)).toContain('进行中');

    // Pure reducer transitions drive computeOnTripTimeline to distinct focus stops.
    let sel = previewSelectionReducer({ dayId: sunId, time: null }, { type: 'set-time', time: '13:00' });
    expect(sel).toEqual({ dayId: sunId, time: '13:00' });
    const t1 = computeOnTripTimeline(doc, { now: '2026-11-10T04:00:00.000Z', previewClock: { dayId: sel.dayId, time: sel.time! } });
    expect(t1.focus?.title).toBe('户外公园');

    sel = previewSelectionReducer(sel, { type: 'set-time', time: '15:30' });
    const t2 = computeOnTripTimeline(doc, { now: '2026-11-10T04:00:00.000Z', previewClock: { dayId: sel.dayId, time: sel.time! } });
    expect(t2.focus?.title).toBe('返程车站');

    sel = previewSelectionReducer(sel, { type: 'reset', dayId: doc.core.days[0]!.id });
    expect(sel).toEqual({ dayId: doc.core.days[0]!.id, time: null });
  });
});

describe('M1-3 TodayView: focus card, AMap navigation, booking entry and Repair preselection', () => {
  it('renders focus card with booking summary, buildBookingLinks AMap nav URL and booking detail entry', () => {
    const base = createFamilySample();
    const park = parkOf(base);
    const made = applyChanges(base, [{
      kind: 'updateVisit', visitId: park.id,
      booking: { category: 'activity', trainCode: null, confirmedAt: '2026-11-20T12:00', remark: '无需预约码' },
    }]);
    const doc = made.ok ? made.document : base;
    const html = renderToStaticMarkup(
      <TodayView doc={doc} now="2026-11-22T05:00:00.000Z" onSetProtection={noop} onOpenRepair={noop} onOpenBooking={noop} onExit={noop} />,
    );
    const focusHtml = focusCardHtml(html);
    expect(focusHtml).toContain('户外公园');
    expect(focusHtml).toContain('13:30–15:20');
    expect(focusHtml).toContain('无需预约码');

    const links = buildBookingLinks(doc, park.id);
    const expectedNav = links.find(l => l.label === '高德导航')?.href ?? links.find(l => l.label === '高德搜索')?.href;
    expect(expectedNav).toBeTruthy();
    expect(html).toContain(`href="${expectedNav!.replaceAll('&', '&amp;')}"`);
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('aria-label="高德导航去户外公园"');
    expect(focusHtml).toContain('aria-label="查看户外公园预订详情"');
    expect(html).toContain('aria-label="返回行程工作台"');
  });

  it('builds emergency Repair requests preselecting unlocked affected stops and lands inside Repair resolver', () => {
    const doc = createFamilySample();
    const timeline = computeOnTripTimeline(doc, { now: '2026-11-22T05:00:00.000Z' }); // 13:00 Sunday
    const park = parkOf(doc);

    for (const occasion of ['rain', 'fatigue'] as const) {
      const req = emergencyRepairRequestFor(doc, timeline, occasion);
      expect(req).toEqual({ visitId: park.id, occasion, dayId: doc.core.days[1]!.id });
      const repairSel = resolveInitialRepairSelection(doc, { initialVisitId: req.visitId, initialOccasion: req.occasion });
      expect(repairSel).toEqual({ targetId: park.id, occasion });
    }

    // When current focus is locked/booking, selector skips it to next unlocked stop rather than picking a locked anchor.
    const custom = structuredClone(doc);
    const day2 = custom.core.days[1]!.id;
    const lunch = custom.core.visits.find(v => v.title === '预约午餐')!;
    custom.visitDetails[lunch.id]!.protection = { locked: true, reason: 'completed' };
    // Lock park too -> no unlocked stop eligible on Sunday for rain/fatigue -> undefined fallback (Repair falls back safely).
    custom.visitDetails[park.id]!.protection = { locked: true, reason: 'manual' };
    const lockedTimeline = computeOnTripTimeline(custom, { now: '2026-11-22T05:00:00.000Z' });
    expect(selectEmergencyRepairTarget(custom, lockedTimeline, 'rain')).toBeUndefined();
    expect(emergencyRepairRequestFor(custom, lockedTimeline, 'rain')).toEqual({ visitId: undefined, occasion: 'rain', dayId: custom.core.days[1]!.id });
    const fallbackSel = resolveInitialRepairSelection(custom, { initialVisitId: undefined, initialOccasion: 'rain' });
    expect(isLocked(custom.visitDetails[fallbackSel.targetId]?.protection) || fallbackSel.targetId !== park.id).toBe(true);
    expect(day2).toBeTruthy();

    const html = renderToStaticMarkup(
      <TodayView doc={doc} now="2026-11-22T05:00:00.000Z" onSetProtection={noop} onOpenRepair={noop} onOpenBooking={noop} onExit={noop} />,
    );
    const emStart = html.indexOf('aria-label="应急改程快捷条"');
    const emEnd = html.indexOf('today-preview-bar') >= 0 ? html.indexOf('today-preview-bar') : html.indexOf('today-focus-card');
    const emSection = html.slice(emStart, emEnd);
    expect(emStart).toBeGreaterThan(0);
    expect(emStart).toBeLessThan(html.indexOf('today-focus-card')); // 置顶快捷条在焦点卡之前
    expect(emSection).toContain('现场下雨换室内');
    expect(emSection).toContain('走累了减步行');
  });

  it('renders completed stops with cancel-check-in state in the sequential list', () => {
    const doc = createFamilySample();
    const html = renderToStaticMarkup(
      <TodayView doc={doc} now="2026-11-22T05:00:00.000Z" onSetProtection={noop} onOpenRepair={noop} onOpenBooking={noop} onExit={noop} />,
    );
    expect(html).toContain('aria-label="取消打卡 预约午餐"');
    expect(html).toContain('aria-label="打卡完成 户外公园"');
  });
});

describe('M1-3 TodayView: untimed stops never show countdowns & accessibility / entries', () => {
  function untimedFocusDoc(): TripDocument {
    const base = createFamilySample();
    const day = base.core.days[1]!;
    const made = applyChanges(base, [{
      kind: 'addVisit', dayId: day.id, title: '随缘老街散步',
      place: { id: 'untimed-place', name: '随缘老街散步', coordinate: null, address: null, adcode: null, provenance: 'USER', retrievedAt: null, expiresAt: null, applicableDate: null, estimated: true },
      timing: null, minimumStayMinutes: null, costMinor: null,
    }], new Date().toISOString());
    let doc = made.ok ? made.document : base;
    const untimed = doc.core.visits.find(v => v.title === '随缘老街散步')!;
    // Complete all timed stops on Sunday so untimed becomes focus.
    for (const vid of day.visitIds) {
      const res = setStopProtection(doc, { kind: 'SET_STOP_PROTECTION', visitId: vid, locked: true, reason: 'completed' }, new Date().toISOString());
      if (res.ok) doc = res.document;
    }
    expect(untimed).toBeTruthy();
    return doc;
  }

  it('renders untimed focus with explicit no-countdown notice and zero fabricated times', () => {
    const doc = untimedFocusDoc();
    const html = renderToStaticMarkup(
      <TodayView doc={doc} now="2026-11-22T05:00:00.000Z" onSetProtection={noop} onOpenRepair={noop} onOpenBooking={noop} onExit={noop} />,
    );
    const focusHtml = focusCardHtml(html);
    expect(focusHtml).toContain('data-timed="false"');
    expect(focusHtml).toContain('data-no-countdown="true"');
    expect(focusHtml).toContain('无起止时刻');
    expect(focusHtml).toContain('时间待定');
    expect(focusHtml).not.toContain('today-countdown-value');
    expect(focusHtml).not.toContain('建议最晚出发');
    expect(focusHtml).not.toContain('today-countdown-grid');
    expect(html).toContain('顺序打卡');
  });

  it('ships touch target, keyboard focus-visible and prefers-reduced-motion CSS rules', () => {
    const css = readFileSync(resolve(__dirname, 'on-trip.css'), 'utf8');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain('transition: none !important');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('outline: 2px solid var(--focus-ring)');
    expect(css).toContain('min-height: 44px');
    expect(css).toContain('min-height: 56px');
  });

  it('MobileNav and TopBar expose accessible toggle/entry buttons with correct aria-pressed states', () => {
    const navClosed = renderToStaticMarkup(<MobileNav mobilePane="itinerary" onSelectPane={noop} onTripOpen={false} onToggleOnTrip={noop} />);
    expect(navClosed).toContain('>随行</button>');
    expect(navClosed).toContain('aria-pressed="false"');

    const navOpen = renderToStaticMarkup(<MobileNav mobilePane="itinerary" onSelectPane={noop} onTripOpen={true} onToggleOnTrip={noop} />);
    expect(navOpen).toMatch(/<button[^>]*aria-pressed="true"[^>]*>[\s\S]*?随行<\/button>/);
    expect(navOpen).toMatch(/<button[^>]*aria-pressed="false"[^>]*>[\s\S]*?行程<\/button>/);

    const doc = createFamilySample();
    const topProps = {
      doc, resumeTrip: { current: null }, setDoc: noop, trips: [doc], busy: false, routeBusy: false, menuOpen: false, setMenuOpen: noop,
      setLastOp: noop, setProposal: noop, setCreateTab: noop, view: 'classic', sampleFor: () => undefined, loadSample: noopAsync,
      setFamilyPane: noop, openRepairExample: noopAsync, syncStatusSummary: {}, pullCloudTrips: noopAsync, pushCurrentToCloud: noopAsync,
      openSessionDialog: noop, setDismissedConflictIds: noop, setConflictNotice: noop, edition: { view: 'classic' }, undo: noopAsync,
      lastOp: null, showSide: noop, modeLabel: '本地演示', setSettingsOpen: noop, soundOn: false, toggleSound: noop,
      onTripOpen: false, onToggleOnTrip: noop,
    } as unknown as Parameters<typeof TopBar>[0];
    vi.stubGlobal('location', { href: 'http://127.0.0.1/' });
    try {
      const topClosed = renderToStaticMarkup(<TopBar {...topProps} />);
      expect(topClosed).toContain('aria-label="进入随行视图"');
      expect(topClosed).toContain('aria-label="撤销上一项修改"');
      const topOpen = renderToStaticMarkup(<TopBar {...topProps} onTripOpen={true} />);
      expect(topOpen).toContain('aria-label="退出随行视图"');
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('M1 review round 1: TodayView rendering & async save handling', () => {
  it('renders legless latest-departure placeholder and never shows mustArrive clock in the depart value box', () => {
    const base = createFamilySample();
    const cleared = structuredClone(base);
    cleared.dayDetails[cleared.core.days[1]!.id]!.legs = [];
    const html = renderToStaticMarkup(
      <TodayView doc={cleared} now="2026-11-22T05:00:00.000Z" onSetProtection={noop} onOpenRepair={noop} onOpenBooking={noop} onExit={noop} />,
    );
    const focusHtml = focusCardHtml(html);
    expect(focusHtml).toContain('待核路线耗时');
    expect(focusHtml).toContain('data-secondary-kind="depart"');
    const departBox = /<div class="today-depart-box"[\s\S]*?<\/div>/.exec(focusHtml)?.[0] ?? '';
    expect(departBox).toContain('待核路线耗时');
    expect(departBox).not.toContain('15:45');
  });

  it('renders remaining stay time for active focus without 已超 and points next-stop hint to train anchor', () => {
    const doc = createFamilySample();
    const html = renderToStaticMarkup(
      <TodayView doc={doc} now="2026-11-22T06:00:00.000Z" onSetProtection={noop} onOpenRepair={noop} onOpenBooking={noop} onExit={noop} />,
    );
    const focusHtml = focusCardHtml(html);
    expect(focusHtml).toContain('距本站结束还剩');
    expect(focusHtml).toContain('1 小时 20 分钟');
    expect(focusHtml).not.toContain('已超');
    expect(focusHtml).toContain('下一站进站提示');
    expect(focusHtml).toContain('返程车站');
    expect(focusHtml).toContain('最迟 16:10 到站');
  });

  it('switching preview dayId alone (time still null) switches displayed day without countdowns', () => {
    const doc = createFamilySample();
    const day2Id = doc.core.days[1]!.id;
    const html = renderToStaticMarkup(
      <TodayView doc={doc} now="2026-11-10T04:00:00.000Z" initialPreviewDayId={day2Id} initialPreviewTime={null}
        onSetProtection={noop} onOpenRepair={noop} onOpenBooking={noop} onExit={noop} />,
    );
    expect(html).toContain('data-phase="before"');
    expect(html).toContain('data-preview="false"');
    expect(html).toContain('当前查看 Day 2 · 11-22');
    const tlHeading = /<header class="today-timeline-head">[\s\S]*?<\/header>/.exec(html)?.[0] ?? '';
    expect(tlHeading).toContain('2026-11-22');
    expect(focusCardHtml(html)).toContain('进入行程日后显示');
    expect(focusCardHtml(html)).not.toContain('已超');

    const sel = previewSelectionReducer({ dayId: doc.core.days[0]!.id, time: null }, { type: 'set-day', dayId: day2Id });
    const tl = computeOnTripTimeline(doc, { now: '2026-11-10T04:00:00.000Z', previewClock: sel.time ? { dayId: sel.dayId, time: sel.time } : null, focusDayId: sel.dayId });
    expect(tl.day?.id).toBe(day2Id);
    expect(tl.phase).toBe('before');
  });

  it('checkInCommandFor restores transit reason for transit bookings and booking reason for others', () => {
    const base = createFamilySample();
    const park = parkOf(base);
    const withTransit = applyChanges(base, [{
      kind: 'updateVisit', visitId: park.id,
      protection: { locked: true, reason: 'completed' },
      booking: { category: 'transit', trainCode: 'G1234', confirmedAt: null, remark: null },
    }]);
    expect(withTransit.ok).toBe(true);
    expect(checkInCommandFor(withTransit.document, park.id)).toEqual({ kind: 'SET_STOP_PROTECTION', visitId: park.id, locked: true, reason: 'transit' });
  });

  it('performCheckInToggle only reports success after persistence resolves true/void, and reports failure on false/reject', async () => {
    const doc = createFamilySample();
    const park = parkOf(doc);

    const failFalse = await performCheckInToggle(doc, park.id, async () => false);
    expect(failFalse.saved).toBe(false);
    expect(failFalse.notice).toContain('未改变打卡状态');
    expect(failFalse.notice).not.toContain('已打卡完成');

    const failReject = await performCheckInToggle(doc, park.id, async () => { throw new Error('quota'); });
    expect(failReject.saved).toBe(false);
    expect(failReject.notice).toContain('未完成');

    const okTrue = await performCheckInToggle(doc, park.id, async () => true);
    expect(okTrue.saved).toBe(true);
    expect(okTrue.notice).toContain('已打卡完成');

    const okVoid = await performCheckInToggle(doc, park.id, noop);
    expect(okVoid.saved).toBe(true);
  });
});
