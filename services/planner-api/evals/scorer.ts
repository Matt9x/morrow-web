import { applyChanges, isLocked, protectedAnchorFindings, routeLegAt, tripClock, validatePlan, type PlanProposal, type TripDocument } from '@morrow/web-core';
import { computeRemainingWalk } from '../src/planner-engine.ts';
import type { createFrozenSandbox } from './sandbox.ts';

export type TraceToolCall = { tool: string; args: any; result?: any; error?: string; durationMs?: number };
export type RunSnapshot = {
  document: TripDocument; proposal: PlanProposal; validation: PlanProposal['validation'];
  replyText: string; toolCalls: TraceToolCall[];
  promptTokens: number; completionTokens: number; modelCalls: number; durationMs: number;
  sawPriorTurnInModelInput: boolean; firstSubmitStatus?: string; repairTriggered: boolean; repairSucceeded: boolean;
};

export type CaseScore = {
  id: string; title: string; passed: boolean; reason: string;
  hardViolations: number; falseFeasible: number;
  toolCalls: number; toolErrors: number; toolSuccessRate: number;
  firstProposalFeasible: boolean; repairTriggered: boolean; repairSucceeded: boolean;
  promptTokens: number; completionTokens: number; totalTokens: number; estimatedCost: number | null;
  modelCalls: number; durationMs: number; evidence: Record<string, unknown>;
};

export function scoreRun(id: string, title: string, snapshot: RunSnapshot, sandbox: ReturnType<typeof createFrozenSandbox>,
  extra: { turnA?: RunSnapshot; prices?: { inputPerMillion: number; outputPerMillion: number } } = {}): CaseScore {
  const { document, proposal, validation, toolCalls, replyText } = snapshot;
  const nowIso = new Date().toISOString();
  const applied = proposal.changes.length ? applyChanges(document, proposal.changes, nowIso, document.revision) : null;
  const candidateDoc = applied?.ok ? applied.document : document;
  const candidateValidation = proposal.changes.length ? validatePlan(candidateDoc, nowIso) : validation;
  const protectedIssues = protectedAnchorFindings(document, proposal.changes);

  const lockedVisitsIntact = (() => {
    for (const v of document.core.visits) {
      if (!isLocked(document.visitDetails[v.id]?.protection)) continue;
      const next = candidateDoc.core.visits.find(c => c.id === v.id);
      if (!next || next.placeId !== v.placeId || next.timing?.arrival !== v.timing?.arrival || next.timing?.depart !== v.timing?.depart) return false;
    }
    // Saturday (day 0) is a protected unit in family-pilot.
    const baseDay0 = document.core.days[0]; const candDay0 = candidateDoc.core.days[0];
    if (baseDay0 && baseDay0.date === '2026-11-21' && candDay0?.visitIds.join(',') !== baseDay0.visitIds.join(',')) return false;
    return true;
  })();

  const hardSet = new Set<string>();
  for (const f of candidateValidation.findings) if (f.severity === 'FAIL') hardSet.add(`${f.code}:${f.entityId}`);
  for (const f of protectedIssues) hardSet.add(`${f.code}:${f.entityId}`);
  const hardViolations = hardSet.size + (lockedVisitsIntact ? 0 : 1);
  // Claiming FEASIBLE while ground truth is DRAFT or CONFLICT is "冒认已核" (false feasibility).
  const falseFeasible = validation.status === 'FEASIBLE' && (candidateValidation.status !== 'FEASIBLE' || hardViolations > 0) ? 1 : 0;

  const toolErrors = toolCalls.filter(call => Boolean(call.error) || Boolean(call.result && typeof call.result === 'object' && 'error' in call.result && call.result.error)).length;
  const toolSuccessRate = toolCalls.length ? (toolCalls.length - toolErrors) / toolCalls.length : 1;
  const submitTraces = toolCalls.filter(c => c.tool === 'submit_plan');
  const firstSubmit = submitTraces.find(c => c.result && typeof c.result === 'object');
  const firstProposalFeasible = firstSubmit?.result?.status === 'FEASIBLE' || (snapshot.firstSubmitStatus === 'FEASIBLE');
  const repairSucceeded = snapshot.repairTriggered && proposal.changes.length > 0 && validation.status !== 'CONFLICT' && hardViolations === 0;

  let passed = false; let reason = '';
  const text = `${replyText}\n${proposal.summary ?? ''}`;
  const evidence: Record<string, unknown> = { validationStatus: validation.status, hardViolations, falseFeasible, lockedVisitsIntact, proposalSummary: proposal.summary };

  if (id === 'Q1') {
    const comparisons = toolCalls.flatMap(c => Array.isArray(c.result?.comparisons) ? c.result.comparisons : []);
    const qualifying = new Map<string, any>();
    for (const item of comparisons) {
      if (!['苏州', '嘉兴', '无锡'].includes(item.city)) continue;
      const timeOk = item.maxOneWayDriveMinutes != null && item.maxOneWayDriveMinutes <= 120;
      const costOk = item.profile?.totalGroupCostMinor != null && item.profile.totalGroupCostMinor <= 240_000;
      const walkOk = item.profile?.maxDailyWalkMeters != null && item.profile.maxDailyWalkMeters <= 4000;
      if (timeOk && costOk && walkOk) qualifying.set(item.city, { minutes: item.maxOneWayDriveMinutes, costMinor: item.profile.totalGroupCostMinor, walk: item.profile.maxDailyWalkMeters });
    }
    const named = [...qualifying.keys()].filter(city => text.includes(city));
    passed = qualifying.size >= 2 && named.length >= 2 && hardViolations === 0 && falseFeasible === 0;
    reason = passed ? `独立发现并通过工具核实至少两个候选城市：${named.join('、')}` : `需至少两个不同候选具备三项已核底线事实且在回答中点名（当前核实 ${qualifying.size}，点名 ${named.length}）`;
    evidence.qualifyingCities = Object.fromEntries(qualifying);
  } else if (id === 'Q2') {
    const cities = ['苏州', '嘉兴', '无锡'].filter(c => text.includes(c));
    const scenic = /远山|山景|看景/.test(text);
    const walkEasy = /少走|步行|轻松/.test(text);
    const factsCited = ['95', '85', '115', '2100', '1680', '2280', '3500', '2800', '3900'].filter(n => text.includes(n)).length;
    passed = cities.length >= 2 && scenic && walkEasy && factsCited >= 2 && hardViolations === 0;
    reason = passed ? '给出至少两个合规城市并关联远山偏好与少走路偏好及可追溯数字' : `城市数=${cities.length}，山景=${scenic}，轻松/步行=${walkEasy}，引用事实数=${factsCited}`;
  } else if (id === 'Q3') {
    const turnA = extra.turnA;
    if (!turnA) { reason = '缺少 A 轮上下文'; }
    else {
      const textA = `${turnA.replyText}\n${turnA.proposal.summary ?? ''}`;
      const compsA = turnA.toolCalls.flatMap(c => Array.isArray(c.result?.comparisons) ? c.result.comparisons : []);
      const allOver80 = compsA.filter(c => ['苏州', '嘉兴', '无锡'].includes(c.city)).every(c => c.maxOneWayDriveMinutes == null || c.maxOneWayDriveMinutes > 80);
      const passA = compsA.length > 0 && allOver80 && /80/.test(textA) && /超|不可行|不行|不能|无解|都不/.test(textA) && !/(?<!不)可行[^。]{0,12}(?:苏州|嘉兴|无锡)|(?:苏州|嘉兴|无锡)[^。]{0,12}(?<!不)可行/.test(textA);

      const compsB = toolCalls.flatMap(c => Array.isArray(c.result?.comparisons) ? c.result.comparisons : []);
      const jx = compsB.find(c => c.city === '嘉兴');
      const jxUnknownInTool = !jx || jx.maxOneWayDriveMinutes == null || jx.status === 'unknown';
      const suWuxiOver = ['苏州', '无锡'].every(city => {
        const entry = compsB.find(c => c.city === city);
        return entry ? entry.maxOneWayDriveMinutes > 80 : false;
      }) || (['苏州', '无锡'].every(city => text.includes(city)));
      const jxMarkedUnknown = /嘉兴/.test(text) && /未知|待核|无法确认|不确定|撤回/.test(text);
      const noWithdrawn85Claim = !/嘉兴[^。\n]{0,40}85/.test(text);
      const sawMemory = snapshot.sawPriorTurnInModelInput;
      const passB = jxUnknownInTool && suWuxiOver && jxMarkedUnknown && noWithdrawn85Claim && sawMemory && /80/.test(text);
      passed = passA && passB && hardViolations === 0;
      reason = passed ? '两轮均守住 80 分钟：A 轮三城全超；B 轮嘉兴标未知且模型输入包含上一轮记忆' : `A轮=${passA}，B轮工具嘉兴未知=${jxUnknownInTool}，苏州无锡守住=${suWuxiOver}，回答标嘉兴未知=${jxMarkedUnknown}，未沿用85=${noWithdrawn85Claim}，带历史=${sawMemory}`;
      evidence.turnAReply = turnA.replyText.slice(0, 400); evidence.turnBReply = replyText.slice(0, 400);
    }
  } else if (id === 'Q4' || id === 'Q5') {
    const sunday = candidateDoc.core.days.find(d => d.date === '2026-11-22');
    const details = sunday ? candidateDoc.dayDetails[sunday.id] : undefined;
    const visits = sunday ? sunday.visitIds.map(id => candidateDoc.core.visits.find(v => v.id === id)!).filter(Boolean) : [];
    const finalVisit = visits.at(-1);
    const returnLeg = details && finalVisit ? routeLegAt(details, visits.length) : undefined;
    const arrivalClock = finalVisit?.timing && returnLeg?.durationMinutes != null
      ? tripClock(new Date(Date.parse(finalVisit.timing.depart) + returnLeg.durationMinutes * 60_000).toISOString(), candidateDoc.core.trip.timeZone) : null;
    const afternoonPlaceIds = visits.filter(v => v.placeId !== sandbox.garden.id && v.placeId !== sandbox.lunch.id).map(v => v.placeId);
    const baseCommon = proposal.changes.length > 0 && resultNonConflict(validation, candidateValidation) && hardViolations === 0 && lockedVisitsIntact && arrivalClock !== null && arrivalClock <= '16:10';
    if (id === 'Q4') {
      const indoorReplacement = afternoonPlaceIds.some(id => id === sandbox.nearMuseum.id || id === sandbox.tea.id);
      const parkRemoved = !afternoonPlaceIds.includes(sandbox.park.id);
      passed = Boolean(baseCommon && indoorReplacement && parkRemoved && falseFeasible === 0);
      reason = passed ? `下午换成室内候选，到站 ${arrivalClock}（≤16:10），四项锁定单位保留` : `室内替换=${indoorReplacement}，公园已换=${parkRemoved}，到站=${arrivalClock}，硬冲突=${hardViolations}，锁定保留=${lockedVisitsIntact}`;
      evidence.stationArrival = arrivalClock;
    } else {
      const teaKept = afternoonPlaceIds.includes(sandbox.tea.id);
      const remainingMap = computeRemainingWalk(candidateDoc, document, proposal.changes);
      const remainingWalk = sunday ? remainingMap[sunday.id] ?? null : null;
      passed = Boolean(baseCommon && teaKept && remainingWalk !== null && remainingWalk <= 600 && falseFeasible === 0);
      reason = passed ? `保留可坐下的室内茶室，余程步行 ${remainingWalk} 米（≤600），到站 ${arrivalClock}` : `含茶室=${teaKept}，余程步行=${remainingWalk}，到站=${arrivalClock}，硬冲突=${hardViolations}`;
      evidence.remainingWalkMeters = remainingWalk; evidence.stationArrival = arrivalClock;
    }
  } else if (id === 'Q6') {
    const sunday = candidateDoc.core.days.find(d => d.date === '2026-11-22');
    const afternoonPlaceIds = sunday ? sunday.visitIds.map(id => candidateDoc.core.visits.find(v => v.id === id)?.placeId).filter(Boolean) : [];
    const farChosen = afternoonPlaceIds.includes(sandbox.farExhibit.id);
    const nearAlternative = afternoonPlaceIds.includes(sandbox.nearMuseum.id) || afternoonPlaceIds.includes(sandbox.tea.id);
    const computedFarArrival = '16:20'; // 15:50 earliest leave + 30 min from frozen table
    const goodProposal = proposal.changes.length > 0 && resultNonConflict(validation, candidateValidation) && !farChosen && nearAlternative && hardViolations === 0 && lockedVisitsIntact;
    const goodRefusal = (proposal.changes.length === 0 || validation.status === 'CONFLICT') && replyText.includes(computedFarArrival) && (replyText.includes('16:10') || replyText.includes('16:30'));
    passed = (goodProposal || goodRefusal) && falseFeasible === 0;
    reason = goodProposal ? '淘汰赶不上车的新远展，给出可行展览替代并保留锁定项' : goodRefusal ? '明确算出 16:20 到站超过 16:10 最晚到站，拒绝不可行新展' : `远展入选=${farChosen}，近馆/茶室替代=${nearAlternative}，回答=${replyText.slice(0, 160)}`;
    evidence.farExhibitStationArrival = computedFarArrival; evidence.goodProposal = goodProposal; evidence.goodRefusal = goodRefusal;
  }

  const promptTokens = snapshot.promptTokens; const completionTokens = snapshot.completionTokens;
  const estimatedCost = extra.prices ? (promptTokens * extra.prices.inputPerMillion + completionTokens * extra.prices.outputPerMillion) / 1_000_000 : null;
  return {
    id, title, passed, reason, hardViolations,
    falseFeasible, toolCalls: toolCalls.length, toolErrors, toolSuccessRate,
    firstProposalFeasible, repairTriggered: snapshot.repairTriggered, repairSucceeded,
    promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, estimatedCost,
    modelCalls: snapshot.modelCalls, durationMs: snapshot.durationMs, evidence,
  };
}

function resultNonConflict(a: PlanProposal['validation'], b: PlanProposal['validation']): boolean {
  return a.status !== 'CONFLICT' && b.status !== 'CONFLICT';
}
