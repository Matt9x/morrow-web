import { describe, expect, it } from 'vitest';
import { asTrip, assess, briefMembers, clarifier, easy, gentle, listed, newDraft, parseBrief, rank, samples, walkLimit, type Snapshot } from './decisions.ts';

function three() { return { ...newDraft(), scope: 'three' as const }; }
describe('目的地发现', () => {
  it('按任一单程上限区分超标、未知和真实零值', () => {
    const d = { ...three(), travelCap: 80 };
    expect(listed(d).map(c => assess(d,c).status)).toEqual(['excluded','excluded','excluded']);
    const masked = { ...d, maskJiaxing: true };
    expect(listed(masked).map(c => assess(masked,c).status)).toEqual(['excluded','unknown','excluded']);
    expect(assess(three(), { ...samples[1], travel: 0 }).status).toBe('possible');
    expect(() => asTrip(masked,listed(masked)[1])).toThrow();
  });
  it('人数、日期或天数变化后不可用旧报价断言硬违例或可行', () => {
    for (const patch of [{people:4},{days:1},{date:'2026-11-28'}]) {
      const d = { ...three(), budget:100, ...patch };
      const current = assess(d, samples[1]); expect(current.status).toBe('unknown'); expect(current.problems).toEqual([]);
    }
  });
  it('每人单独的步行底线在比较和正式行程里一致', () => {
    const d = three(); d.members[1].walkCap = 3000; d.members[0].wish = '山景'; d.returnBy='18:00';
    expect(walkLimit(d)).toBe(3000);
    expect(assess(d, samples[2]).status).toBe('excluded');
    expect(assess(d, samples[1]).status).toBe('unknown');
    const req = asTrip(d, { ...samples[1], returnAt:'17:58' });
    expect(req.maxWalkMeters).toBe(3000); expect(req.totalBudgetMinor).toBe(240000);
    expect(req.naturalLanguage).toContain('18:00'); expect(req.naturalLanguage).toContain('120分钟');
    expect(req.preferences).toContain('山景');
  });
  it('仅在不同答案真的改变首选时追问，保留共同软偏好', () => {
    const d = three(); d.members[0].wish = '山景'; d.members[1].wish = easy;
    const items = listed(d).map(c => assess(d,c));
    expect(clarifier(items, d)).toEqual(['山景', easy]);
    expect(rank(items,'山景')[0].card.city).toBe('无锡');
    expect(rank(items,easy)[0].card.city).toBe('嘉兴');
    expect(clarifier(items.slice(0,1),d)).toEqual([]);
    expect(clarifier(items,{...d, focus:easy})).toEqual([]);
    expect(asTrip({...d, focus:easy},samples[1]).preferences).toContain('共同优先：' + easy);
  });
  it('被家人否决的地点不再推荐或确认', () => {
    const d = { ...three(), rejected: samples.map(c=>c.id) };
    expect(rank(listed(d).map(c=>assess(d,c)), '')).toEqual([]);
    expect(() => asTrip(d,samples[0])).toThrow();
  });
  it('其它出发地可用自录资料，日期匹配的证据优先于旧资料', () => {
    const d = { ...three(), origin:'青岛', scope:'own' as const };
    const source: Snapshot = { ...samples[1], id:'manual', city:'烟台', origin:'青岛', source:'家人核查的时刻表', kind:'entered' };
    d.custom = [source, {...source, id:'old', date:'2025-11-21'}];
    expect(listed(d)).toEqual([source]); expect(asTrip(d,source).city).toBe('烟台');
    expect(asTrip(d,source).naturalLanguage).toContain('自行录入');
  });
  it('明确数值可核对，否定要求不会当作喜欢', () => {
    expect(parseBrief('3人，2天，预算2400元，门到门不超过120分钟，每天步行4000米，18:00前到家')).toEqual({
      people:3,days:2,budget:2400,travelCap:120,walkCap:4000,returnBy:'18:00',
    });
    expect(briefMembers('有人想看远山，家人喜欢轻松，不想去水乡').map(m=>m.wish)).toEqual(['山景',gentle]);
  });
});

