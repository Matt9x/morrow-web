import { describe, expect, it } from 'vitest';
import { applyProposal, createSampleTrip } from '@morrow/web-core';
import { describeChanges } from './diff';
import { offlinePlan, shortcuts, validatePreview } from './suggestions';

describe('offline conversation', () => {
  it('keeps each shortcut bound to the selected day and revision, without mutating the original', () => {
    const doc = createSampleTrip();
    const day = doc.core.days[1]!;
    const original = structuredClone(doc);
    const options = shortcuts(doc, day);
    expect(options).toEqual(['下午下雨换室内', '顺路重排', '查顺路晚饭', '预算收紧']);
    for (const item of options) {
      const draft = offlinePlan(doc, day, item).proposal!;
      expect(draft.baseRevision).toBe(doc.revision);
      expect(draft.validation.status).toBe('DRAFT');
      expect(applyProposal(doc, draft).ok).toBe(true);
      expect(describeChanges(doc, draft.changes).every(line => !line.dayId || line.dayId === day.id)).toBe(true);
      expect(doc).toEqual(original);
    }
  });

  it('never picks a protected or mandatory visit for rain, even if the prompt asks for one', () => {
    const doc = createSampleTrip();
    const day = doc.core.days[0]!;
    doc.visitDetails[day.visitIds[0]!]!.mustVisit = true;
    doc.visitDetails[day.visitIds[1]!]!.protection = { locked: true, reason: 'booking' };
    const options = shortcuts(doc, day);
    expect(options.length).toBeGreaterThanOrEqual(3);
    expect(options).not.toContain('顺路重排');
    expect(options).not.toContain('下午下雨换室内');
    expect(offlinePlan(doc, day, '下午下雨换室内').proposal).toBeUndefined();
    const addition = offlinePlan(doc, day, options[0]!).proposal!;
    expect(addition.changes[0]).toMatchObject({ kind: 'addVisit', place: { provenance: 'SYNTHETIC', estimated: true }, costMinor: null });
  });

  it('rejects stale, expired, and optimistic previews under local rules', () => {
    const doc = createSampleTrip();
    const day = doc.core.days[0]!;
    const preview = offlinePlan(doc, day, '下午下雨换室内').proposal!;
    expect(validatePreview(doc, { ...preview, baseRevision: 99 }).validation.status).toBe('CONFLICT');
    expect(validatePreview(doc, { ...preview, expiresAt: '2001-01-01T00:00:00Z' }).validation.status).toBe('CONFLICT');
    doc.visitDetails[day.visitIds[1]!]!.protection = { locked: true };
    const checked = validatePreview(doc, { ...preview, validation: { status: 'FEASIBLE', findings: [] } });
    expect(checked.validation.status).toBe('CONFLICT');
  });
});
