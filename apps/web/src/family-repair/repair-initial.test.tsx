import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createSampleTrip, isLocked, setStopProtection } from '@morrow/web-core';
import Repair, { resolveInitialRepairSelection, type Occasion } from './Repair';
import { createFamilySample } from './sample';

const noop = async () => undefined;

/** Extract the <option> carrying the selected attribute for a given <select aria/label marker>. */
function selectedOptionValue(selectHtml: string): string | null {
  const m = /<option value="([^"]*)"[^>]*selected=""[^>]*>|<option value="([^"]*)" selected[^>]*>|<option selected="" value="([^"]*)"/.exec(selectHtml);
  if (m) return m[1] ?? m[2] ?? m[3] ?? null;
  return null;
}

function selectBlocks(html: string): string[] {
  return html.match(/<select\b[^>]*>[\s\S]*?<\/select>/g) ?? [];
}

describe('M1-2 Repair initialVisitId & initialOccasion', () => {
  it('selects requested unlocked non-protected visit and valid occasion, without mutating the document', () => {
    const doc = createFamilySample();
    const before = structuredClone(doc);
    const park = doc.core.visits.find(v => v.title === '户外公园')!;
    expect(isLocked(doc.visitDetails[park.id]?.protection)).toBe(false);

    for (const occasion of ['rain', 'fatigue', 'add'] as Occasion[]) {
      const sel = resolveInitialRepairSelection(doc, { initialVisitId: park.id, initialOccasion: occasion });
      expect(sel).toEqual({ targetId: park.id, occasion });
    }
    expect(doc).toEqual(before);
  });

  it('falls back to legacy target when initialVisitId is locked, mustVisit, nonexistent or omitted', () => {
    const base = createSampleTrip('杭州', 3);
    const unlockedBase = base.core.visits.filter(v => !isLocked(base.visitDetails[v.id]?.protection));
    expect(unlockedBase.length).toBeGreaterThanOrEqual(3);
    const [b0] = unlockedBase;
    const lockedRes = setStopProtection(base, { kind: 'SET_STOP_PROTECTION', visitId: b0!.id, locked: true, reason: 'completed' });
    expect(lockedRes.ok).toBe(true);
    const doc = lockedRes.document;
    const stillUnlocked = doc.core.visits.filter(v => !isLocked(doc.visitDetails[v.id]?.protection));
    const [v1, v2] = stillUnlocked.slice(1);
    expect(v1 && v2).toBeTruthy();
    const v0 = b0!;
    const legacyDefault = doc.core.days.flatMap(d => d.visitIds.map(id => doc.core.visits.find(v => v.id === id)!))
      .find(v => !isLocked(doc.visitDetails[v.id]?.protection) && !doc.visitDetails[v.id]?.mustVisit)!;

    expect(resolveInitialRepairSelection(doc, { initialDayId: v0!.dayId, initialVisitId: v0!.id, initialOccasion: 'fatigue' }))
      .toEqual({ targetId: legacyDefault.id, occasion: 'fatigue' });
    expect(legacyDefault.id).not.toBe(v0!.id);

    expect(resolveInitialRepairSelection(doc, { initialVisitId: v2!.id, initialOccasion: 'fatigue' }))
      .toEqual({ targetId: v2!.id, occasion: 'fatigue' });
    expect(resolveInitialRepairSelection(doc, { initialVisitId: 'visit_does_not_exist' }))
      .toEqual({ targetId: legacyDefault.id, occasion: 'rain' });

    // mustVisit hard constraint: protected from replace/remove, allowed for insert (add).
    const mustDoc = structuredClone(doc);
    mustDoc.visitDetails[v2!.id]!.mustVisit = true;
    expect(resolveInitialRepairSelection(mustDoc, { initialVisitId: v2!.id, initialOccasion: 'rain' }).targetId).not.toBe(v2!.id);
    expect(resolveInitialRepairSelection(mustDoc, { initialVisitId: v2!.id, initialOccasion: 'fatigue' }).targetId).not.toBe(v2!.id);
    expect(resolveInitialRepairSelection(mustDoc, { initialVisitId: v2!.id, initialOccasion: 'add' }).targetId).toBe(v2!.id);

    // Request-level mustVisit names are also respected for replace/remove (v2 is not fallback default).
    const reqMust = structuredClone(doc);
    reqMust.request.mustVisit.push(v2!.title);
    expect(resolveInitialRepairSelection(reqMust, { initialVisitId: v2!.id, initialOccasion: 'rain' }).targetId).not.toBe(v2!.id);

    // Invalid occasion string falls back to rain while keeping valid unlocked target.
    expect(resolveInitialRepairSelection(doc, { initialVisitId: v2!.id, initialOccasion: 'snow' as Occasion }))
      .toEqual({ targetId: v2!.id, occasion: 'rain' });
  });

  it('keeps legacy default behavior 100% when new props are omitted (all existing callers compatible)', () => {
    const doc = createSampleTrip('杭州', 1);
    const legacyVisits = doc.core.days.flatMap(d => d.visitIds.map(id => doc.core.visits.find(v => v.id === id)!));
    const expected = legacyVisits.find(v => !isLocked(doc.visitDetails[v.id]?.protection) && !doc.visitDetails[v.id]?.mustVisit)!;
    const day0Id = doc.core.days[0]!.id;
    const expectedDay0 = legacyVisits.filter(v => !isLocked(doc.visitDetails[v.id]?.protection) && !doc.visitDetails[v.id]?.mustVisit).find(v => v.dayId === day0Id) ?? expected;
    expect(resolveInitialRepairSelection(doc, {})).toEqual({ targetId: expected.id, occasion: 'rain' });
    expect(resolveInitialRepairSelection(doc, { initialDayId: day0Id })).toEqual({ targetId: expectedDay0.id, occasion: 'rain' });
  });

  it('renders initial preselected target & occasion in accessible selects and stays offline without map/model keys', () => {
    const doc = createFamilySample();
    const park = doc.core.visits.find(v => v.title === '户外公园')!;
    const onApply = vi.fn(noop);
    const onEdit = vi.fn(noop);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const html = renderToStaticMarkup(
      <Repair document={doc} initialVisitId={park.id} initialOccasion="fatigue" onApply={onApply} onEdit={onEdit} onClose={() => undefined} />,
    );
    const selects = selectBlocks(html);
    expect(selects.length).toBeGreaterThanOrEqual(2);
    // First select = 哪一项附近需要调整, second = 发生了什么.
    expect(selectedOptionValue(selects[0]!)).toBe(park.id);
    expect(selectedOptionValue(selects[1]!)).toBe('fatigue');
    expect(html).toContain('从这里到当日结束最多还能走（米）');
    expect(html).toContain('当前离线，可继续手工填写');
    expect(html).not.toContain('高德在线改程工具');
    expect(onApply).not.toHaveBeenCalled();
    expect(onEdit).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('renders fallback target in markup when initialVisitId points to a locked anchor, and legacy rain default otherwise', () => {
    const doc = createFamilySample();
    const day2 = doc.core.days[1]!.id;
    const park = doc.core.visits.find(v => v.title === '户外公园')!;
    const train = doc.core.visits.find(v => v.title === '返程车站')!;

    const lockedHtml = renderToStaticMarkup(
      <Repair document={doc} initialDayId={day2} initialVisitId={train.id} initialOccasion="rain" onApply={noop} onEdit={noop} onClose={() => undefined} />,
    );
    const lockedSelects = selectBlocks(lockedHtml);
    expect(selectedOptionValue(lockedSelects[0]!)).toBe(park.id);
    expect(selectedOptionValue(lockedSelects[1]!)).toBe('rain');

    const defaultHtml = renderToStaticMarkup(
      <Repair document={doc} initialDayId={day2} onApply={noop} onEdit={noop} onClose={() => undefined} />,
    );
    const defaultSelects = selectBlocks(defaultHtml);
    expect(selectedOptionValue(defaultSelects[0]!)).toBe(park.id);
    expect(selectedOptionValue(defaultSelects[1]!)).toBe('rain');
  });

  it('fallback target selection excludes doc.request.mustVisit names even when visitDetails.mustVisit is false', () => {
    const doc = createSampleTrip('杭州', 1);
    const day = doc.core.days[0]!;
    const [v0, v1] = day.visitIds;
    const firstVisit = doc.core.visits.find(v => v.id === v0)!;
    expect(doc.visitDetails[v0!]!.mustVisit).toBe(false);
    const placeName = doc.core.places.find(p => p.id === firstVisit.placeId)!.name;
    const reqMust = structuredClone(doc);
    reqMust.request.mustVisit = [`  ${placeName}  `]; // trimmed/case-normalized hard mustVisit name match

    expect(resolveInitialRepairSelection(reqMust, { initialOccasion: 'rain' })).toEqual({ targetId: v1, occasion: 'rain' });
    expect(resolveInitialRepairSelection(reqMust, { initialDayId: day.id, initialVisitId: v0, initialOccasion: 'fatigue' }))
      .toEqual({ targetId: v1, occasion: 'fatigue' });
    // Explicit add (insert) request for mustVisit target is still allowed by canRepairTargetForOccasion.
    expect(resolveInitialRepairSelection(reqMust, { initialVisitId: v0, initialOccasion: 'add' }))
      .toEqual({ targetId: v0, occasion: 'add' });
  });
});
