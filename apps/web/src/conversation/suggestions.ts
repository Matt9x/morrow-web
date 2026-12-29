import { applyProposal, createId, isLocked, tripClock, type PlanChange, type PlanProposal, type TripDocument } from '@morrow/web-core';

type Day = TripDocument['core']['days'][number];
type Visit = TripDocument['core']['visits'][number];

function targets(doc: TripDocument, day: Day) {
  const visits = day.visitIds.map(id => doc.core.visits.find(v => v.id === id)!);
  const flexible = visits.filter(v => !isLocked(doc.visitDetails[v.id]?.protection));
  const replaceable = flexible.filter(v => !doc.visitDetails[v.id]?.mustVisit &&
    !doc.request.mustVisit.includes(doc.placeDetails[v.placeId]?.name ?? v.title));
  const afternoon = replaceable.find(v => {
    const arrival = tripClock(v.timing?.arrival, doc.core.trip.timeZone);
    return arrival >= '12:00' && arrival < '18:00';
  });
  return { visits, flexible, afternoon, replaceable };
}

export function shortcuts(doc: TripDocument, day: Day) {
  const { visits, flexible, afternoon, replaceable } = targets(doc, day);
  const options = [afternoon ? '下午下雨换室内' : replaceable.length ? '换成室内活动' : '加一站室内展览'];
  if (flexible.length >= 2) options.push('顺路重排');
  if (!visits.some(v => /晚饭|晚餐/.test(v.title))) options.push(visits.length ? '查顺路晚饭' : '安排晚饭');
  if (doc.request.totalBudgetMinor) options.push('预算收紧');
  if (options.length < 4 && doc.request.maxWalkMeters !== 0) options.push('少走一点');
  if (options.length < 3) options.push('加段休息');
  if (options.length < 3) options.push('加一站咖啡馆');
  return options;
}

export function validatePreview(doc: TripDocument, proposal: PlanProposal): PlanProposal {
  const checked = applyProposal(doc, proposal);
  const validation = checked.ok ? checked.validation : { status: 'CONFLICT' as const, findings: checked.findings };
  // The planner can flag additional gaps (e.g. time-specific coverage), never override a local failure.
  if (checked.ok && proposal.validation.status === 'DRAFT' && proposal.validation.findings.length) {
    for (const f of proposal.validation.findings) {
      if (!validation.findings.some(other => other.code === f.code && other.entityId === f.entityId)) validation.findings.push(f);
    }
    validation.status = 'DRAFT';
  }
  return { ...proposal, validation };
}

export function selectAlternativeProposal(doc: TripDocument, current: PlanProposal | null, alternatives: readonly PlanProposal[], alt: PlanProposal): {
  proposal: PlanProposal; alternatives: PlanProposal[];
} {
  const proposal = validatePreview(doc, alt);
  const nextAlternatives = current && current.id !== alt.id
    ? [current, ...alternatives.filter(item => item.id !== alt.id)].slice(0, 3)
    : alternatives.filter(item => item.id !== alt.id);
  return { proposal, alternatives: nextAlternatives };
}

export function offlinePlan(doc: TripDocument, day: Day, prompt: string) {
  const { visits, flexible, afternoon, replaceable } = targets(doc, day);
  const suggestions: PlanChange[] = [];
  let summary = '';
  let reply = '';
  function suggestPlace(title: string, original?: Visit) {
    const fields = { title, place: { id: createId('demo'), name: title, coordinate: null, address: null, adcode: null,
      provenance: 'SYNTHETIC' as const, retrievedAt: null, expiresAt: null, applicableDate: day.date, estimated: true },
      timing: original?.timing ?? null, minimumStayMinutes: original?.minimumStayMinutes ?? null, costMinor: null };
    suggestions.push(original ? { kind: 'replaceVisit', visitId: original.id, ...fields }
      : { kind: 'addVisit', dayId: day.id, ...fields });
  }
  if (/预算|省钱|花费/.test(prompt)) {
    const budget = doc.request.totalBudgetMinor;
    if (!budget) return { reply: '先在行程约束里填一个总预算，我就能帮你试算。' };
    const next = Math.floor(budget * .9);
    suggestions.push({ kind: 'setConstraints', request: { totalBudgetMinor: next } });
    summary = '总预算下调一成';
    reply = '先试算少花一成，保留原有活动和已填费用。';
  } else if (/少走|步行/.test(prompt)) {
    const limit = doc.request.maxWalkMeters;
    if (limit === 0) return { reply: '步行上限已经是零，不能再收紧了。' };
    const next = limit ? Math.floor(limit * .8) : 5000;
    suggestions.push({ kind: 'setConstraints', request: { maxWalkMeters: next } });
    summary = '收紧每日步行上限';
    reply = '先设一个更短的步行上限，再核对每段路程。';
  } else if (/晚饭|晚餐|吃饭/.test(prompt)) {
    const last = visits.at(-1);
    suggestPlace(last ? last.title + '附近晚餐' : doc.request.city + '晚餐');
    summary = '给晚餐留一站';
    reply = last ? '先把晚饭放在最后一站附近。具体餐厅和步行距离还要核实。' : '先留出晚餐这一站，餐厅和时间可以再定。';
  } else if (/顺路|顺序|重排/.test(prompt)) {
    if (flexible.length < 2) return { reply: '这一天可调整的地点不足两处，先保留原顺序。' };
    const [a,b] = flexible;
    const ia = day.visitIds.indexOf(a.id), ib = day.visitIds.indexOf(b.id);
    suggestions.push({ kind: 'moveVisit', visitId: b.id, targetDayId: day.id, atIndex: ia });
    if (ib !== ia + 1) suggestions.push({ kind: 'moveVisit', visitId: a.id, targetDayId: day.id, atIndex: ib });
    if (a.timing || b.timing) suggestions.push({ kind: 'updateVisit', visitId: a.id, timing: b.timing }, { kind: 'updateVisit', visitId: b.id, timing: a.timing });
    summary = '对调两站的游览顺序';
    reply = '试试交换两处可调整的地点。新路线还没核实，暂时无法判断是否更快。';
  } else if (/咖啡/.test(prompt)) {
    suggestPlace('咖啡馆');
    summary = '给咖啡留一站';
    reply = '先留一处喝咖啡的空档，具体地点待定。';
  } else if (/休息|轻松|放慢/.test(prompt)) {
    suggestPlace('茶歇与休息');
    summary = '留出一段休息时间';
    reply = '在当天加一段茶歇，时长可以按体力再定。';
  } else if (/下雨|雨天|室内|展览/.test(prompt)) {
    const original = /加一站/.test(prompt) ? undefined : /下午/.test(prompt) ? afternoon : afternoon ?? replaceable.at(-1);
    if (!original && /换|改/.test(prompt)) return { reply: '这个时段没有可替换的活动。已锁定和必去地点都保留了。' };
    const indoor = original?.title.includes('博物馆') ? '室内艺术展' : doc.request.city + '博物馆';
    suggestPlace(indoor, original);
    summary = original ? '把' + (original === afternoon ? '下午' : '这一站') + '换到室内' : '新增一处室内展览';
    reply = original ? '沿用原来的时段，改去室内看展。开放时间和交通还要核实。' : '加一处室内备选，具体场次和交通待核实。';
  } else {
    return { reply: '本地演示可以试试“' + shortcuts(doc, day).slice(0, 3).join('”“') + '”。' };
  }
  const now = Date.now();
  return { reply, proposal: validatePreview(doc, { id: createId('proposal'), baseRevision: doc.revision,
    createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 15 * 60000).toISOString(),
    summary, changes: suggestions, sources: [], validation: { status: 'DRAFT', findings: [] } }) };
}
