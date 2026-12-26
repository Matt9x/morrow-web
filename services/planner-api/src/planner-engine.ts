import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateText, streamText, tool, type LanguageModelUsage } from 'ai';
import { z } from 'zod';
import { departureTimeSchema, queryKey, transitDeparture } from './route-utils.ts';
import { createId, applyChanges, applyProposal, canRepairConflict, currencyDefinition, isLocked, localInstant, readProtection, routeLegAt, type PlaceCandidate, type PlanChange, type PlanProposal, type RouteFact, type TripDocument, type ValidationResult } from '@morrow/web-core';

export type PlannerInput = {
  document: TripDocument; prompt: string; mode: 'generate' | 'adjust'; places: Map<string, PlaceCandidate>;
  routes: Map<string, RouteFact>; signal: AbortSignal;
  onStatus?: (status: 'first_proposal_rejected' | 'repair_lookup' | 'repair_finished', message: string) => void;
  searchPlaces: (city: string, query: string, signal: AbortSignal) => Promise<PlaceCandidate[]>;
  estimateRoutes: (from: PlaceCandidate, to: PlaceCandidate, mode: 'walk' | 'transit', date: string, signal: AbortSignal, departureTime?: string) => Promise<RouteFact[]>;
};

const visitCandidate = {
  placeId: z.string(), title: z.string(),
  timing: z.object({ arrival: z.string(), depart: z.string() }).nullable(),
  minimumStayMinutes: z.number().int().nonnegative().nullable(),
};

const candidateChange = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('addVisit'), dayId: z.string(), atIndex: z.number().int().nonnegative().optional(), ...visitCandidate }).strict(),
  z.object({ kind: z.literal('replaceVisit'), visitId: z.string(), ...visitCandidate }).strict(),
  z.object({ kind: z.literal('updateVisit'), visitId: z.string(), title: z.string().optional(), timing: z.object({ arrival: z.string(), depart: z.string() }).nullable().optional(), minimumStayMinutes: z.number().int().nonnegative().nullable().optional() }).strict(),
  z.object({ kind: z.literal('removeVisit'), visitId: z.string() }),
  z.object({ kind: z.literal('moveVisit'), visitId: z.string(), targetDayId: z.string(), atIndex: z.number().int().nonnegative().optional() }),
  z.object({ kind: z.literal('setAnchor'), dayId: z.string(), placeId: z.string().nullable() }),
  z.object({ kind: z.literal('replaceDayRoutes'), dayId: z.string(), routeKeys: z.array(z.string()) }),
]);
const SubmitSchema = z.object({ summary: z.string().min(1).max(1200), changes: z.array(candidateChange).min(1).max(40), routeSourceKeys: z.array(z.string()).max(100).default([]) });
const placeKey = (p: PlaceCandidate) => p.id;

function plannerProjection(document: TripDocument) {
  const core = document.core;
  const visitPlaceIds = new Set(core.visits.map((visit) => visit.placeId));
  return {
    budget: document.request.totalBudgetMinor === null ? null : { amountMinor: document.request.totalBudgetMinor,
      currency: core.trip.currency, minorUnitExponent: currencyDefinition(core.trip.currency).minorUnitExponent },
    days: core.days.map(day => ({ id: day.id, date: day.date, timeZone: day.timeZone, visitIds: [...day.visitIds],
      start: document.dayDetails[day.id]?.anchor ? { id: document.dayDetails[day.id].anchor!.id, name: document.dayDetails[day.id].anchor!.name } : null,
      end: document.dayDetails[day.id]?.endAnchor ? { id: document.dayDetails[day.id].endAnchor!.id, name: document.dayDetails[day.id].endAnchor!.name } : null })),
    places: core.places.filter((place) => visitPlaceIds.has(place.id)).map((place) => ({ id: place.id, name: place.name, coordinate: place.coordinate ? { latitude: place.coordinate.latitude, longitude: place.coordinate.longitude, crs: place.coordinate.crs } : null })),
    visits: core.visits.map((visit) => ({ id: visit.id, dayId: visit.dayId, placeId: visit.placeId, title: visit.title, timing: visit.timing ? { arrival: visit.timing.arrival, depart: visit.timing.depart } : null, minimumStayMinutes: visit.minimumStayMinutes,
      mustVisit: document.visitDetails[visit.id]?.mustVisit ?? false,
      protection: readProtection(document.visitDetails[visit.id]?.protection) ?? null,
      bufferBeforeMinutes: document.visitDetails[visit.id]?.bufferBeforeMinutes ?? 0 })),
  };
}

// Reconstruct the rejected candidate against the same revision, solely to explain its failing legs.
function repairContext(document: TripDocument, changes: PlanChange[], failures: ValidationResult['findings']) {
  const result = applyChanges(document, changes);
  if (!result.ok) return [];
  const candidate = result.document;
  const affected = new Set(failures.map(f => f.entityId));
  const involvedDays = new Set(changes.flatMap(c => 'dayId' in c ? [c.dayId] : 'visitId' in c ?
    [document.core.visits.find(v => v.id === c.visitId)?.dayId] : []));
  const timeZone = document.core.trip.timeZone;
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone, hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
  return candidate.core.days.filter(day => involvedDays.has(day.id) || affected.has(day.id) || day.visitIds.some(v => affected.has(v))).map(day => {
    const visits = day.visitIds.map(id => candidate.core.visits.find(v => v.id === id)!);
    const details = candidate.dayDetails[day.id];
    const connections = visits.flatMap((v, i) => {
      const previous = visits[i - 1];
      const leg = routeLegAt(details, i);
      const minutes = leg?.durationMinutes;
      const previousId = previous?.placeId ?? details?.anchor?.id;
      if (!v.timing || !leg || minutes == null || leg.fromPlaceId !== previousId || leg.toPlaceId !== v.placeId) return [];
      const departure = previous?.timing?.depart ?? localInstant(day.date, document.request.dailyStart, timeZone);
      if (!departure) return [];
      const arrival = Date.parse(departure) + minutes * 60000;
      const buffer = candidate.visitDetails[v.id]?.bufferBeforeMinutes ?? 0;
      const ready = arrival + buffer * 60000;
      if (!Number.isFinite(ready) || ready <= Date.parse(v.timing.arrival)) return [];
      return [{ from: previous?.title ?? details?.anchor?.name, to: v.title, fromPlaceId: previousId, toPlaceId: v.placeId,
        departure: clock.format(Date.parse(departure)), durationMinutes: minutes, arrival: clock.format(arrival),
        bufferMinutes: buffer, ready: clock.format(ready), scheduled: clock.format(Date.parse(v.timing.arrival)) }];
    });
    const locked = visits.filter(v => isLocked(candidate.visitDetails[v.id]?.protection)).map(v => ({
      visitId: v.id, title: v.title, protection: readProtection(candidate.visitDetails[v.id].protection) ?? null, timing: v.timing,
      bufferMinutes: candidate.visitDetails[v.id].bufferBeforeMinutes ?? 0 }));
    return { dayId: day.id, date: day.date, connections, locked };
  });
}

export type PlannerOptions = { apiKey: string; baseURL: string; modelId?: string; fetch?: typeof fetch };
export async function runPlanner(input: PlannerInput, options: PlannerOptions, factKey: (route: RouteFact) => string,
  stream?: { onText: (text: string) => void; onTool: (name: string) => void }) {
  const provider = createOpenAICompatible({ name: 'agnes', apiKey: options.apiKey, baseURL: options.baseURL, includeUsage: true, fetch: options.fetch });
  type Checked = { proposal: PlanProposal; validation: ValidationResult };
  const run: { final?: Checked; rejected?: Checked; rejectedStep: number; step: number; submissions: number; lookupReported: boolean } = {
    rejectedStep: -1, step: 0, submissions: 0, lookupReported: false,
  };
  function reportRepairLookup() {
    if (run.rejected && run.step > run.rejectedStep && !run.lookupReported) {
      run.lookupReported = true;
      input.onStatus?.('repair_lookup', '正在为新候选核对地点或交通时段。');
    }
  }
  const facts = new Map([...input.places].filter(([, place]) => !place.expiresAt || Date.parse(place.expiresAt) > Date.now()));
  const tripDates = new Set(Array.from({ length: input.document.request.dayCount }, (_, index) => {
    const date = new Date(`${input.document.request.startDate}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + index); return date.toISOString().slice(0, 10);
  }));
  const routeFacts = new Map<string, RouteFact>();
  for (const route of input.routes.values()) {
    if ((!route.expiresAt || Date.parse(route.expiresAt) > Date.now()) && (!route.applicableDate || tripDates.has(route.applicableDate))) {
      routeFacts.set(factKey(route), route);
    }
  }
  // Existing session facts for this trip can be cited without looking up unchanged legs again.
  const activePlaceIds = new Set(input.document.core.visits.map(v => v.placeId));
  for (const details of Object.values(input.document.dayDetails)) {
    if (details.anchor) activePlaceIds.add(details.anchor.id);
    if (details.endAnchor) activePlaceIds.add(details.endAnchor.id);
  }
  const knownRoutes = [...routeFacts].filter(([, r]) => activePlaceIds.has(r.fromPlaceId) && activePlaceIds.has(r.toPlaceId)).map(([key, r]) => ({
    key, from: r.fromPlaceId, to: r.toPlaceId, mode: r.mode, date: r.applicableDate, departure: r.departureTime, minutes: r.durationMinutes,
  }));
  const askAnswers: { question: string; choices: string[] }[] = [];
  const unknownFacts: string[] = [];
  let routeRequests = 0;
  let inFlight = 0;
  const queue: (() => void)[] = [];
  async function limited<T>(fn: () => Promise<T>): Promise<T> {
    if (inFlight >= 3) await new Promise<void>((resolve) => queue.push(resolve));
    inFlight++;
    try { return await fn(); } finally { inFlight--; queue.shift()?.(); }
  }
  const tools = {
    search_places: tool({ description: 'Search real AMap points of interest in the trip city. Use only returned candidate IDs.', inputSchema: z.object({ city: z.string().min(1).max(100), query: z.string().min(1).max(200) }),
      execute: async ({ city, query }) => {
        if (city !== input.document.request.city) return { error: 'CITY_MUST_MATCH_TRIP' };
        reportRepairLookup();
        let places: PlaceCandidate[];
        try { places = await input.searchPlaces(city, query, input.signal); }
        catch (error) {
          if (error instanceof Error && ['MAP_SESSION_LIMIT', 'REQUEST_CAP'].includes(error.message)) { unknownFacts.push('地图请求额度已到本会话上限'); return { error: 'MAP_SESSION_LIMIT' }; }
          throw error;
        }
        for (const p of places) facts.set(placeKey(p), p);
        if (!places.length) unknownFacts.push(`没有找到“${query}”的地图地点结果`);
        return { places: places.slice(0, 10) };
      } }),
    get_route: tool({ description: 'Estimate one walking or transit route between known search result IDs for a travel date. For transit use the actual local departure time (HH:MM). Cite the returned routeKeys when submitting the plan.', inputSchema: z.object({ fromPlaceId: z.string(), toPlaceId: z.string(), mode: z.enum(['walk', 'transit']), date: z.iso.date(), departureTime: departureTimeSchema.optional() }),
      execute: async ({ fromPlaceId, toPlaceId, mode, date, departureTime }) => {
        const from = facts.get(fromPlaceId); const to = facts.get(toPlaceId);
        if (!from || !to) return { error: 'SEARCH_PLACES_FIRST' };
        if (!tripDates.has(date)) return { error: 'DATE_OUTSIDE_TRIP' };
        reportRepairLookup();
        const time = transitDeparture(mode, departureTime);
        const key = queryKey(fromPlaceId, toPlaceId, mode, date, time);
        const cached = [...routeFacts.values()].filter((route) =>
          queryKey(route.fromPlaceId, route.toPlaceId, route.mode, route.applicableDate, route.departureTime) === key);
        if (cached.length) return { routes: cached.slice(0, 3), routeKeys: cached.slice(0, 3).map(factKey) };
        routeRequests++;
        if (routeRequests > (input.mode === 'adjust' ? 20 : 60)) return { error: 'ROUTE_REQUEST_CAP' };
        let routes: RouteFact[];
        try { routes = await limited(() => input.estimateRoutes(from, to, mode, date, input.signal, time)); }
        catch (error) {
          if (error instanceof Error && error.message === 'CITY_CODE_UNKNOWN') { unknownFacts.push('地图未返回公交规划所需的城市代码'); return { error: 'ROUTE_CITY_CODE_UNKNOWN' }; }
          if (error instanceof Error && ['MAP_SESSION_LIMIT', 'REQUEST_CAP'].includes(error.message)) { unknownFacts.push('地图请求额度已到本会话上限'); return { error: 'MAP_SESSION_LIMIT' }; }
          throw error;
        }
        if (!routes.length) unknownFacts.push(`未取得${date}的路线事实（${from.name}至${to.name}）`);
        for (const route of routes) routeFacts.set(factKey(route), route);
        return { routes: routes.slice(0, 3), routeKeys: routes.slice(0, 3).map(factKey) };
      } }),
    ask_clarification: tool({ description: 'Record a concrete unresolved choice for the user when facts conflict or a hard constraint cannot be met.', inputSchema: z.object({ question: z.string().min(1).max(500), choices: z.array(z.string().min(1).max(200)).min(2).max(6) }),
      execute: async ({ question, choices }) => { askAnswers.push({ question, choices }); return { recorded: true }; } }),
    submit_plan: tool({ description: 'Submit a typed preview proposal. Every place and route must be selected by ID from retrieved facts. Never relax any user constraints.', inputSchema: SubmitSchema,
      execute: async (args) => {
        input.signal.throwIfAborted();
        if (run.final || run.submissions >= 2) return { error: 'PROPOSAL_ALREADY_SUBMITTED' };
        if (run.rejected && run.step === run.rejectedStep) return { error: 'READ_VALIDATOR_FEEDBACK_FIRST' };
        run.submissions++;
        if (askAnswers.length) return { error: 'USER_CHOICE_REQUIRED' };
        const changes: PlanChange[] = [];
        for (const change of args.changes) {
          if (change.kind === 'addVisit' || change.kind === 'replaceVisit') {
            const place = facts.get(change.placeId);
            if (!place) return { error: 'PLACE_NOT_RETRIEVED' };
            const { placeId: _placeId, ...schedule } = change;
            changes.push({ ...schedule, place, costMinor: null });
          } else if (change.kind === 'setAnchor') {
            const anchor = change.placeId === null ? null : facts.get(change.placeId);
            if (change.placeId !== null && !anchor) return { error: 'PLACE_NOT_RETRIEVED' };
            changes.push({ kind: 'setAnchor', dayId: change.dayId, anchor: anchor ?? null });
          } else if (change.kind === 'replaceDayRoutes') {
            const legs: RouteFact[] = [];
            for (const key of change.routeKeys) { const route = routeFacts.get(key); if (!route) return { error: 'ROUTE_NOT_RETRIEVED' }; legs.push(route); }
            changes.push({ kind: 'replaceDayRoutes', dayId: change.dayId, legs });
          } else changes.push(change);
        }
        if (args.routeSourceKeys.some((key) => !routeFacts.has(key))) return { error: 'ROUTE_SOURCE_NOT_RETRIEVED' };
        const date = new Date().toISOString();
        const proposal: PlanProposal = { id: createId('proposal'), baseRevision: input.document.revision, createdAt: date,
          expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(), summary: args.summary,
          changes, sources: args.routeSourceKeys.map((key) => routeFacts.get(key)!), validation: { status: 'DRAFT', findings: [] } };
        const applied = applyProposal(input.document, proposal, date);
        const validation: ValidationResult = applied.ok ? applied.validation : { status: 'CONFLICT', findings: applied.findings };
        if (applied.ok && hasMissingRouteCoverage(applied.document, date)) {
          if (validation.status === 'FEASIBLE') validation.status = 'DRAFT';
          validation.findings.push({ code: 'ROUTE_COVERAGE_UNKNOWN', severity: 'UNKNOWN', message: '至少一个相邻行程点缺少同日、有效的地图路线事实。', entityId: input.document.id });
        }

        proposal.validation = validation;
        if (input.mode === 'adjust' && run.submissions === 1 && canRepairConflict(validation)) {
          run.rejected = { proposal, validation };
          run.rejectedStep = run.step;
          const conflicts = validation.findings.filter(f => f.severity === 'FAIL');
          const affected = repairContext(input.document, changes, conflicts);
          const firstLate = affected.flatMap(day => day.connections)[0];
          const detail = firstLate ? `${firstLate.departure} 离开${firstLate.from}，${firstLate.arrival} 抵达${firstLate.to}，预留 ${firstLate.bufferMinutes} 分钟后最早 ${firstLate.ready} 就绪，已错过 ${firstLate.scheduled} 的安排。` : conflicts.map(f => f.message).join('；');
          input.onStatus?.('first_proposal_rejected', '首案未通过校验：' + detail);
          return { accepted: false, action: 'REPAIR_ONCE', findings: conflicts, affected, baseRevision: input.document.revision,
            guidance: '保留固定和已完成的安排，按实际离开时刻检查这些路段，换成可行候选后重新提交。如果无解，询问用户愿意改变哪项条件。' };
        }
        run.final = { proposal, validation };
        if (run.rejected) input.onStatus?.('repair_finished', validation.status === 'FEASIBLE' ? '修正方案已通过规则检查。'
          : validation.status === 'CONFLICT' ? '第二份方案仍有冲突。' : '修正方案还有待核事项。');
        return { accepted: validation.status !== 'CONFLICT', proposalId: proposal.id, status: validation.status, findings: validation.findings };
      } }),
  };
  const requestBudget = input.mode === 'adjust' ? 3 : 6;
  const request = { model: provider.chatModel(options.modelId ?? 'agnes-3.0-flash'), maxRetries: 0, abortSignal: input.signal,
    prepareStep: ({ stepNumber }: { stepNumber: number }) => { run.step = stepNumber; return {}; },
    stopWhen: ({ steps }: { steps: readonly unknown[] }) => Boolean(run.final) || askAnswers.length > 0 || run.submissions >= 2 || steps.length >= (run.rejected ? run.rejectedStep + 1 + 3 : requestBudget),
    tools,
    system: `你是向野（Morrow）行程规划助手。只能使用工具检索到的地点和路线事实。\n` +
      `已完成或锁定的活动及其进站余量必须保留，优先只替换实际受影响的活动。公交按上一活动实际离开时刻查询，再核对进站余量。用户硬约束不可自行放宽；首案如果返回 REPAIR_ONCE，请优先补查并作一次局部修正。无可行解或必须变更硬约束时才询问用户。不得编造坐标、价格、开放时间、来源、交通事实。\n` +
      `在资料足够时调用 submit_plan 生成预览，不保存行程。城市=${input.document.request.city}，日期=${input.document.request.startDate}起${input.document.request.dayCount}天。\n` +
      `当前约束=${JSON.stringify(input.document.request)}；当前公开规划视图=${JSON.stringify(plannerProjection(input.document))}。模式=${input.mode}。` +
      `可以复用的本次行程会话路线=${JSON.stringify(knownRoutes)}。缺少实际时段的公交路线时先 get_route。`,
    prompt: input.prompt,
  };
  let usage: LanguageModelUsage | undefined;
  if (stream) {
    // No provider payloads in the console. A partial tool call never makes a preview.
    const result = streamText({ ...request, onError: () => {} });
    for await (const part of result.fullStream) {
      input.signal.throwIfAborted();
      if (part.type === 'error') throw part.error;
      if (part.type === 'text-delta') stream.onText(part.text);
      if (part.type === 'tool-input-start') stream.onTool(part.toolName);
      if (part.type === 'finish' && (part.finishReason === 'stop' || part.finishReason === 'tool-calls')) usage = part.totalUsage;
    }
    if (!usage) throw new Error('INCOMPLETE_STREAM');
  } else {
    usage = (await generateText(request)).usage;
  }
  input.signal.throwIfAborted();
  let proposed = run.final ?? (!askAnswers.length ? run.rejected : undefined);
  if (!proposed) {
    const at = new Date().toISOString();
    const findings = [];
    if (askAnswers.length) findings.push({ code: 'USER_CHOICE_REQUIRED', severity: 'UNKNOWN' as const, message: `需要用户选择：${askAnswers.map((a) => `${a.question}（选项：${a.choices.join('、')}）`).join('；')}`, entityId: input.document.id });
    if (unknownFacts.length) findings.push({ code: 'ROUTE_FACT_UNKNOWN', severity: 'UNKNOWN' as const, message: unknownFacts.join('；'), entityId: input.document.id });
    if (!findings.length) findings.push({ code: 'PROPOSAL_MISSING', severity: 'UNKNOWN' as const, message: '尚无可验证的方案，请补充地点或约束。', entityId: input.document.id });
    const validation: ValidationResult = { status: 'DRAFT', findings };
    const changes: PlanChange[] = [];
    const proposal = { id: createId('proposal'), baseRevision: input.document.revision, createdAt: at, expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(), summary: '需要补充事实或选择后继续。', changes, sources: [], validation } as PlanProposal;
    // Empty proposals are surfaced as a typed DRAFT but cannot be applied by the core.
    proposed = { proposal, validation };
  }
  return { proposal: proposed.proposal, validation: proposed.validation, usage };
}

function hasMissingRouteCoverage(document: TripDocument, now: string): boolean {
  const expiresAt = Date.parse(now);
  for (const day of document.core.days) {
    const details = document.dayDetails[day.id];
    const visitPlaceIds = day.visitIds.map((visitId) => document.core.visits.find((visit) => visit.id === visitId)?.placeId).filter((id): id is string => Boolean(id));
    const sequence = [details?.anchor?.id, ...visitPlaceIds, details?.endAnchor?.id].filter((id, index, all): id is string => Boolean(id) && (index === 0 || id !== all[index - 1]));
    for (let index = 1; index < sequence.length; index++) {
      const fromPlaceId = sequence[index - 1]!; const toPlaceId = sequence[index]!;
      const covered = details?.legs.some((route) => route.fromPlaceId === fromPlaceId && route.toPlaceId === toPlaceId &&
        (route.mode === 'walk' || route.mode === 'transit') && route.provenance === 'AMAP' && !route.estimated &&
        route.applicableDate === day.date && Boolean(route.expiresAt) && Date.parse(route.expiresAt!) > expiresAt);
      if (!covered) return true;
    }
  }
  return false;
}
