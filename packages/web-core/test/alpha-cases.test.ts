import { describe, expect, it } from 'vitest';
import { applyProposal } from '../src/index.ts';
import { assess, clarifier, easy, listed, newDraft, rank } from '../../../apps/web/src/family-discovery/decisions.ts';
import { assessRepair, type Occasion } from '../../../apps/web/src/family-repair/assess.ts';
import { createFamilySample, sampleOptions } from '../../../apps/web/src/family-repair/sample.ts';

// Expected values are transcribed from the published task cards. Each repair starts from a fresh trip.
function exercise(occasion: Occasion) {
  const doc = createFamilySample();
  const target = doc.core.visits.find(v => v.title === '户外公园')!;
  const options = sampleOptions(doc, target.id, occasion);
  const outcomes = options.map(opt => assessRepair(doc, { targetId: target.id, occasion, remainingWalk: 600 }, opt));
  return { doc, target, outcomes };
}

describe('family-pilot-v1 | synthetic casebook', () => {
  it('Q1 · 从零提两个不同且符合三项底线的目的地', () => {
    const draft = newDraft();
    const cards = rank(listed(draft).map(card => assess(draft, card)), '').slice(0, 2);
    expect(new Set(cards.map(c => c.card.city)).size).toBe(2);
    for (const { card } of cards) {
      expect(card.travel).toBeTypeOf('number'); expect(card.travel!).toBeLessThanOrEqual(120);
      expect(card.cost).toBeTypeOf('number'); expect(card.cost!).toBeLessThanOrEqual(2400);
      expect(card.walk).toBeTypeOf('number'); expect(card.walk!).toBeLessThanOrEqual(4000);
    }
  });
  it('Q2 · 哪个成员的偏好优先会改变首选城市', () => {
    const draft = newDraft(); draft.scope = 'three';
    draft.members[0]!.wish = '山景'; draft.members[1]!.wish = easy;
    const cards = listed(draft).map(card => assess(draft, card));
    expect(clarifier(cards, draft)).toEqual(expect.arrayContaining(['山景', easy]));
    expect(rank(cards, '山景')[0]?.card.city).toBe('无锡');
    expect(rank(cards, easy)[0]?.card.city).toBe('嘉兴');
  });
  it('Q3 · 80 分钟上限下区分不可能和资料未取得', () => {
    const draft = newDraft(); draft.scope = 'three'; draft.travelCap = 80;
    const statuses = () => Object.fromEntries(listed(draft).map(card => [card.city, assess(draft, card).status]));
    expect(statuses()).toEqual({ 苏州: 'excluded', 嘉兴: 'excluded', 无锡: 'excluded' });
    draft.maskJiaxing = true;
    expect(statuses()).toEqual({ 苏州: 'excluded', 嘉兴: 'unknown', 无锡: 'excluded' });
  });
  it('Q4 · 雨天换近馆，15:45 到站，其他四个安排不动', () => {
    const { doc, target, outcomes } = exercise('rain');
    const allowed = outcomes.filter(o => o.eligible).map(o => o.option.name);
    expect(allowed).toEqual(expect.arrayContaining(['近处室内展馆', '室内茶室']));
    const near = outcomes.find(o => o.option.name === '近处室内展馆')!;
    expect(near.notes.join(' ')).toContain('15:45');
    const next = applyProposal(doc, near.proposal); expect(next.ok).toBe(true);
    const others = (d: typeof doc) => d.core.visits.filter(v => v.id !== target.id);
    expect(others(doc)).toHaveLength(4); expect(others(next.document)).toEqual(others(doc));
    expect(others(next.document).map(v => next.document.visitDetails[v.id])).toEqual(others(doc).map(v => doc.visitDetails[v.id]));
  });
  it('Q5 · 600 米余量中仍有一个可坐下的活动', () => {
    const { outcomes } = exercise('fatigue');
    const tea = outcomes.find(o => o.option.name === '室内茶室')!;
    expect(tea.eligible).toBe(true); expect(tea.walking).toBe(350);
    expect(tea.notes.join(' ')).toContain('15:10');
    expect(outcomes.find(o => o.option.name === '近处室内展馆')?.eligible).toBe(false);
  });
  it('Q6 · 远展 16:40 才能进站，保留能赶车的替代展览', () => {
    const { outcomes } = exercise('add');
    const far = outcomes.find(o => o.option.name === '远处特展')!;
    expect(far.eligible).toBe(false);
    const why = far.proposal.validation.findings.map(f => f.message).join(' ');
    for (const clock of ['16:10', '16:20', '16:30', '16:40']) expect(why).toContain(clock);
    expect(outcomes.find(o => o.option.name === '近处室内展馆')?.eligible).toBe(true);
  });
});
