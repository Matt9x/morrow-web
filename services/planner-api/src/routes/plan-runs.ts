import type Fastify from 'fastify';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { STAGE_ORDER, StreamValidator, formatClarification, stageRank, type ChoicesCard, type PlanCard, type PlanningStage, type SourceItem, type StreamEvent } from '@morrow/protocol';
import { applyChanges, TripDocumentSchema, type PlaceCandidate, type PlanProposal, type RouteFact, type TripDocument, type ValidationResult } from '@morrow/web-core';
import { z } from 'zod';
import type { WeatherSummary } from '@morrow/amap';
import { createSemaphore, prewarmDocumentFacts, type Clarification, type ConversationMessage } from '@morrow/planner-engine';
import { factKey, queryKey, transitDeparture } from '../route-query.ts';
import { placeTtlMs, routeTtlMs, runMapRequestCap, type ApiConfig } from '../config.ts';
import { boundedSet, conversationMessageSchema, errorReply, withTimeout, type Session } from '../security.ts';
import { classifyPlannerError, logError } from '../errors.ts';
import { runGatewayPlanner, type PlannerInput, type PlannerResult, type PlannerStream } from '../planner.ts';
import type { PlannerStorage } from '../storage.ts';
import type { MapTransports } from './map-proxy.ts';
import type { Dependencies } from '../config.ts';
import { buildTripLookupIndex, canAccessAgentRun, canAccessConversation, canAccessTripResource } from '../sync-projection.ts';

type RunOutcome = 'proposal_ready' | 'needs_input' | 'conflict' | 'incomplete' | 'cancelled';

function toTokenUsage(raw: any): { promptTokens: number; completionTokens: number; totalTokens?: number } | undefined {
if (!raw || typeof raw !== 'object') return undefined;
const prompt = Number(raw.inputTokens ?? raw.promptTokens);
const completion = Number(raw.outputTokens ?? raw.completionTokens);
if (!Number.isFinite(prompt) && !Number.isFinite(completion)) return undefined;
const total = Number(raw.totalTokens);
return { promptTokens: Number.isFinite(prompt) ? prompt : 0, completionTokens: Number.isFinite(completion) ? completion : 0,
  ...(Number.isFinite(total) ? { totalTokens: total } : { totalTokens: (Number.isFinite(prompt) ? prompt : 0) + (Number.isFinite(completion) ? completion : 0) }) };
}

function toProtocolValidation(validation: ValidationResult | undefined) {
const status = validation?.status === 'FEASIBLE' ? 'SATISFIED' as const : validation?.status === 'CONFLICT' ? 'VIOLATED' as const : 'UNKNOWN' as const;
return { status, findings: (validation?.findings ?? []).map(finding => ({
  code: finding.code, status: finding.severity === 'FAIL' ? 'VIOLATED' as const : 'UNKNOWN' as const,
  ...(finding.entityId ? { placeId: finding.entityId } : {}),
})) };
}

function proposalSources(plans: PlanProposal[]): SourceItem[] {
  const sources = new Map<string, SourceItem>();
  // Preserve route priority under the stream's 50-source cap.
  for (const plan of plans) for (const route of plan.sources ?? []) {
    const id = factKey(route);
    sources.set(id, {
      id, kind: route.provenance === 'AMAP' ? 'AMAP_ROUTE' : 'USER_DECLARED',
      description: `${route.fromPlaceId} → ${route.toPlaceId}（${route.mode}${route.durationMinutes != null ? `，${route.durationMinutes} 分钟` : ''}）`,
      retrievedAt: route.retrievedAt, expiresAt: route.expiresAt,
    });
  }
  // Only cite POIs actually used in a candidate, never the whole session cache.
  const citePlace = (place?: PlaceCandidate | null) => {
    if (place?.provenance !== 'AMAP' || place.estimated) return;
    const id = `poi:${place.id}`;
    sources.set(id, { id, kind: 'AMAP_POI', description: place.name, retrievedAt: place.retrievedAt, expiresAt: place.expiresAt });
  };
  for (const plan of plans) for (const change of plan.changes) {
    if ('place' in change) citePlace(change.place);
    if (change.kind === 'setAnchor') { citePlace(change.anchor); citePlace(change.endAnchor); }
  }
  return [...sources.values()].slice(0, 50);
}

function buildPlanCard(baseDoc: TripDocument, proposal: PlanProposal, nowIso: string): PlanCard {
const applied = proposal.changes.length ? applyChanges(baseDoc, proposal.changes, nowIso) : null;
const doc = applied?.ok ? applied.document : baseDoc;
return {
  kind: 'plan', proposalId: proposal.id,
  summary: (proposal.summary ?? '').slice(0, 160), validationStatus: proposal.validation?.status ?? 'DRAFT',
  days: doc.core.days.map(day => ({
    dayId: day.id, date: day.date,
    visits: day.visitIds.map(visitId => doc.core.visits.find(v => v.id === visitId)).filter((v): v is NonNullable<typeof v> => Boolean(v))
      .map(v => ({ visitId: v.id, placeId: v.placeId, title: v.title, arrival: v.timing?.arrival ?? null, depart: v.timing?.depart ?? null })),
  })),
};
}

function persistConversationTurn(storage: PlannerStorage, ownerScope: string, conversationId: string, prompt: string, assistantText: string, now: number, actorId?: string): number | undefined {
  try {
    const existing = storage.getConversation(ownerScope, conversationId);
    const next = [...(existing?.messages ?? [])];
    next.push({ role: 'user', content: prompt.trim().slice(0, 4000) });
    next.push({ role: 'assistant', content: (assistantText.trim() || '已完成本轮处理。').slice(0, 4000) });
    const bounded: ConversationMessage[] = next.slice(-40);
    return storage.putConversation(ownerScope, conversationId, bounded, now, undefined, actorId)?.version;
  } catch { /* Conversation persistence is best-effort; never block a valid preview. */ }
}

const planBodySchema = z.object({
  document: z.unknown(),
  prompt: z.string().min(1).max(8000),
  mode: z.enum(['generate', 'adjust']),
  dayIndex: z.number().int().nonnegative().optional(),
  conversationId: z.string().min(1).max(120).regex(/^[A-Za-z0-9_-]+$/).optional(),
  history: z.array(conversationMessageSchema).max(20).optional(),
});

type PlanRunRoutesOptions = {
  cfg: ApiConfig; live: boolean; modelConfigured: boolean; mapConfigured: boolean; now: () => number; secrets: Array<string | undefined>;
  storage: PlannerStorage;
  runs: Map<string, { owner: string; controller: AbortController }>;
  isClosing: () => boolean;
  authorize: (req: any, reply: any, requireCsrf?: boolean) => { id: string; session: Session } | null;
  persistSession: (session: Session) => void;
  flushDirtySessions: () => void;
  clearSessionFlushTimer: () => void;
  withMapSlot: <T>(session: Session, signal: AbortSignal, action: () => Promise<T>) => Promise<T>;
  mapTransports: MapTransports;
  deps: Dependencies;
};

export function registerPlanRunRoutes(app: ReturnType<typeof Fastify>, opts: PlanRunRoutesOptions): void {
  const { cfg, live, modelConfigured, mapConfigured, now, secrets, storage, runs, isClosing, authorize, persistSession, flushDirtySessions, clearSessionFlushTimer, withMapSlot, deps } = opts;
  const { placesTransport, nearbyTransport, weatherTransport, detailTransport, estimateRouteCall } = opts.mapTransports;

  app.post('/api/plan-runs', async (req: any, reply: any) => {
    const auth = authorize(req, reply); if (!auth) return;
    const parsedBody = planBodySchema.safeParse(req.body);
    const parsedDoc = parsedBody.success ? TripDocumentSchema.safeParse(parsedBody.data.document) : null;
    if (!parsedBody.success || !parsedDoc?.success) return errorReply(reply, 400, 'INVALID_PLAN_REQUEST', 'The planning request is invalid.');
    const { prompt, mode, dayIndex } = parsedBody.data;
    // Day context belongs in the model input only, not in the synchronized user message.
    const day = dayIndex === undefined ? undefined : parsedDoc.data.core.days[dayIndex];
    const modelPrompt = dayIndex !== undefined && day ? `当前查看第 ${dayIndex + 1} 天（${day.date}）。${prompt}` : prompt;
    const conversationId = parsedBody.data.conversationId ?? parsedDoc.data.id;
    // Runs read a stored conversation as model history, persist turns into it, and attach traces to document.id:
    // require write access to both before any streaming/SSE hijack so non-members or viewers cannot read or tamper.
    if (!canAccessConversation(auth.session.ownerScope, conversationId, auth.session, storage, 'write'))
      return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Not authorized to modify this conversation.');
    if (!canAccessTripResource(auth.session.ownerScope, parsedDoc.data.id, auth.session, storage, 'write'))
      return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Not authorized to run planning for this trip.');
    if (!live || !cfg.modelApiKey || !cfg.modelBaseUrl || !modelConfigured || !cfg.amapWebKey || !mapConfigured) return errorReply(reply, 503, 'MODEL_UNAVAILABLE', 'Live planning is not enabled.');

    if ([...runs.values()].filter((run) => run.owner === auth.id).length >= 1) return errorReply(reply, 429, 'RUN_LIMIT', 'This session already has an active planning run.');

    // P0 cold-start prewarm from document.placeDetails / dayDetails / facts / core places.
    prewarmDocumentFacts(parsedDoc.data as TripDocument, auth.session.places, auth.session.routes, factKey);
    persistSession(auth.session);

    const storedConversation = storage.getConversation(auth.session.ownerScope, conversationId);
    const effectiveHistory: ConversationMessage[] = parsedBody.data.history?.length
      ? parsedBody.data.history.slice(-16)
      : (storedConversation?.messages ?? []).slice(-16);

    const runId = randomBytes(16).toString('hex'); const controller = new AbortController();
    runs.set(runId, { owner: auth.id, controller });
    req.raw.once('aborted', () => controller.abort(new Error('client-disconnected')));
    reply.hijack();
    reply.raw.once('close', () => { if (!reply.raw.writableEnded) controller.abort(new Error('client-disconnected')); });
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive', 'x-accel-buffering': 'no',
    });

    const validator = new StreamValidator();
    let terminalSent = false;
    let cardIndex = 0;
    let currentStageRank = -1;
    const emittedClarifications = new Set<string>();
    const startedAtMs = Date.now();
    const startedAt = new Date(startedAtMs).toISOString();
    const statusEvents: Array<{ status: string; message: string; at: string }> = [];
    const progressTools: Array<{ name: string; phase: string; at: string; ok?: boolean }> = [];
    let outcome: RunOutcome = 'incomplete';
    let finalErrorCode: string | null = null;
    let lastUsageRaw: unknown;

    // Liveness for normal progress events; socketOpen for terminal frames (cancel/shutdown must still terminate stream).
    const socketOpen = () => !reply.raw.destroyed && !reply.raw.writableEnded && !terminalSent;
    const canWrite = () => !isClosing() && !controller.signal.aborted && socketOpen();
    const emit = (event: StreamEvent) => {
      if (!canWrite()) return;
      validator.accept(event);
      reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
      if (event.type === 'done' || event.type === 'error') terminalSent = true;
    };
    const emitTerminal = (event: StreamEvent, allowAfterAbort = false): boolean => {
      if (event.type !== 'done' && event.type !== 'error') throw new Error('emitTerminal requires a terminal event');
      if (!(allowAfterAbort ? socketOpen() : canWrite())) return false;
      try {
        validator.accept(event);
        reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
        terminalSent = true;
        validator.finish();
        return true;
      } catch (err) {
        req.log.warn({ runId, err: logError(err, secrets) }, 'failed to finalize SSE stream');
        return false;
      }
    };
    const emitStage = (stage: PlanningStage, extra: { status?: string; message?: string } = {}) => {
      const rank = stageRank(stage);
      if (rank < currentStageRank) return;
      currentStageRank = rank;
      emit({ type: 'stage', stage, at: new Date().toISOString(), runId,
        ...(extra.status ? { status: extra.status } : {}), ...(extra.message ? { message: extra.message } : {}) });
    };
    const emitCard = (card: ChoicesCard | PlanCard, payload?: unknown) => {
      emit({ type: 'card', index: cardIndex++, card, runId, ...(payload !== undefined ? { payload } : {}) });
    };
    const emitClarification = (item: { question: string; choices: string[]; multi?: boolean }) => {
      const key = `${item.question}\u0000${item.choices.join('\u0000')}`;
      if (emittedClarifications.has(key)) return;
      emittedClarifications.add(key);
      const card: ChoicesCard = { kind: 'choices', prompt: item.question, options: item.choices.slice(0, 6), multi: item.multi ?? false };
      emitCard(card, { multi: item.multi ?? false });
    };

    const heartbeatMs = Math.max(1000, cfg.sseHeartbeatMs ?? 15_000);
    const heartbeat = setInterval(() => {
      if (canWrite()) reply.raw.write(`: ping ${Date.now()}\n\n`);
    }, heartbeatMs);
    heartbeat.unref?.();

    const persistTrace = (usageRaw?: unknown) => {
      const tokens = toTokenUsage(usageRaw);
      let estimatedCost: Record<string, unknown> | undefined;
      if (tokens && cfg.modelInputPricePerMillion !== undefined && cfg.modelOutputPricePerMillion !== undefined) {
        estimatedCost = {
          amount: (tokens.promptTokens * cfg.modelInputPricePerMillion + tokens.completionTokens * cfg.modelOutputPricePerMillion) / 1_000_000,
          ...(cfg.modelCostCurrency ? { currency: cfg.modelCostCurrency } : {}),
        };
      }
      const trace = {
        runId, tripId: parsedDoc.data.id, revision: parsedDoc.data.revision, model: cfg.modelId, mode,
        startedAt, durationMs: Date.now() - startedAtMs, outcome, errorCode: finalErrorCode,
        prompt, historyMessages: effectiveHistory.length,
        statusEvents, toolProgress: progressTools, tokenUsage: tokens ?? null, estimatedCost: estimatedCost ?? null,
        ...(lastTraceResult ? { toolCalls: lastTraceResult.trace ?? [] } : {}),
      };
      try { storage.saveAgentRun({ runId, ownerScope: auth.session.ownerScope, tripId: parsedDoc.data.id, startedAt, durationMs: Date.now() - startedAtMs, outcome: finalErrorCode ? `error:${finalErrorCode}` : outcome, trace, actorId: auth.session.actorId }); }
      catch (error) { req.log.warn({ err: logError(error, secrets) }, 'failed to persist agent trace'); }
      if (cfg.traceDir) {
        void (async () => {
          try {
            await mkdir(cfg.traceDir!, { recursive: true });
            await writeFile(resolve(cfg.traceDir!, `${runId}.json`), JSON.stringify(trace, null, 2), { encoding: 'utf8', mode: 0o600 });
          } catch (error) { req.log.warn({ err: logError(error, secrets) }, 'failed to write trace file'); }
        })();
      }
    };
    let lastTraceResult: { trace?: unknown } | undefined;

    try {
      emitStage('understanding', { status: 'understanding' });
      emitStage('retrieving', { status: 'gathering_facts', message: '正在核对行程与地图事实' });

      const timeout = mode === 'adjust' ? 90 : 180;
      const runPlannerFn = deps.runPlanner ?? ((input: PlannerInput, stream?: PlannerStream) =>
        runGatewayPlanner(input, { apiKey: cfg.modelApiKey!, baseURL: cfg.modelBaseUrl!, modelId: cfg.modelId, maxRetries: cfg.modelMaxRetries ?? 2 }, stream));
      let mapRequests = 0;
      const cap = runMapRequestCap(mode);
      const count = () => { mapRequests++; if (mapRequests > cap) throw new Error('REQUEST_CAP'); };

      const plannerInput: PlannerInput = {
        document: parsedDoc.data as TripDocument, prompt: modelPrompt, mode, places: auth.session.places, routes: auth.session.routes, signal: controller.signal,
        history: effectiveHistory,
        onStatus: (status, message) => {
          statusEvents.push({ status, message, at: new Date().toISOString() });
          if (!canWrite()) return;
          const stage = STAGE_ORDER[Math.max(0, currentStageRank)] ?? 'understanding';
          emitStage(stage, { status, message });
        },
        onEvent: (event) => {
          if (event.type === 'clarification') emitClarification(event);
        },
        searchPlaces: async (city, query, nestedSignal) => {
          const cacheKey = `places\u0000${city.trim()}\u0000${query.trim()}`;
          const cached = auth.session.cache.get(cacheKey);
          if (cached && cached.expires > now()) return cached.value as PlaceCandidate[];
          count();
          const places = await limitedMapRun(() => withMapSlot(auth.session, nestedSignal, () => placesTransport(city.trim(), query.trim(), nestedSignal)));
          const bounded = places.slice(0, 10);
          for (const place of bounded) boundedSet(auth.session.places, place.id, place, 500);
          boundedSet(auth.session.cache, cacheKey, { expires: now() + placeTtlMs, value: bounded }, 200);
          return bounded;
        },
        searchNearby: async (city, center, radiusMeters, query, nestedSignal) => {
          const cacheKey = `nearby\u0000${city}\u0000${center.id}\u0000${radiusMeters}\u0000${query}`;
          const cached = auth.session.cache.get(cacheKey);
          if (cached && cached.expires > now()) return cached.value as PlaceCandidate[];
          count();
          const places = await limitedMapRun(() => withMapSlot(auth.session, nestedSignal, () => nearbyTransport(city, center, radiusMeters, query, nestedSignal)));
          const bounded = places.slice(0, 10);
          for (const place of bounded) boundedSet(auth.session.places, place.id, place, 500);
          boundedSet(auth.session.cache, cacheKey, { expires: now() + placeTtlMs, value: bounded }, 200);
          return bounded;
        },
        getWeather: async (city, nestedSignal) => {
          const cacheKey = `weather\u0000${city}`;
          const cached = auth.session.cache.get(cacheKey);
          if (cached && cached.expires > now()) return cached.value as WeatherSummary;
          count();
          const weather = await limitedMapRun(() => withMapSlot(auth.session, nestedSignal, () => weatherTransport(city, nestedSignal)));
          boundedSet(auth.session.cache, cacheKey, { expires: now() + routeTtlMs, value: weather }, 100);
          return weather;
        },
        getPlaceDetails: async (place, nestedSignal) => {
          const cacheKey = `detail\u0000${place.id}`;
          const cached = auth.session.cache.get(cacheKey);
          if (cached && cached.expires > now()) return cached.value as PlaceCandidate;
          count();
          const fresh = await limitedMapRun(() => withMapSlot(auth.session, nestedSignal, () => detailTransport(place, nestedSignal)));
          boundedSet(auth.session.places, fresh.id, fresh, 500);
          boundedSet(auth.session.cache, cacheKey, { expires: now() + placeTtlMs, value: fresh }, 200);
          return fresh;
        },
        estimateRoutes: async (from, to, mode_, date, nestedSignal, departureTime) => {
          const time = transitDeparture(mode_, departureTime);
          const cacheKey = queryKey(from.id, to.id, mode_, date, time);
          const cached = auth.session.cache.get(cacheKey);
          if (cached && cached.expires > now()) return cached.value as RouteFact[];
          count();
          const routes = await limitedMapRun(() => withMapSlot(auth.session, nestedSignal, () => estimateRouteCall(auth.session, from, to, mode_, date, nestedSignal, time)));
          const bounded = routes.slice(0, 3);
          for (const route of bounded) boundedSet(auth.session.routes, factKey(route), route, 500);
          boundedSet(auth.session.cache, cacheKey, { expires: now() + routeTtlMs, value: bounded }, 200);
          return bounded;
        },
      };

      // Bounded concurrency shared by parallel model tool calls inside a run; queued calls reject promptly on run abort.
      const runMapSemaphore = createSemaphore(3);
      async function limitedMapRun<T>(operation: () => Promise<T>): Promise<T> {
        return runMapSemaphore.run(controller.signal, operation);
      }

      let modelStageMovedToGenerating = false;
      const streamCallbacks: PlannerStream = {
        onText: (text) => {
          if (!canWrite()) return;
          if (!modelStageMovedToGenerating && currentStageRank < stageRank('generating')) {
            modelStageMovedToGenerating = true;
            emitStage('generating', { status: 'generating', message: '正在生成方案' });
          }
          emit({ type: 'token', text, runId });
        },
        onTool: (name, phase = 'start', ok) => {
          progressTools.push({ name, phase, at: new Date().toISOString(), ...(ok !== undefined ? { ok } : {}) });
          if (phase === 'start' && (name === 'submit_plan' || name === 'evaluate_candidates') && currentStageRank < stageRank('validating')) {
            emitStage('validating', { status: 'validating', message: '正在校验候选方案' });
          }
          if (canWrite()) emit({ type: 'tool', name, phase, runId, ...(phase === 'result' ? { ok: ok ?? true } : {}) });
        },
      };

      const result = await withTimeout(timeout, controller.signal, (signal) =>
        runPlannerFn({ ...plannerInput, signal }, streamCallbacks));
      lastTraceResult = result as { trace?: unknown };
      lastUsageRaw = result.usage;
      controller.signal.throwIfAborted();

      const coreProposal = result.proposal as PlanProposal | null | undefined;
      const validation = (result.validation ?? { status: 'DRAFT', findings: [] }) as ValidationResult;
      const rawAlternatives = Array.isArray((result as PlannerResult).alternatives) ? (result as PlannerResult).alternatives : [];
      const rawClarifications: Clarification[] = Array.isArray((result as PlannerResult).clarifications) ? (result as PlannerResult).clarifications : [];

      for (const item of rawClarifications) if (item?.question && Array.isArray(item.choices)) emitClarification(item);

      const candidatePlans: Array<{ proposal: PlanProposal; validation: ValidationResult }> = [];
      if (coreProposal && typeof coreProposal.id === 'string') candidatePlans.push({ proposal: coreProposal, validation: validation ?? coreProposal.validation });
      for (const alt of rawAlternatives) {
        if (alt?.proposal && typeof alt.proposal.id === 'string') candidatePlans.push({ proposal: alt.proposal, validation: alt.validation ?? alt.proposal.validation });
      }
      const seenIds = new Set<string>();
      const seenSignatures = new Set<string>();
      const validPlans = candidatePlans.filter(item => {
        const v = item.validation ?? item.proposal.validation;
        const changes = Array.isArray(item.proposal.changes) ? item.proposal.changes : [];
        const signature = JSON.stringify(changes);
        if (seenIds.has(item.proposal.id) || seenSignatures.has(signature)) return false;
        seenIds.add(item.proposal.id); seenSignatures.add(signature);
        return changes.length > 0 && v?.status !== 'CONFLICT' && !v?.findings?.some(f => f.code === 'USER_CHOICE_REQUIRED');
      });
      const primary = validPlans[0]; const alternatives = validPlans.slice(1, 3);

      if (currentStageRank < stageRank('finalizing')) emitStage('finalizing', { status: 'finalizing' });

      if (primary) {
        const proposalWithValidation = { ...primary.proposal, validation: primary.validation };
        const sourceItems = proposalSources([primary.proposal, ...alternatives.map(alt => alt.proposal)]);
        if (sourceItems.length) emit({ type: 'sources', items: sourceItems, runId });
        emitCard(buildPlanCard(parsedDoc.data as TripDocument, proposalWithValidation, new Date().toISOString()),
          { proposal: proposalWithValidation, validation: primary.validation, role: 'primary' });
        emit({ type: 'validation', result: toProtocolValidation(primary.validation), details: primary.validation, runId });
        for (const alt of alternatives) {
          const altWithValidation = { ...alt.proposal, validation: alt.validation };
          emitCard(buildPlanCard(parsedDoc.data as TripDocument, altWithValidation, new Date().toISOString()),
            { proposal: altWithValidation, validation: alt.validation, role: 'alternative' });
        }
        const tokens = toTokenUsage(result.usage);
        if (tokens) emit({ type: 'usage', usage: tokens, runId });
        outcome = 'proposal_ready';
        const summaryMessage = (typeof (result as PlannerResult).reply === 'string' && (result as PlannerResult).reply.trim())
          ? (result as PlannerResult).reply.trim() : proposalWithValidation.summary;
        const conversationVersion = persistConversationTurn(storage, auth.session.ownerScope, conversationId, prompt, summaryMessage, now(), auth.session.actorId);
        emitTerminal({ type: 'done', reason: 'completed', runId, outcome: 'proposal_ready', message: summaryMessage, conversationVersion });
      } else {
        emit({ type: 'validation', result: toProtocolValidation(validation), details: validation, runId });
        const findings = Array.isArray(validation?.findings) ? validation.findings : [];
        const needsInput = rawClarifications.length > 0 || findings.some((finding) => finding.code === 'USER_CHOICE_REQUIRED');
        const nextStatus: RunOutcome = validation?.status === 'CONFLICT' ? 'conflict' : needsInput ? 'needs_input' : 'incomplete';
        const prompts = new Set(rawClarifications.map(c => c.question));
        const relevant = findings.map(finding => finding.message).filter((message): message is string => typeof message === 'string' && !!message && !prompts.has(message));
        const clarificationText = rawClarifications.map(c => formatClarification(c.question, c.choices));
        const combined = [...new Set([...clarificationText, ...relevant])].join('；');
        const message = combined || (needsInput ? '需要你先确认后再继续。' : '暂时没有可预览的有效变更，请补充信息后重试。');
        const doneMessage = nextStatus === 'conflict' && !message.includes('保留原行程') ? `${message}。可以保留原行程，或选择另一个活动再比较。` : message;
        outcome = nextStatus;
        const conversationVersion = persistConversationTurn(storage, auth.session.ownerScope, conversationId, prompt, doneMessage, now(), auth.session.actorId);
        const tokens = toTokenUsage(result.usage);
        if (tokens) emit({ type: 'usage', usage: tokens, runId });
        emitTerminal({ type: 'done', reason: 'completed', runId, outcome: nextStatus, message: doneMessage, conversationVersion });
      }
    } catch (error) {
      const abortReason = controller.signal.reason instanceof Error ? controller.signal.reason.message : '';
      if (abortReason === 'user-cancelled' || abortReason === 'server-shutdown') {
        outcome = 'cancelled';
        // allowAfterAbort: controller.signal.aborted (and closing on shutdown) is true, but socket is still writable.
        emitTerminal({ type: 'done', reason: 'manual', runId, outcome: 'cancelled', message: '已停止本次规划。' }, true);
      } else if (!controller.signal.aborted || abortReason === 'deadline') {
        const classified = classifyPlannerError(error);
        finalErrorCode = classified.errorCode;
        outcome = 'incomplete';
        req.log.warn({ runId, err: logError(error, secrets), errorCode: classified.errorCode }, 'planning run failed');
        persistConversationTurn(storage, auth.session.ownerScope, conversationId, prompt, classified.message, now(), auth.session.actorId);
        emitTerminal({ type: 'error', code: classified.stopReason, runId, errorCode: classified.errorCode, message: classified.message });
      }
    } finally {
      clearInterval(heartbeat);
      clearSessionFlushTimer();
      try { persistSession(auth.session); flushDirtySessions(); } catch { /* best-effort flush */ }
      // Always persist trace (even on cancellation/timeout) for debugging; guard socket-only state.
      try { persistTrace(lastUsageRaw); } catch (error) { req.log.warn({ err: logError(error, secrets) }, 'trace persistence failed'); }
      if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.end();
      runs.delete(runId);
    }
  });

  app.delete('/api/plan-runs/:id', async (req: any, reply: any) => {
    const auth = authorize(req, reply); if (!auth) return;
    const run = runs.get(req.params.id);
    if (!run || run.owner !== auth.id) return errorReply(reply, 404, 'RUN_NOT_FOUND', 'This run is not available.');
    run.controller.abort(new Error('user-cancelled'));
    return reply.code(204).send();
  });

  app.get('/api/plan-runs/:id/trace', async (req: any, reply: any) => {
    const auth = authorize(req, reply, false); if (!auth) return;
    const stored = storage.getAgentRun(auth.session.ownerScope, String(req.params.id));
    if (!stored) return errorReply(reply, 404, 'TRACE_NOT_FOUND', 'Trace not found.');
    if (!canAccessAgentRun(auth.session.ownerScope, stored, auth.session, storage))
      return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Not authorized to view this trace.');
    return { runId: stored.runId, durationMs: stored.durationMs, startedAt: stored.startedAt, outcome: stored.outcome, trace: stored.trace };
  });
  app.get('/api/agent-runs', async (req: any, reply: any) => {
    const auth = authorize(req, reply, false); if (!auth) return;
    // Load trips once per request to avoid per-run full-table JSON.parse scans (N+1) and page through runs
    // so runs hidden by membership checks never push the caller's older visible runs out of the 20-item result.
    const tripIndex = buildTripLookupIndex(storage.listTrips(auth.session.ownerScope));
    const visible: ReturnType<PlannerStorage['listAgentRuns']> = [];
    const pageSize = 200;
    for (let offset = 0; visible.length < 20; offset += pageSize) {
      const page = storage.listAgentRuns(auth.session.ownerScope, pageSize, offset);
      for (const run of page) {
        if (canAccessAgentRun(auth.session.ownerScope, run, auth.session, storage, tripIndex)) visible.push(run);
        if (visible.length >= 20) break;
      }
      if (page.length < pageSize) break;
    }
    const runs = visible.map(({ runId, ownerScope, tripId, startedAt, durationMs, outcome }) => ({ runId, ownerScope, tripId, startedAt, durationMs, outcome }));
    return { runs };
  });
}
