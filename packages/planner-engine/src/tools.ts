import { tool } from 'ai';
import { z } from 'zod';
import { derivePlaceFacts, errorCodeOf, haversineMeters, type RouteMode } from '@morrow/amap';
import { canRepairConflict, canRepairRouteGap } from '@morrow/web-core';
import type { PlanChange, PlaceCandidate, RouteFact, TripDocument } from '@morrow/web-core';
import { departureTimeSchema, queryKey, transitDeparture } from './route-utils.ts';
import { candidateChange, SubmitSchema, type CandidateChangeInput, type Checked, type Clarification, type PlannerInput, type PlannerRunState, type PlannerStream } from './schemas.ts';
import { boundedMapSet } from './projection.ts';
import { CandidateInputError, computeRemainingWalk, isRouteFresh, repairContext, repairGuidance } from './validation-helpers.ts';

export type PlannerToolsContext = {
  input: PlannerInput;
  stream?: PlannerStream;
  nowMs: () => number;
  nowIso: () => string;
  factKey: (route: RouteFact) => string;
  facts: Map<string, PlaceCandidate>;
  routeFacts: Map<string, RouteFact>;
  unknownFacts: string[];
  askAnswers: Clarification[];
  explicitRouteQueries: Map<string, RouteMode[]>;
  run: PlannerRunState;
  routeDateAllowed: (date: string) => boolean;
  reportRepairLookup: () => void;
  emitStatus: (status: 'first_proposal_rejected' | 'repair_lookup' | 'repair_finished', message: string) => void;
  fetchFreshRoutes: (from: PlaceCandidate, to: PlaceCandidate, mode: RouteMode, date: string, departureTime?: string) => Promise<RouteFact[]>;
  resolveChanges: (rawChanges: readonly CandidateChangeInput[]) => Promise<{ nonRoute: PlanChange[]; explicitLegs: Map<string, RouteFact[]> }>;
  completeRoutes: (nonRoute: PlanChange[], explicitLegs: Map<string, RouteFact[]>, preferredMode?: RouteMode) => Promise<{ routeChanges: PlanChange[]; missingLegs: Array<{ dayId: string; slot: number; fromPlaceId: string; toPlaceId: string }>; workingDoc: TripDocument }>;
  evaluateCandidate: (changes: PlanChange[], summary: string, extraSourceKeys: string[], missingLegs: Array<{ dayId: string; slot: number; fromPlaceId: string; toPlaceId: string }>) => Checked;
  rememberExplored: (checked: Checked) => void;
};

export function createPlannerTools(ctx: PlannerToolsContext) {
  const { input, stream, nowMs, nowIso, factKey, facts, routeFacts, unknownFacts, askAnswers, explicitRouteQueries,
    run, routeDateAllowed, reportRepairLookup, emitStatus, fetchFreshRoutes, resolveChanges, completeRoutes,
    evaluateCandidate, rememberExplored } = ctx;

  async function runTool<T>(name: string, args: unknown, fn: () => Promise<T>): Promise<T | { error: string; [key: string]: unknown }> {
    const start = Date.now();
    input.onEvent?.({ type: 'tool', name, phase: 'start' });
    stream?.onTool(name, 'start');
    try {
      const result = await fn();
      run.toolTrace.push({ step: run.step, tool: name, args, result: JSON.parse(JSON.stringify(result)) as unknown, durationMs: Date.now() - start, at: nowIso() });
      input.onEvent?.({ type: 'tool', name, phase: 'result', ok: true });
      stream?.onTool(name, 'result', !(result && typeof result === 'object' && 'error' in result));
      return result;
    } catch (error) {
      if (input.signal.aborted) throw input.signal.reason ?? error;
      const code = error instanceof CandidateInputError ? error.code : errorCodeOf(error);
      const details = error instanceof CandidateInputError ? error.details : {};
      const failure = { error: code, ...details };
      run.toolTrace.push({ step: run.step, tool: name, args, result: failure, error: code, durationMs: Date.now() - start, at: nowIso() });
      input.onEvent?.({ type: 'tool', name, phase: 'result', ok: false });
      stream?.onTool(name, 'result', false);
      return failure;
    }
  }

  const tools = {
    search_places: tool({
      description: 'Search real AMap points of interest with extended metadata (category, indoor/outdoor, opening hours text, average cost, citycode). Cross-city queries are allowed for destination comparison and intercity planning; label which city results belong to.',
      inputSchema: z.object({ city: z.string().min(1).max(100), query: z.string().min(1).max(200) }).strict(),
      execute: async ({ city, query }) => runTool('search_places', { city, query }, async () => {
        reportRepairLookup();
        let places: PlaceCandidate[];
        try { places = await input.searchPlaces(city.trim(), query.trim(), input.signal); }
        catch (error) {
          const code = errorCodeOf(error);
          if (code === 'MAP_SESSION_LIMIT' || code === 'REQUEST_CAP') { unknownFacts.push('地图请求额度已到本会话上限'); return { error: code, places: [] as PlaceCandidate[] }; }
          throw error;
        }
        for (const p of places) boundedMapSet(facts, p.id, p);
        if (!places.length) unknownFacts.push(`没有找到“${query}”的地图地点结果`);
        return { places: places.slice(0, 10), city: city.trim(), crossCity: city.trim() !== input.document.request.city };
      }),
    }),
    search_nearby: tool({
      description: 'Search AMap POIs within a radius around a KNOWN centerPlaceId (e.g. lunch stop, hotel or railway station). Use this instead of blind city-wide guesses when proximity matters.',
      inputSchema: z.object({ centerPlaceId: z.string().min(1), query: z.string().max(100).default(''),
        radiusMeters: z.number().int().min(100).max(10000).default(2000), city: z.string().min(1).max(100).optional() }).strict(),
      execute: async ({ centerPlaceId, query, radiusMeters, city }) => runTool('search_nearby', { centerPlaceId, query, radiusMeters, city }, async () => {
        const center = facts.get(centerPlaceId);
        if (!center) return { error: 'CENTER_PLACE_UNKNOWN', hint: 'Center place must come from context or search_places results.' };
        reportRepairLookup();
        let places: PlaceCandidate[];
        if (input.searchNearby) {
          if (!center.coordinate) return { error: 'CENTER_COORDINATE_UNKNOWN' };
          try { places = await input.searchNearby(city?.trim() || center.city || input.document.request.city, center, radiusMeters, query, input.signal); }
          catch (error) {
            const code = errorCodeOf(error);
            unknownFacts.push(`周边检索暂时不可用（${code}）`);
            return { error: code, places: [] as PlaceCandidate[] };
          }
        } else {
          try { places = await input.searchPlaces(city?.trim() || center.city || input.document.request.city, query.trim() || '室内 餐厅 景点', input.signal); }
          catch { return { error: 'NEARBY_UNAVAILABLE', places: [] as PlaceCandidate[] }; }
        }
        const annotated = places.map(place => ({
          ...place,
          distanceMeters: place.distanceMeters ?? (center.coordinate && place.coordinate
            ? haversineMeters(center.coordinate, place.coordinate) : place.distanceMeters ?? null),
        })).filter(place => place.distanceMeters == null || place.distanceMeters <= radiusMeters)
          .sort((a, b) => (a.distanceMeters ?? Number.MAX_SAFE_INTEGER) - (b.distanceMeters ?? Number.MAX_SAFE_INTEGER)).slice(0, 10);
        for (const p of annotated) boundedMapSet(facts, p.id, p);
        if (!annotated.length) unknownFacts.push(`${center.name} ${radiusMeters} 米内未找到“${query || '周边地点'}”`);
        return { centerPlaceId, radiusMeters, places: annotated.map(p => ({ ...p, placeFacts: derivePlaceFacts(p) })) };
      }),
    }),
    get_place_details: tool({
      description: 'Fetch/refresh detailed POI attributes (opening hours, average cost, category, indoor/outdoor). Returns verified cost/opening facts (costMinor from AMap averageCostMinor, openingWindow parsed from opentime); internalWalkMeters stays null when unmeasured (venue walk is never guessed).',
      inputSchema: z.object({ placeId: z.string().min(1) }).strict(),
      execute: async ({ placeId }) => runTool('get_place_details', { placeId }, async () => {
        const current = facts.get(placeId);
        if (!current) return { error: 'PLACE_NOT_RETRIEVED' };
        reportRepairLookup();
        let place = current;
        if (input.getPlaceDetails) {
          try { place = await input.getPlaceDetails(current, input.signal); } catch (error) {
            if (input.signal.aborted) throw error;
          }
        }
        boundedMapSet(facts, place.id, place);
        return { place, placeFacts: derivePlaceFacts(place) };
      }),
    }),
    get_weather: tool({
      description: 'Get AMap weather forecast/live conditions for a city to decide indoor vs outdoor feasibility. Never guess weather without calling this or user-provided weather.',
      inputSchema: z.object({ city: z.string().min(1).max(100).optional() }).strict(),
      execute: async ({ city }) => runTool('get_weather', { city }, async () => {
        const targetCity = city?.trim() || input.document.request.city;
        if (!input.getWeather) return { error: 'WEATHER_UNAVAILABLE', city: targetCity };
        try { return { weather: await input.getWeather(targetCity, input.signal) }; }
        catch (error) {
          if (input.signal.aborted) throw error;
          unknownFacts.push(`${targetCity} 天气资料暂未取得（${errorCodeOf(error)}）`);
          return { error: errorCodeOf(error), city: targetCity };
        }
      }),
    }),
    get_route: tool({
      description: 'Estimate real AMap routes (walk, transit or drive/taxi) between known place IDs for a travel date. Transit uses the local departure time HH:MM and must match the previous activity departure when validating.',
      inputSchema: z.object({ fromPlaceId: z.string().min(1), toPlaceId: z.string().min(1), mode: z.enum(['walk', 'transit', 'drive']),
        date: z.iso.date(), departureTime: departureTimeSchema.optional() }).strict(),
      execute: async ({ fromPlaceId, toPlaceId, mode, date, departureTime }) => runTool('get_route', { fromPlaceId, toPlaceId, mode, date, departureTime }, async () => {
        const from = facts.get(fromPlaceId); const to = facts.get(toPlaceId);
        if (!from || !to) return { error: 'SEARCH_PLACES_FIRST', missingPlaceIds: [!from ? fromPlaceId : null, !to ? toPlaceId : null].filter(Boolean) };
        if (!routeDateAllowed(date)) return { error: 'DATE_OUTSIDE_TRIP' };
        reportRepairLookup();
        const time = transitDeparture(mode, departureTime);
        const key = queryKey(fromPlaceId, toPlaceId, mode, date, time);
        const odKey = JSON.stringify([fromPlaceId, toPlaceId, date]);
        explicitRouteQueries.set(odKey, [mode, ...(explicitRouteQueries.get(odKey) ?? []).filter(item => item !== mode)].slice(0, 3));
        const cached = [...routeFacts.values()].filter(route =>
          isRouteFresh(route, nowMs(), date) &&
          queryKey(route.fromPlaceId, route.toPlaceId, route.mode, route.applicableDate, route.mode === 'transit' ? route.departureTime : undefined) === key);
        if (cached.length) return { routes: cached.slice(0, 3), routeKeys: cached.slice(0, 3).map(factKey) };
        const routes = await fetchFreshRoutes(from, to, mode, date, time);
        if (!routes.length) unknownFacts.push(`未取得${date}的路线事实（${from.name}至${to.name}）`);
        return { routes: routes.slice(0, 3), routeKeys: routes.slice(0, 3).map(factKey) };
      }),
    }),
    compare_destinations: tool({
      description: 'Deterministically compare 2–6 candidate cities from a known origin place using real AMap intercity routes (door-to-door driving baseline plus transit when available), travel time caps and fares. Never invents intercity durations.',
      inputSchema: z.object({
        cities: z.array(z.string().min(1).max(100)).min(2).max(6),
        originPlaceId: z.string().optional(),
        maxOneWayMinutes: z.number().int().positive().nullable().optional(),
        maxTotalBudgetMinor: z.number().int().nonnegative().nullable().optional(),
        maxDailyWalkMeters: z.number().int().nonnegative().nullable().optional(),
      }).strict(),
      execute: async (args) => runTool('compare_destinations', args, async () => {
        const { cities, originPlaceId, maxOneWayMinutes, maxTotalBudgetMinor, maxDailyWalkMeters } = args;
        const origin = originPlaceId ? facts.get(originPlaceId)
          : (input.document.core.days[0] ? facts.get(input.document.dayDetails[input.document.core.days[0].id]?.anchor?.id ?? '') : undefined);
        if (!origin) return { error: 'ORIGIN_PLACE_REQUIRED', hint: 'Search the departure origin with search_places and pass originPlaceId.' };
        if (!origin.coordinate) return { error: 'ORIGIN_COORDINATE_UNKNOWN' };
        const date = input.document.core.days[0]?.date ?? input.document.request.startDate;
        const comparisons = [];
        for (const city of [...new Set(cities.map(c => c.trim()).filter(Boolean))].slice(0, 6)) {
          let hubs: PlaceCandidate[] = [];
          try { hubs = await input.searchPlaces(city, `${city}火车站`, input.signal); } catch { hubs = []; }
          if (!hubs.length) { try { hubs = await input.searchPlaces(city, city, input.signal); } catch { hubs = []; } }
          const hub = hubs.find(p => p.coordinate) ?? hubs[0];
          if (!hub) { comparisons.push({ city, status: 'unknown', reason: 'NO_DESTINATION_PLACE' }); continue; }
          boundedMapSet(facts, hub.id, hub);
          const [outboundDrive, inboundDrive] = await Promise.all([
            fetchFreshRoutes(origin, hub, 'drive', date, input.document.request.dailyStart),
            fetchFreshRoutes(hub, origin, 'drive', date, undefined),
          ]);
          const bestMinutes = (routes: RouteFact[]) => {
            const valid = routes.filter(r => r.durationMinutes != null).map(r => r.durationMinutes!);
            return valid.length ? Math.min(...valid) : null;
          };
          const driveOut = bestMinutes(outboundDrive); const driveBack = bestMinutes(inboundDrive);
          const maxLegMinutes = driveOut !== null && driveBack !== null ? Math.max(driveOut, driveBack) : driveOut ?? driveBack;
          const fares = [...outboundDrive, ...inboundDrive].map(r => r.tollsMinor ?? null).filter((f): f is number => f !== null);
          const cap = maxOneWayMinutes ?? null;
          const profile = input.getCityProfile ? await input.getCityProfile(city).catch(() => null) : null;
          const budgetCap = maxTotalBudgetMinor ?? null; const walkCap = maxDailyWalkMeters ?? null;
          const timeVerdict = maxLegMinutes === null ? 'unknown' : cap === null ? 'within' : maxLegMinutes <= cap ? 'within' : 'exceeded';
          const costVerdict = profile?.totalGroupCostMinor == null ? (budgetCap === null ? 'within' : 'unknown')
            : budgetCap === null ? 'within' : profile.totalGroupCostMinor <= budgetCap ? 'within' : 'exceeded';
          const walkVerdict = profile?.maxDailyWalkMeters == null ? (walkCap === null ? 'within' : 'unknown')
            : walkCap === null ? 'within' : profile.maxDailyWalkMeters <= walkCap ? 'within' : 'exceeded';
          const verdicts = [timeVerdict, costVerdict, walkVerdict];
          const status = verdicts.includes('exceeded') ? 'exceeded' : verdicts.includes('unknown') ? 'unknown' : 'within';
          comparisons.push({ city, hubPlaceId: hub.id, hubName: hub.name, driveOutMinutes: driveOut, driveBackMinutes: driveBack,
            maxOneWayDriveMinutes: maxLegMinutes, capMinutes: cap, status,
            costVerdict, walkVerdict, profile: profile ?? null,
            tollsMinorKnown: fares.length ? fares.reduce((sum, fare) => sum + fare, 0) : null,
            note: '交通时长为高德驾车门到门事实；profile（若有）来自已提供城市资料。缺失项一律标 unknown，绝不把 unknown 当作可行。' });
        }
        return { originPlaceId: origin.id, date, comparisons };
      }),
    }),
    ask_clarification: tool({
      description: 'Ask the user a concrete unresolved choice when facts conflict or a hard constraint cannot be met. Stops this run and emits a clickable ChoicesCard; returns structured question and options.',
      inputSchema: z.object({ question: z.string().min(1).max(500), choices: z.array(z.string().min(1).max(200)).min(2).max(6),
        multi: z.boolean().default(false) }).strict(),
      execute: async ({ question, choices, multi }) => runTool('ask_clarification', { question, choices, multi }, async () => {
        const item = { question, choices, multi };
        askAnswers.push(item);
        input.onEvent?.({ type: 'clarification', ...item });
        return { recorded: true, awaitingUser: true, question, choices, multi };
      }),
    }),
    evaluate_candidates: tool({
      description: 'Read-only deterministic comparison of 2–3 candidate plans. Program resolves places, keeps unchanged routes, fetches missing changed-leg routes at exact departure clocks, converts HH:MM to RFC3339, and validates each candidate. Does NOT consume submit_plan attempts.',
      inputSchema: z.object({
        candidates: z.array(z.object({
          label: z.string().min(1).max(80), summary: z.string().min(1).max(300).optional(),
          mode: z.enum(['walk', 'transit', 'drive']).optional(),
          changes: z.array(candidateChange).min(1).max(30),
        }).strict()).min(1).max(3),
      }).strict(),
      execute: async ({ candidates }) => runTool('evaluate_candidates', { candidates }, async () => {
        reportRepairLookup();
        const results = [];
        for (const candidate of candidates) {
          try {
            const resolved = await resolveChanges(candidate.changes);
            const completed = await completeRoutes(resolved.nonRoute, resolved.explicitLegs, candidate.mode);
            const summary = candidate.summary ?? candidate.label;
            const checked = evaluateCandidate([...resolved.nonRoute, ...completed.routeChanges], summary, [], completed.missingLegs);
            rememberExplored(checked);
            results.push({ label: candidate.label, proposalId: checked.proposal.id, status: checked.validation.status,
              summary: checked.proposal.summary, findings: checked.validation.findings.slice(0, 12),
              remainingWalkMeters: computeRemainingWalk(checked.document ?? input.document, input.document, checked.proposal.changes),
              changesCount: checked.proposal.changes.length, missingLegs: completed.missingLegs.length,
              affected: checked.validation.status === 'CONFLICT' ? repairContext(input.document, checked.proposal.changes, checked.validation.findings).slice(0, 3) : undefined });
          } catch (error) {
            if (input.signal.aborted) throw input.signal.reason ?? error;
            results.push({ label: candidate.label, error: error instanceof CandidateInputError ? error.code : errorCodeOf(error) });
          }
        }
        return { candidates: results, note: '返回可行/待核候选后，可调用 submit_plan 提交推荐项（路线可省略由程序补全）；若要保留多个备选，可在提交前再 evaluate 或在说明中列出取舍。' };
      }),
    }),
    submit_plan: tool({
      description: 'Submit ONE typed preview proposal for validation. Every place must come from retrieved/context facts. Unchanged route legs are reused and missing affected legs are auto-queried; routeKeys and routeSourceKeys are optional. Parameter/reference mistakes return an error WITHOUT consuming your two evaluated submission attempts.',
      inputSchema: SubmitSchema,
      execute: async (args) => runTool('submit_plan', args, async () => {
        input.signal.throwIfAborted();
        if (run.final || run.submissions >= 2) return { error: 'PROPOSAL_ALREADY_SUBMITTED' };
        if (run.rejected && run.step === run.rejectedStep) return { error: 'READ_VALIDATOR_FEEDBACK_FIRST' };
        if (askAnswers.length) return { error: 'USER_CHOICE_REQUIRED' };
        // Resolve and complete routes BEFORE touching run.submissions: typos / unknown hashes never burn submission quota.
        const resolved = await resolveChanges(args.changes);
        const completed = await completeRoutes(resolved.nonRoute, resolved.explicitLegs);
        const allChanges = [...resolved.nonRoute, ...completed.routeChanges];
        const checked = evaluateCandidate(allChanges, args.summary, args.routeSourceKeys, completed.missingLegs);

        // A structurally resolved, evaluated candidate now consumes one submission.
        run.submissions++;
        const canRepair = canRepairConflict(checked.validation) ||
          (input.hasMapProvider !== false && canRepairRouteGap(checked.validation));
        if (run.submissions === 1 && canRepair) {
          run.rejected = checked;
          run.rejectedStep = run.step;
          const affected = repairContext(input.document, checked.proposal.changes, checked.validation.findings);
          const firstLate = affected.flatMap(day => day.lateConnections)[0];
          const conflicts = checked.validation.findings.filter(f => f.severity === 'FAIL');
          const detail = firstLate
            ? `${firstLate.departure} 离开${firstLate.from}，${firstLate.arrival} 抵达${firstLate.to}，预留 ${firstLate.bufferMinutes} 分钟后最早 ${firstLate.ready} 就绪，已错过 ${firstLate.scheduled} 的安排。`
            : checked.validation.findings.slice(0, 3).map(f => f.message).join('；');
          rememberExplored(checked);
          emitStatus('first_proposal_rejected', '首案未通过校验：' + detail);
          return { accepted: false, action: 'REPAIR_ONCE', findings: checked.validation.findings, conflicts,
            remainingWalkMeters: computeRemainingWalk(checked.document ?? input.document, input.document, checked.proposal.changes), affected,
            baseRevision: input.document.revision, guidance: repairGuidance(checked.validation) };
        }
        run.final = checked;
        rememberExplored(checked);
        if (run.rejected) emitStatus('repair_finished', checked.validation.status === 'FEASIBLE' ? '修正方案已通过规则检查。'
          : checked.validation.status === 'CONFLICT' ? '第二份方案仍有冲突。' : '修正方案还有待核事项。');
        return { accepted: checked.validation.status !== 'CONFLICT', proposalId: checked.proposal.id,
          status: checked.validation.status, findings: checked.validation.findings,
          remainingWalkMeters: computeRemainingWalk(checked.document ?? input.document, input.document, checked.proposal.changes),
          missingLegs: completed.missingLegs.length };
      }),
    }),
  };

  return tools;
}
