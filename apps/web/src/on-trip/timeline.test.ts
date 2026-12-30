import { afterEach, describe, expect, it } from 'vitest';
import { applyChanges, localInstant, setStopProtection, tripClock } from '@morrow/web-core';
import type { PlanChange, TripDocument } from '@morrow/web-core';
import { createFamilySample } from '../family-repair/sample';
import { calendarDayDiff, computeOnTripTimeline, formatCountdown, sortedTripDays, summarizeFocusCountdown, tripLocalDate } from './timeline';

const tz = 'Asia/Shanghai';
const atSh = (date: string, hm: string) => localInstant(date, hm, tz)!;

afterEach(() => {
  delete process.env.TZ;
});

describe('M1-1 on-trip timeline: trip timeZone & phase boundaries', () => {
  it('ignores host local timezone when resolving trip date and stop clocks', () => {
    const doc = createFamilySample();
    const instant = '2026-11-21T16:30:00.000Z'; // UTC Nov 21 16:30 = Shanghai Nov 22 00:30 (UTC date differs from trip date)
    const results = ['UTC', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Asia/Shanghai'].map(hostTz => {
      process.env.TZ = hostTz;
      return computeOnTripTimeline(doc, { now: instant });
    });
    for (const r of results) {
      expect(r.timeZone).toBe('Asia/Shanghai');
      expect(r.todayDate).toBe('2026-11-22');
      expect(r.phase).toBe('during');
      expect(r.day?.id).toBe(doc.core.days[1]!.id);
    }
    expect(tripLocalDate(Date.parse('2026-11-21T15:59:59Z'), tz)).toBe('2026-11-21');
    expect(tripLocalDate(Date.parse('2026-11-21T16:00:00Z'), tz)).toBe('2026-11-22');
  });

  it('respects non-China trip timeZones such as America/New_York', () => {
    const doc = createFamilySample();
    doc.core.trip.timeZone = 'America/New_York';
    for (const d of doc.core.days) d.timeZone = 'America/New_York';
    // 2026-11-21T04:59:00Z is still Nov 20 23:59 in New York (EST, UTC-5).
    const before = computeOnTripTimeline(doc, { now: '2026-11-21T04:59:00Z' });
    expect(before.phase).toBe('before');
    expect(before.todayDate).toBe('2026-11-20');
    expect(before.daysUntilStart).toBe(1);
    const during = computeOnTripTimeline(doc, { now: '2026-11-21T05:00:00Z' });
    expect(during.phase).toBe('during');
    expect(during.todayDate).toBe('2026-11-21');
    expect(during.daysUntilStart).toBe(0);
  });

  it('handles exact start/end boundary instants and before/during/after phases', () => {
    const doc = createFamilySample(); // 2026-11-21 .. 2026-11-22 in Asia/Shanghai
    const dayBefore = computeOnTripTimeline(doc, { now: atSh('2026-11-19', '12:00') });
    expect(dayBefore.phase).toBe('before');
    expect(dayBefore.daysUntilStart).toBe(2);
    expect(dayBefore.day?.dayNumber).toBe(1);
    expect(dayBefore.day?.date).toBe('2026-11-21');

    const oneMsBeforeMidnight = computeOnTripTimeline(doc, { now: Date.parse(atSh('2026-11-21', '00:00')) - 1 });
    expect(oneMsBeforeMidnight.phase).toBe('before');
    expect(oneMsBeforeMidnight.daysUntilStart).toBe(1);

    const startMidnight = computeOnTripTimeline(doc, { now: atSh('2026-11-21', '00:00') });
    expect(startMidnight.phase).toBe('during');
    expect(startMidnight.daysUntilStart).toBe(0);
    expect(startMidnight.day?.date).toBe('2026-11-21');

    const lastDayEnd = computeOnTripTimeline(doc, { now: Date.parse(atSh('2026-11-23', '00:00')) - 1 });
    expect(lastDayEnd.phase).toBe('during');
    expect(lastDayEnd.day?.date).toBe('2026-11-22');

    const afterMidnight = computeOnTripTimeline(doc, { now: atSh('2026-11-23', '00:00') });
    expect(afterMidnight.phase).toBe('after');
    expect(afterMidnight.daysUntilStart).toBeLessThan(0);
    expect(afterMidnight.focus).toBeNull();
    expect(afterMidnight.next).toBeNull();
    expect(afterMidnight.stops).toHaveLength(doc.core.days[1]!.visitIds.length);
    expect(calendarDayDiff('2026-11-22', '2026-11-25')).toBe(3);
    expect(calendarDayDiff('2026-11-25', '2026-11-22')).toBe(-3);
  });
});

describe('M1-1 on-trip timeline: per-stop status, locked anchors & station buffer countdown', () => {
  it('assigns active / next / upcoming / completed statuses by local time and marks locked train anchor countdowns', () => {
    const doc = createFamilySample();
    // Family sample: park 13:30-15:20 (unlocked), train 16:30 (locked booking, bufferBeforeMinutes=20, leg park->train 25m).
    const at1300 = computeOnTripTimeline(doc, { now: atSh('2026-11-22', '13:00') });
    const park = at1300.stops.find(s => s.title === '户外公园')!;
    const train = at1300.stops.find(s => s.title === '返程车站')!;
    expect(at1300.current).toBeNull();
    expect(park.status).toBe('next');
    expect(train.status).toBe('upcoming');
    expect(at1300.next?.id).toBe(park.id);
    expect(at1300.focus?.id).toBe(park.id);
    expect(at1300.nextAnchor?.id).toBe(train.id);
    expect(train.isLocked).toBe(true);
    expect(train.lockReason).toBe('booking');
    expect(train.bufferMinutes).toBe(20);
    expect(train.departure?.bufferMinutes).toBe(20);
    expect(train.departure?.fromLockedAnchor).toBe(true);
    expect(train.departure?.legMinutes).toBe(25);
    expect(train.departure?.mustArriveBy && tripClock(train.departure.mustArriveBy, tz)).toBe('16:10');
    expect(train.departure?.latestDepartAt && tripClock(train.departure.latestDepartAt, tz)).toBe('15:45');
    expect(train.departure?.arriveInMs).toBe(190 * 60_000);
    expect(train.departure?.departInMs).toBe(165 * 60_000);

    const at1400 = computeOnTripTimeline(doc, { now: atSh('2026-11-22', '14:00') });
    expect(at1400.current?.title).toBe('户外公园');
    expect(at1400.focus?.title).toBe('户外公园');
    expect(at1400.stops.find(s => s.title === '户外公园')?.status).toBe('active');
    expect(at1400.stops.find(s => s.title === '返程车站')?.status).toBe('next');
    expect(at1400.next?.title).toBe('返程车站');

    const at1530 = computeOnTripTimeline(doc, { now: atSh('2026-11-22', '15:30') });
    expect(at1530.stops.find(s => s.title === '户外公园')?.status).toBe('past');
    expect(at1530.current).toBeNull();
    expect(at1530.focus?.title).toBe('返程车站');
  });

  it('never treats completed anchors as current/next and keeps them out of nextAnchor even inside their time window', () => {
    const doc = createFamilySample();
    // 预约午餐 is completed in the sample; 返程车站 is locked booking — mark train completed too.
    const train = doc.core.visits.find(v => v.title === '返程车站')!;
    const done = setStopProtection(doc, { kind: 'SET_STOP_PROTECTION', visitId: train.id, locked: true, reason: 'completed' }, '2026-11-22T12:30:00+08:00');
    expect(done.ok).toBe(true);
    const result = computeOnTripTimeline(done.document, { now: atSh('2026-11-22', '16:35') });
    const trainStop = result.stops.find(s => s.id === train.id)!;
    expect(trainStop.status).toBe('completed');
    expect(trainStop.isCompleted).toBe(true);
    expect(result.current).toBeNull();
    expect(result.focus?.title).not.toBe('返程车站');
    expect(result.nextAnchor).toBeNull();
  });

  it('uses stationBufferMinutes default only when per-stop bufferBeforeMinutes is absent and never invents leg minutes', () => {
    const doc = createFamilySample();
    const train = doc.core.visits.find(v => v.title === '返程车站')!;
    const cleared = structuredClone(doc);
    delete cleared.visitDetails[train.id]!.bufferBeforeMinutes;
    cleared.dayDetails[cleared.core.days[1]!.id]!.legs = [];
    const r = computeOnTripTimeline(cleared, { now: atSh('2026-11-22', '15:00'), stationBufferMinutes: 20 });
    const t = r.stops.find(s => s.id === train.id)!;
    expect(t.departure?.bufferMinutes).toBe(20);
    expect(t.departure?.legMinutes).toBeNull();
    expect(t.departure?.latestDepartAt).toBeNull();
    expect(t.departure?.departInMs).toBeNull();
    expect(t.departure?.mustArriveBy && tripClock(t.departure.mustArriveBy, tz)).toBe('16:10');
    expect(t.departure?.arriveInMs).toBe(70 * 60_000);
    expect(summarizeFocusCountdown(computeOnTripTimeline(cleared, { now: atSh('2026-11-22', '15:00'), stationBufferMinutes: 20, focusDayId: undefined }))).toBeTruthy();
  });
});

describe('M1-1 on-trip timeline: untimed stops never fabricate clocks or countdowns', () => {
  function withUntimedStops(): { doc: TripDocument; ids: string[]; reordered: string[] } {
    const base = createFamilySample();
    const origVisitIds = [...base.core.days[1]!.visitIds];
    const dayId = base.core.days[1]!.id;
    const mk = (key: string, title: string): PlanChange => ({
      kind: 'addVisit', dayId,
      place: { id: `p-${key}`, name: title, coordinate: null, address: null, adcode: null, provenance: 'USER', retrievedAt: null, expiresAt: null, applicableDate: null, estimated: true },
      title, timing: null, minimumStayMinutes: null, costMinor: null,
    });
    const made = applyChanges(base, [mk('a', '随缘咖啡馆'), mk('b', '街巷散步')], '2026-11-22T09:00:00+08:00');
    if (!made.ok) throw new Error('failed to add untimed visits');
    const ids = made.document.core.visits.filter(v => v.title === '随缘咖啡馆' || v.title === '街巷散步').map(v => v.id);
    // Reorder day so untimed stops appear between timed stops: [园林, 随缘咖啡馆, 午餐, 公园, 街巷散步, 车站]
    const full = made.document;
    const reordered = [origVisitIds[0]!, ids[0]!, origVisitIds[1]!, origVisitIds[2]!, ids[1]!, origVisitIds[3]!];
    full.core.days[1]!.visitIds = reordered;
    return { doc: full, ids, reordered };
  }

  it('puts timing === null stops into ordered checklist with null times and null departure/countdown fields', () => {
    const { doc, ids, reordered } = withUntimedStops();
    const r = computeOnTripTimeline(doc, { now: atSh('2026-11-22', '13:00') });
    expect(r.untimedStops.map(s => s.id)).toEqual(ids);
    expect(r.stops.map(s => s.id)).toEqual(reordered);
    expect(r.untimedStops.map(s => s.queuePosition)).toEqual([1, 2]);
    for (const s of r.untimedStops) {
      expect(s.timed).toBe(false);
      expect(s.arrivalAt).toBeNull();
      expect(s.departAt).toBeNull();
      expect(s.arrivalClock).toBeNull();
      expect(s.departClock).toBeNull();
      expect(s.timeWindowText).toBe('时间待定');
      expect(s.bufferMinutes).toBeNull();
      expect(s.departure).toBeNull();
      expect(formatCountdown(s.departure?.departInMs ?? null)).toBeNull();
    }
  });

  it('keeps sequential queue numbering when completing untimed stops and focuses next untimed item when timed items are done', () => {
    const { doc, ids } = withUntimedStops();
    const firstDone = setStopProtection(doc, { kind: 'SET_STOP_PROTECTION', visitId: ids[0]!, locked: true, reason: 'completed' }, '2026-11-22T13:00:00+08:00');
    expect(firstDone.ok).toBe(true);
    const r = computeOnTripTimeline(firstDone.document, { now: atSh('2026-11-22', '13:10') });
    expect(r.untimedStops[0]!.status).toBe('completed');
    expect(r.untimedStops[0]!.queuePosition).toBeNull();
    expect(r.untimedStops[1]!.queuePosition).toBe(1);
    // Complete all timed stops on Sunday -> focus falls back to first pending untimed item with null departure.
    let nextDoc = firstDone.document;
    for (const v of nextDoc.core.days[1]!.visitIds.map(id => nextDoc.core.visits.find(x => x.id === id)!)) {
      if (v.timing && !r.stops.find(s => s.id === v.id)?.isCompleted) {
        const res = setStopProtection(nextDoc, { kind: 'SET_STOP_PROTECTION', visitId: v.id, locked: true, reason: 'completed' }, '2026-11-22T13:11:00+08:00');
        if (res.ok) nextDoc = res.document;
      }
    }
    const after = computeOnTripTimeline(nextDoc, { now: atSh('2026-11-22', '13:12') });
    expect(after.focus?.id).toBe(ids[1]);
    expect(after.focus?.departure).toBeNull();
    expect(after.focus?.arrivalClock).toBeNull();
  });
});

describe('M1-1 on-trip timeline: preview clock injection & formatting', () => {
  it('switches non-trip days into during-phase preview while preserving realPhase and supports all preview input forms', () => {
    const doc = createFamilySample();
    const realBefore = computeOnTripTimeline(doc, { now: '2026-11-10T04:00:00.000Z' }); // Nov 10 12:00 Shanghai
    expect(realBefore.phase).toBe('before');
    expect(realBefore.isPreview).toBe(false);
    expect(realBefore.daysUntilStart).toBe(11);

    const sundayId = doc.core.days[1]!.id;
    const a = computeOnTripTimeline(doc, { now: '2026-11-10T04:00:00.000Z', previewClock: { dayId: sundayId, time: '13:00' } });
    const b = computeOnTripTimeline(doc, { now: '2026-11-10T04:00:00.000Z', previewClock: '2026-11-22T13:00' });
    const c = computeOnTripTimeline(doc, { now: '2026-11-10T04:00:00.000Z', previewClock: '2026-11-22T05:00:00.000Z' });
    const d = computeOnTripTimeline(doc, { now: '2026-11-10T04:00:00.000Z', previewClock: Date.parse('2026-11-22T05:00:00.000Z') });
    for (const p of [a, b, c, d]) {
      expect(p.isPreview).toBe(true);
      expect(p.phase).toBe('during');
      expect(p.realPhase).toBe('before');
      expect(p.realNowMs).toBe(Date.parse('2026-11-10T04:00:00.000Z'));
      expect(p.todayDate).toBe('2026-11-22');
      expect(p.day?.id).toBe(sundayId);
      expect(p.nowMs).toBe(Date.parse(atSh('2026-11-22', '13:00')));
      expect(p.nextAnchor?.title).toBe('返程车站');
      expect(p.nextAnchor?.departure?.arriveInMs).toBe(190 * 60_000);
    }

    const afterTripReal = computeOnTripTimeline(doc, { now: '2026-12-01T04:00:00.000Z' });
    expect(afterTripReal.phase).toBe('after');
    const previewFromAfter = computeOnTripTimeline(doc, { now: '2026-12-01T04:00:00.000Z', previewClock: { date: '2026-11-21', time: '10:30' } });
    expect(previewFromAfter.phase).toBe('during');
    expect(previewFromAfter.realPhase).toBe('after');
    expect(previewFromAfter.day?.date).toBe('2026-11-21');
  });

  it('formats countdowns deterministically and returns null for null inputs', () => {
    expect(formatCountdown(null)).toBeNull();
    expect(formatCountdown(0)).toBe('0 分钟');
    expect(formatCountdown(55 * 60_000)).toBe('55 分钟');
    expect(formatCountdown(95 * 60_000)).toBe('1 小时 35 分钟');
    expect(formatCountdown(-10 * 60_000)).toBe('已超 10 分钟');
  });
});

describe('M1 review fixes: legless latest departure, active focus countdown and focusDayId', () => {
  it('summarizeFocusCountdown never renders latest departure clock or countdown strings when legMinutes is null', () => {
    const doc = createFamilySample();
    const train = doc.core.visits.find(v => v.title === '返程车站')!;
    const cleared = structuredClone(doc);
    cleared.dayDetails[cleared.core.days[1]!.id]!.legs = [];
    const tl = computeOnTripTimeline(cleared, { now: atSh('2026-11-22', '13:00'), focusDayId: cleared.core.days[1]!.id });
    // Focus train via completing park so train becomes next focus.
    const done = setStopProtection(cleared, { kind: 'SET_STOP_PROTECTION', visitId: cleared.core.visits.find(v => v.title === '户外公园')!.id, locked: true, reason: 'completed' });
    if (!done.ok) throw new Error('setup failed');
    const tlTrain = computeOnTripTimeline(done.document, { now: atSh('2026-11-22', '13:00') });
    expect(tlTrain.focus?.id).toBe(train.id);
    const s = summarizeFocusCountdown(tlTrain);
    expect(s.live).toBe(true);
    expect(s.secondaryKind).toBe('depart');
    expect(s.secondaryValueText).toBe('待核路线耗时');
    expect(s.secondaryValueMuted).toBe(true);
    expect(s.secondaryLines.join(' ')).not.toContain('16:10');
    expect(s.primaryValue).not.toBeNull(); // arrival buffer countdown IS factual (16:10 - 13:00 = 3h10m)
    expect(s.primaryValue).toBe('3 小时 10 分钟');
    expect(tl).toBeTruthy();
  });

  it('summarizeFocusCountdown shows remaining stay time for active stops and next-stop arrival hints, never 已超', () => {
    const doc = createFamilySample();
    const tl = computeOnTripTimeline(doc, { now: atSh('2026-11-22', '14:00') }); // park 13:30–15:20 active
    expect(tl.focus?.title).toBe('户外公园');
    expect(tl.focus?.status).toBe('active');
    const s = summarizeFocusCountdown(tl);
    expect(s.live).toBe(true);
    expect(s.primaryLabel).toBe('距本站结束还剩');
    expect(s.primaryValue).toBe('1 小时 20 分钟');
    expect(JSON.stringify(s)).not.toContain('已超');
    expect(s.secondaryKind).toBe('next-arrival');
    expect(s.secondaryStopTitle).toBe('返程车站');
    expect(s.secondaryValueText).toBe('2 小时 10 分钟'); // 16:10 - 14:00 = 130m
    expect(s.secondaryLines.join(' ')).toContain('最迟 16:10 到站（预留 20 分钟）');
    expect(s.secondaryLines.join(' ')).toContain('建议最晚出发 15:45（1 小时 45 分钟）');
  });

  it('focusDayId switches displayed day without previewClock while never emitting fake countdown strings', () => {
    const doc = createFamilySample();
    const day2Id = doc.core.days[1]!.id;
    const realBefore = computeOnTripTimeline(doc, { now: '2026-11-10T04:00:00.000Z', focusDayId: day2Id });
    expect(realBefore.phase).toBe('before');
    expect(realBefore.isPreview).toBe(false);
    expect(realBefore.day?.id).toBe(day2Id);
    expect(realBefore.day?.dayNumber).toBe(2);
    const s = summarizeFocusCountdown(realBefore);
    expect(s.live).toBe(false);
    expect(s.primaryValue).toBeNull();
    expect(s.secondaryLines.join(' ')).not.toContain('小时');
    expect(s.secondaryLines.join(' ')).not.toContain('分钟）');
    expect(JSON.stringify(s)).not.toContain('已超');

    // Unsorted doc.core.days still yields consistent Day numbers via sortedTripDays.
    const shuffled = structuredClone(doc);
    shuffled.core.days.reverse();
    expect(sortedTripDays(shuffled).map(d => d.date)).toEqual(['2026-11-21', '2026-11-22']);
    const shuffledFocus = computeOnTripTimeline(shuffled, { now: '2026-11-10T04:00:00.000Z', focusDayId: day2Id });
    expect(shuffledFocus.day?.dayNumber).toBe(2);
    expect(shuffledFocus.day?.label).toContain('Day 2');
  });
});
