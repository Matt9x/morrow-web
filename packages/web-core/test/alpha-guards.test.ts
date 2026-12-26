import { expect, it } from 'vitest';
import { applyChanges, applyProposal, createSampleTrip, type PlanChange, type PlanProposal, type TripDocument } from '../src/index.ts';

const when = '2026-11-18T08:00:00Z';
function preview(doc: TripDocument, changes: PlanChange[], sources: PlanProposal['sources'] = []) {
  return applyProposal(doc, { id: 'preview', baseRevision: doc.revision, createdAt: when, expiresAt: '2026-11-18T08:10:00Z',
    summary: '改行程', changes, sources, validation: { status: 'DRAFT', findings: [] } }, when);
}

function example() {
  const doc = createSampleTrip('杭州', 1);
  const visit = doc.core.visits[0]!;
  visit.minimumStayMinutes = 30;
  const place = doc.placeDetails[visit.placeId]!;
  return { doc, visit, place, day: doc.core.days[0]! };
}

it('keeps the existing minimum for updates and replacements at the same place', () => {
  const { doc, visit, place } = example();
  for (const min of [null, 0, 29]) {
    for (const change of [{ kind: 'updateVisit' as const, visitId: visit.id, minimumStayMinutes: min },
      { kind: 'replaceVisit' as const, visitId: visit.id, place, title: visit.title, timing: visit.timing, minimumStayMinutes: min, costMinor: null }]) {
      expect(preview(doc, [change])).toMatchObject({ ok: false, document: doc, findings: [{ code: 'MINIMUM_STAY_RELAXATION' }] });
    }
  }
  expect(applyChanges(doc, [{ kind: 'updateVisit', visitId: visit.id, minimumStayMinutes: 10 }], when).ok).toBe(true);
  expect(preview(doc, [{ kind: 'updateVisit', visitId: visit.id, minimumStayMinutes: 31 }]).ok).toBe(true);
  expect(preview(doc, [{ kind: 'replaceVisit', visitId: visit.id, place: { ...place, id: 'indoor-replacement', name: '室内展' },
    title: '室内展', timing: visit.timing, minimumStayMinutes: 10, costMinor: null }]).ok).toBe(true);
  const recreated: PlanChange[] = [{kind:'removeVisit', visitId:visit.id}, {kind:'addVisit', dayId:visit.dayId,
    atIndex:0, place, title:visit.title, timing:visit.timing, minimumStayMinutes:null, costMinor:null}];
  expect(preview(doc, recreated)).toMatchObject({ok:false, findings:[{code:'MINIMUM_STAY_RELAXATION'}]});
});

it('rejects an unchanged schedule, including repeated evidence already displayed in the itinerary', () => {
  const { doc, visit, day } = example();
  const legs = doc.dayDetails[day.id]!.legs;
  expect(legs.length).toBeGreaterThan(0);
  for (const source of [[], legs]) {
    expect(preview(doc, [{ kind:'updateVisit', visitId:visit.id, title:visit.title },
      { kind:'replaceDayRoutes', dayId:day.id, legs }], source))
      .toMatchObject({ ok:false, document:doc, findings:[{ code:'PROPOSAL_NO_EFFECT' }] });
  }
  const evidence = legs.map((r, i) => i ? r : { ...r, retrievedAt: when, expiresAt: '2026-12-01T00:00:00Z' });
  expect(preview(doc, [{ kind:'replaceDayRoutes', dayId:day.id, legs:evidence }]).ok).toBe(true);
  expect(preview(doc, [{ kind:'updateVisit', visitId:visit.id, title:visit.title }], [evidence[0]!]).ok).toBe(true);
  expect(preview(doc, [{ kind:'updateVisit', visitId:visit.id, title:visit.title }], [{...evidence[0]!, toPlaceId:'other-city'}]))
    .toMatchObject({ok:false, findings:[{code:'PROPOSAL_NO_EFFECT'}]});
});
