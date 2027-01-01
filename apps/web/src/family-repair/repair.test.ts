import { describe, expect, it } from 'vitest';
import { applyChanges, applyProposal } from '@morrow/web-core';
import { assessRepair, rankReviews, localClock, suggestLocalAlternatives, type Occasion } from './assess';
import { createFamilySample, sampleOptions } from './sample';
function household(occasion: Occasion) {
  const doc = createFamilySample();
  const targetId = doc.core.visits.find(v => v.title === '户外公园')!.id;
  const request = { targetId, occasion, remainingWalk: 600 };
  const options = sampleOptions(doc, targetId, occasion);
  return { doc, targetId, request, options, results: rankReviews(options.map(o => assessRepair(doc, request, o))) };
}
describe('局部改程', () => {
  it('Q4 近馆可保存合成草案，保留原 ID、锁定时刻、其他天和未变路线', () => {
    const { doc, targetId, results } = household('rain');
    const near = results[0]!;
    expect(near.option.name).toBe('近处室内展馆');
    expect(near.proposal.validation.status).toBe('DRAFT');
    expect(near.notes.join()).toContain('15:45');
    const applied = applyProposal(doc, near.proposal);
    expect(applied.ok, JSON.stringify(applied.validation)).toBe(true);
    const next = applied.document;
    expect(next.core.visits.find(v => v.id === targetId)?.title).toBe('近处室内展馆');
    expect(next.core.days.map(d=>d.visitIds)).toEqual(doc.core.days.map(d=>d.visitIds));
    expect(next.core.visits.filter(v => v.id !== targetId)).toEqual(doc.core.visits.filter(v=>v.id !== targetId));
    const [sat, sun] = doc.core.days;
    expect(next.dayDetails[sat!.id]).toEqual(doc.dayDetails[sat!.id]);
    expect(next.dayDetails[sun!.id]!.legs.slice(0,2)).toEqual(doc.dayDetails[sun!.id]!.legs.slice(0,2));
    expect(near.protectedNames).toHaveLength(4);
  });
  it('Q5 余程上限涵盖馆内及接驳，先保留一个活动', () => {
    const { results } = household('fatigue');
    expect(results[0]!.option.name).toBe('室内茶室');
    expect(results[0]!.walking).toBe(350);
    expect(results.find(r=>r.option.name === '近处室内展馆')?.eligible).toBe(false);
    expect(results.find(r=>r.option.name === '直接返站')?.walking).toBe(220);
  });
  it('Q6 远展最早 16:40 就绪，十分钟误车；近展有 25 分钟余量', () => {
    const { results } = household('add');
    const far = results.find(r=>r.option.name === '远处特展')!;
    expect(far.eligible).toBe(false);
    expect(far.proposal.validation.findings.map(v=>v.message).join()).toContain('16:40');
    expect(results[0]!.notes.join()).toContain('16:10');
    expect(results[0]!.option.name).toBe('近处室内展馆');
  });
  it('更改午餐出发时间后不套模拟路线；自填未知仍是草案', () => {
    const { doc, request, options } = household('rain');
    const lunch = doc.core.visits.find(v => v.title === '预约午餐')!;
    const unlocked = applyChanges(doc, [{kind:'updateVisit',visitId:lunch.id,protection:null}]);
    expect(unlocked.ok).toBe(true);
    const next = applyChanges(unlocked.document, [{kind:'updateVisit',visitId:lunch.id,timing:{arrival:lunch.timing!.arrival,depart:'2026-11-22T13:05:00+08:00'}}]);
    expect(next.ok).toBe(true);
    expect(sampleOptions(next.document,request.targetId,'rain')).toHaveLength(0);
    const review = assessRepair(doc, request, {...options[0]!, simulated:false, outbound:{minutes:null,walking:null}});
    expect(review.proposal.validation.status).toBe('DRAFT');
    expect(review.proposal.validation.findings.some(f=>f.code==='CONNECTION_UNKNOWN')).toBe(true);
  });
  it('拒绝替换已完成节点，真实新活动可插在公园与车站之间', () => {
    const { doc, request, options, targetId } = household('add');
    const lunch = doc.core.visits.find(v=>v.title === '预约午餐')!;
    expect(assessRepair(doc,{...request,targetId:lunch.id}, options[0]!).eligible).toBe(false);
    const candidate = {...options[1]!,simulated:false,action:'insert' as const,arrival:'15:25',depart:'15:35',
      inbound:{minutes:5,walking:50},outbound:{minutes:25,walking:80}};
    const review = assessRepair(doc,request,candidate);
    expect(review.eligible,JSON.stringify(review.proposal.validation.findings)).toBe(true);
    const applied = applyProposal(doc,review.proposal);
    expect(applied.ok,JSON.stringify(applied.validation)).toBe(true);
    const ids = applied.document.core.days[1]!.visitIds, i = ids.indexOf(targetId);
    expect(applied.document.core.visits.find(v=>v.id===ids[i+1])?.title).toBe(candidate.name);
  });
  it('非课题行程可自动跳过体力消耗点，用自填距离重新核算并保留其他地点', () => {
    const { doc, request, targetId } = household('fatigue');
    doc.request.preferences = [];
    expect(sampleOptions(doc, targetId, 'fatigue')).toHaveLength(0);
    const [direct] = suggestLocalAlternatives(doc, targetId, 'fatigue');
    const unknown = assessRepair(doc, request, direct!);
    expect(unknown.walking).toBeNull();
    expect(unknown.proposal.validation.status).toBe('DRAFT');
    const filled = assessRepair(doc, request, { ...direct!, inbound: {minutes:30, walking:220} });
    expect(filled.walking).toBe(220);
    const result = applyProposal(doc, filled.proposal);
    expect(result.ok).toBe(true);
    expect(result.document.core.visits.length).toBe(doc.core.visits.length-1);
    expect(result.document.core.visits.some(v => v.id === targetId)).toBe(false);
  });
  it('雨天题拒绝只新增室内点仍保留公园；不同偏移的时间转换到上海', () => {
    const { doc, request, options } = household('rain');
    const result = assessRepair(doc, request, { ...options[0]!, action:'insert' });
    expect(result.proposal.validation.findings.map(f=>f.code)).toContain('INDOOR_ACTIVITY_MISSING');
    expect(localClock('2026-11-22T08:30:00Z')).toBe('16:30');
    expect(localClock('2026-11-22T09:30:00+01:00')).toBe('16:30');
  });
  it('复用指定出发时刻的有效路线；不同班次或过期数据继续标为未知', () => {
    const {doc, request, targetId} = household('fatigue');
    doc.request.preferences=[];
    const day = doc.core.days[1]!;
    const lunch = doc.core.visits.find(v=>v.title === '预约午餐')!;
    const station = doc.core.visits.find(v=>v.title === '返程车站')!;
    const trace = {...doc.dayDetails[day.id]!.legs[2]!, fromPlaceId:lunch.placeId, toPlaceId:station.placeId,
      durationMinutes:30,walkingMeters:220, provenance:'AMAP' as const, estimated:false,
      retrievedAt:'2026-11-20T11:00:00Z',expiresAt:'2026-11-23T11:00:00Z',departureTime:'13:00'};
    const [direct]=suggestLocalAlternatives(doc,targetId,'fatigue');
    doc.facts=[trace];
    const now='2026-11-22T05:00:00Z';
    expect(assessRepair(doc,request,direct!,now).walking).toBe(220);
    doc.facts=[{...trace, departureTime:'09:00'}];
    expect(assessRepair(doc,request,direct!,now).walking).toBeNull();
    doc.facts=[{...trace, expiresAt:null}];
    expect(assessRepair(doc,request,direct!,now).walking).toBeNull();
  });
  it('request.mustVisit names consistently block local alternatives and replacement assessment (trimmed match)', () => {
    const { doc, targetId, request, options } = household('rain');
    const targetVisit = doc.core.visits.find(v => v.id === targetId)!;
    const placeName = doc.core.places.find(p => p.id === targetVisit.placeId)!.name;
    expect(doc.visitDetails[targetId]!.mustVisit).toBe(false);
    doc.request.mustVisit = [`  ${placeName}  `];

    // suggestLocalAlternatives must reuse isHardMustVisit, not only visitDetails.mustVisit.
    expect(suggestLocalAlternatives(doc, targetId, 'rain')).toEqual([]);
    // assessRepair must flag PROTECTED_VISIT for a request.mustVisit target even when visitDetails.mustVisit is false.
    const review = assessRepair(doc, request, options[0]!);
    expect(review.eligible).toBe(false);
    expect(review.proposal.validation.findings.map(f => f.code)).toContain('PROTECTED_VISIT');

    // Explicit insert action is still allowed next to a must-visit target without PROTECTED_VISIT.
    const addOption = sampleOptions(doc, targetId, 'add')[0]!;
    const insertReview = assessRepair(doc, { ...request, occasion: 'add' }, { ...addOption, action: 'insert' });
    expect(insertReview.proposal.validation.findings.map(f => f.code)).not.toContain('PROTECTED_VISIT');
  });
});

