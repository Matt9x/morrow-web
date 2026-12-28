import { describe, expect, it } from 'vitest';
import { createSampleTrip } from '@morrow/web-core';
import { describeChanges } from '../../conversation/diff';
import { offlinePlan } from '../../conversation/suggestions';
import { projectDay, type Site } from './index';
import { highlightDay } from './highlight';

const stops = (): Site[] => ['a','b','c','d'].map((id, order) => ({
  id, order, title: id, hour: null, kind: 'garden', locked: order === 0,
}));

describe('3D review highlights', () => {
  it('links additions to both incident segments without changing the committed itinerary', () => {
    const doc = createSampleTrip('杭州', 1);
    const day = doc.core.days[0]!;
    doc.visitDetails[day.visitIds[0]!]!.protection = { locked: true };
    const proposal = offlinePlan(doc, day, '加一站咖啡馆').proposal!;
    const change = proposal.changes[0]!;
    if (change.kind !== 'addVisit') throw new Error('expected an addition');
    change.atIndex = 1;
    const original = structuredClone(doc);
    const base = projectDay(doc, 0, proposal);
    const focus = highlightDay(base, day.id, describeChanges(doc, [change])[0]!);
    expect(focus.current[0]!.highlight).toBe('locked');
    expect(focus.preview?.[1]!.highlight).toBe('added');
    expect(focus.preview?.map(s => s.incoming)).toEqual([undefined,'added','added']);
    expect(highlightDay(base, day.id, null)).toBe(base);
    expect(base.current.every(s => !s.highlight)).toBe(true);
    expect(doc).toEqual(original);
  });

  it('marks only the chosen change when several visits changed', () => {
    const current = stops();
    current[1]!.diff = current[3]!.diff = 'changed';
    const row = { visitId: 'b', label: '调整', after: '较早到达' };
    const focus = highlightDay({current,preview:current}, 'day', row);
    expect(focus.preview?.map(s => s.incoming)).toEqual([undefined, 'changed', 'changed', undefined]);
    expect(focus.preview?.[3]!.highlight).toBeUndefined();
  });

  it('shows a new connection across a removal and highlights a route-only change', () => {
    const current = stops();
    current[1]!.diff = 'removed';
    const preview = current.filter(site => site.id !== 'b');
    const removed = highlightDay({current, preview}, 'day', { visitId: 'b', label: '移除', after: 'b' });
    expect(removed.preview?.map(site => site.incoming)).toEqual([undefined, 'changed', undefined]);
    const routes = highlightDay({current, preview: null}, 'day', { dayId: 'day', route: true, label: '路线', after: '更新' });
    expect(routes.current.filter(s => s.incoming === 'changed')).toHaveLength(3);
  });

  it('resolves a conflicting slot on its day and never gives rejected proposals a preview', () => {
    const base = {current: stops(), preview: null};
    const leg = { code: 'CONNECTION_TOO_LATE', severity: 'FAIL' as const, message: '无法到达', entityId: 'day:leg:2' };
    expect(highlightDay(base, 'other', leg)).toBe(base);
    const shown = highlightDay(base, 'day', leg);
    expect(shown.current.map(site=>site.incoming)).toEqual([undefined, undefined, 'conflict', undefined]);
    expect(shown.current.map(site=>site.highlight)).toEqual(['locked', 'conflict', 'conflict', undefined]);
    const locked = highlightDay(base, 'day', { ...leg, code: 'PROTECTED_ANCHOR_TOUCHED', entityId: 'a' });
    expect(locked.preview).toBeNull();
    expect(locked.current[0]).toMatchObject({highlight: 'conflict', locked: true});
    expect(locked.current[1]!.incoming).toBe('conflict');
    expect(highlightDay(base, 'day', { ...leg, severity: 'UNKNOWN' })).toBe(base);
  });
});
