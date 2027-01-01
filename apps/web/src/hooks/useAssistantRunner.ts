import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  createId, createTripDocument, isLocked, protectedAnchorFindings, reviewWithExceptions, validatePlan,
} from '@morrow/web-core';
import type { PlanProposal, TripDocument, ValidationResult } from '@morrow/web-core';
import { hasModel } from '../connections/config';
import { planInBrowser } from '../providers/browser';
import { planViaGateway } from '../providers/gateway';
import { formatClarification } from '@morrow/protocol';
import { conversationMessagesHash, readConversationSyncMeta, saveConversationSyncMeta, turnsToSyncMessages } from '../providers/sync';
import { NetworkError } from '../providers/amap';
import { offlinePlan, validatePreview } from '../conversation/suggestions';
import type { Turn } from '../conversation/Conversation';
import type { BrowserTraceRecord } from '../conversation/trace-format';
import { tactileSound } from '@/ui/tactile-sound';
import { errText, loadSavedTurns, opId, requiresUserInput, saveLocalTurns } from '../workbench/shared';
import type { TripRequest } from '@morrow/web-core';

type AssistantOptions = {
  doc: TripDocument | null; currentDay: TripDocument['core']['days'][number] | undefined; dayIndex: number;
  loadState: 'loading' | 'ready' | 'error'; store: NonNullable<Awaited<ReturnType<typeof import('@morrow/web-store').openTripStore>>> | null;
  persist: (next: TripDocument, expectedRevision: number | null, operationId?: string) => Promise<TripDocument>;
  currentTrip: { current: TripDocument | null };
  connections: ReturnType<typeof import('../connections/config').readConnections>;
  routeBusy: boolean; view: ReturnType<typeof import('../editions/Edition').useEdition>['view'];
  clearReview: () => void;
  abortRef: { current: AbortController | null };
  searchController: { current: AbortController | null };
  routeController: { current: AbortController | null };
  csrfTokenRef: { current: string };
  gatewayModelRef: { current: boolean };
  scheduleSyncPushRef: { current: (doc: TripDocument) => void };
  busy: boolean; setBusy: Dispatch<SetStateAction<boolean>>; proposal: PlanProposal | null; setProposal: Dispatch<SetStateAction<PlanProposal | null>>;
  tempUnlocks: string[]; setTempUnlocks: Dispatch<SetStateAction<string[]>>; trace: string[]; setTrace: Dispatch<SetStateAction<string[]>>;
  setDoc: (doc: TripDocument) => void; setTrips: Dispatch<SetStateAction<TripDocument[]>>;
  setLastOp: (op: string | null) => void; setDayId: (id: string) => void;
  setRightView: (v: 'map' | 'assistant' | null) => void; setMobilePane: (p: 'itinerary' | 'map' | 'assistant') => void;
  setError: (msg: string) => void; setFeedback: (msg: string) => void;
  setBookingId: (id: string | null) => void; setPlaces: (p: import('@morrow/web-core').PlaceCandidate[]) => void;
  setSearchText: (s: string) => void; setManualPlace: (s: string) => void;
  setFamilyPane: (p: 'discovery' | 'repair' | 'replay' | null) => void;
};

export function useAssistantRunner(opts: AssistantOptions) {
  const {
    doc, currentDay, dayIndex, loadState, store, persist, currentTrip, connections, routeBusy, view,
    clearReview, abortRef, searchController, routeController, csrfTokenRef, gatewayModelRef, scheduleSyncPushRef,
    busy, setBusy, proposal, setProposal, tempUnlocks, setTempUnlocks, trace, setTrace,
    setDoc, setTrips, setLastOp, setDayId, setRightView, setMobilePane, setError, setFeedback,
    setBookingId, setPlaces, setSearchText, setManualPlace, setFamilyPane,
  } = opts;

  const activeTripId = doc?.id;
  // Store tripId and items in ONE state atom so turns can never be updated independently of their trip binding.
  const [turnsState, setTurnsState] = useState<{ tripId: string | undefined; items: Turn[] }>(() => ({
    tripId: activeTripId, items: activeTripId ? loadSavedTurns(activeTripId) : [],
  }));
  // On a Trip A -> Trip B render, turnsState still holds A until the layout effect runs: derive B's own saved turns
  // synchronously for this render so turns, turnsDocId and turnsRef always describe the exact same trip id.
  const turns: Turn[] = turnsState.tripId === activeTripId ? turnsState.items : (activeTripId ? loadSavedTurns(activeTripId) : []);
  const [alternatives, setAlternatives] = useState<PlanProposal[]>([]);
  const turnsDocId = useRef<string | undefined>(activeTripId);
  const turnsRef = useRef<Turn[]>(turns);
  const activeTripIdRef = useRef<string | undefined>(activeTripId);
  turnsDocId.current = activeTripId;
  turnsRef.current = turns;
  activeTripIdRef.current = activeTripId;

  const setTurns = useCallback<Dispatch<SetStateAction<Turn[]>>>((action) => {
    const boundTripId = activeTripIdRef.current;
    setTurnsState(prev => {
      const base = prev.tripId === boundTripId ? prev.items : (boundTripId ? loadSavedTurns(boundTripId) : []);
      const items = typeof action === 'function' ? (action as (prev: Turn[]) => Turn[])(base) : action;
      return { tripId: boundTripId, items };
    });
  }, []);

  const [useGateway, setUseGateway] = useState(false);
  const [offerGateway, setOfferGateway] = useState(false);

  const [prompt, setPrompt] = useState('');

  const [runStatus, setRunStatus] = useState('');

  const [localTraceRuns, setLocalTraceRuns] = useState<BrowserTraceRecord[]>([]);


  const pendingAgentPrompt = useRef<string | null>(null);
  const [handoffTick, setHandoffTick] = useState(0);

  const activeRunId = useRef('');

  const protectedVisits = doc?.core.visits.filter((visit) => isLocked(doc.visitDetails[visit.id]?.protection)) ?? [];
  const directModel = hasModel(connections) && !useGateway;

  const anchorConflicts = doc && proposal ? protectedAnchorFindings(doc, proposal.changes).filter(f => !tempUnlocks.includes(f.entityId ?? '')) : [];

  useEffect(() => {
    if (!proposal) setTempUnlocks([]);
    clearReview();
  }, [proposal]);

  useLayoutEffect(() => {
    if (turnsState.tripId !== activeTripId) setTurnsState({ tripId: activeTripId, items: turns });
  }, [activeTripId, turnsState.tripId, turns]);

  useEffect(() => {
    setPrompt(''); setTrace([]); setProposal(null); setAlternatives([]);
    setRightView(null); if (!pendingAgentPrompt.current) setMobilePane('itinerary');
    setBookingId(null); setPlaces([]); setSearchText(''); setManualPlace('');
    return () => { abortRef.current?.abort(); searchController.current?.abort(); routeController.current?.abort(); };
  }, [doc?.id]);
  useEffect(() => {
    if (doc && turnsDocId.current === doc.id && turnsRef.current === turns) saveLocalTurns(doc.id, turns);
  }, [doc, turns]);

  const unlockOnceAndRecompute = (visitId: string) => {
    if (!doc || !proposal || busy || !isLocked(doc.visitDetails[visitId]?.protection)) return;
    const approved = [...tempUnlocks, visitId];
    const candidate: PlanProposal = { ...proposal, validation: { status: 'DRAFT', findings: [] } };
    const checked = reviewWithExceptions(doc, candidate, approved);
    const validation: ValidationResult = checked.ok ? checked.validation : { status: 'CONFLICT', findings: checked.findings };
    setTempUnlocks(approved);
    setProposal({ ...candidate, validation });
    setError('');
  };

  const discardKeepingProtection = () => {
    setProposal(null); setAlternatives([]); setTempUnlocks([]); updateTurn({ status: '已保留原安排' });
  };

  const updateTurn = (patch: Partial<Turn>, expectedTripId: string | undefined = activeTripIdRef.current) => {
    if (expectedTripId !== activeTripIdRef.current) return;
    setTurns(items => items.map((item, i) => i === items.length - 1 ? { ...item, ...patch } : item));
  };

  const runPlan = async (input: string) => {
    const question = input.trim();
    if (!doc || !currentDay || !question || busy || tempUnlocks.length || routeBusy) return;
    const runTripId = doc.id;
    const controller = new AbortController();
    abortRef.current = controller;
    const started = performance.now();
    const { signal } = controller;
    const running = () => !signal.aborted && abortRef.current === controller;
    const gatewayModel = !directModel && gatewayModelRef.current;
    // Use the same 4,000-character projection as conversation sync. Clarification replies already include their numbered options.
    const history = turnsToSyncMessages(turns.slice(-8));
    setTurns(items => [...items.slice(-15), { question, reply: '', detail: '' }]);
    setRightView('assistant'); if (matchMedia('(max-width: 760px)').matches) setMobilePane('assistant'); setBusy(true); setTrace([]); setError(''); setOfferGateway(false); setFeedback(''); setProposal(null); setAlternatives([]);
    setRunStatus('正在核对第 ' + (dayIndex + 1) + ' 天的安排…');
    const request = '当前查看第 ' + (dayIndex + 1) + ' 天（' + currentDay.date + '）。' + question;
    let streamed = '';
    let usageLabel = '';
    let clarification: Turn['clarification'];
    let result: { proposal?: PlanProposal; reply: string; alternatives?: PlanProposal[]; clarification?: Turn['clarification']; conversationVersion?: number };
    const showStatus = (message: string) => { if (running()) setRunStatus(message); };
    const addTrace = (message: string) => { if (running()) setTrace(steps => [...steps, message]); };
    try {
      if (directModel) {
        const direct = await planInBrowser(connections, doc, request, signal, chunk => {
          if (!running() || streamed.length >= 2000) return;
          streamed = (streamed + chunk).slice(0, 2000);
          updateTurn({ reply: streamed }, runTripId);
        }, showStatus, {
          history,
          onClarification: item => {
            clarification = { kind: 'choices', prompt: item.question, options: item.choices, multi: item.multi };
            if (running()) updateTurn({ clarification }, runTripId);
          },
        });
        // Keep browser-direct run trace & usage in memory only (never persisted to localStorage, never includes API keys).
        const localRecord: BrowserTraceRecord = {
          runId: createId('local-run'), tripId: doc.id,
          startedAt: new Date(Date.now() - Math.round(performance.now() - started)).toISOString(),
          durationMs: Math.max(0, Math.round(performance.now() - started)), model: connections.model, prompt: question,
          toolCalls: direct.trace ?? [], statusEvents: direct.statusEvents, usage: direct.usage,
          outcome: direct.proposal.changes.length ? 'proposal_ready' : direct.clarifications.length ? 'needs_input' : 'incomplete',
        };
        if (running()) {
          setLocalTraceRuns(items => [...items.slice(-9), localRecord]);
          for (const event of direct.statusEvents) addTrace(event.message);
        }
        const rawUsage = direct.usage as { inputTokens?: number; outputTokens?: number } | undefined;
        if (rawUsage?.inputTokens !== undefined) usageLabel = `${(rawUsage.inputTokens ?? 0) + (rawUsage.outputTokens ?? 0)} tokens`;
        const firstChoice = direct.clarifications[0];
        clarification = clarification ?? (firstChoice ? { kind: 'choices', prompt: firstChoice.question, options: firstChoice.choices, multi: firstChoice.multi } : undefined);
        result = {
          proposal: firstChoice ? undefined : direct.proposal, alternatives: firstChoice ? [] : direct.alternatives.map(a => a.proposal),
          reply: clarification ? formatClarification(clarification.prompt, clarification.options) : direct.reply || streamed || '我整理了一份调整建议。',
          ...(clarification ? { clarification } : {}),
        };
      } else if (gatewayModel) {
        const gatewayResult = await planViaGateway(doc, csrfTokenRef.current, question, signal, {
          onRun: id => { if (running()) activeRunId.current = id; }, onStatus: showStatus,
          onTrace: addTrace,
          onSources: items => { for (const item of items) addTrace('规划依据：' + item.description); },
          onPreview: draft => { if (running()) setProposal(draft); },
          onText: chunk => {
            if (!running() || streamed.length >= 2000) return;
            streamed = (streamed + chunk).slice(0, 2000);
            updateTurn({ reply: streamed }, runTripId);
          },
          onClarification: card => {
            clarification = card;
            if (running()) updateTurn({ clarification: card }, runTripId);
          },
          onUsage: usage => { usageLabel = `${usage.promptTokens + usage.completionTokens} tokens`; },
        }, { history, conversationId: doc.id, dayIndex });
        result = { ...gatewayResult, ...(clarification ? { clarification } : {}) };
      } else {
        result = offlinePlan(doc, currentDay, question);
      }
      if (!running()) return;
      let draft = result.proposal;
      if (draft && requiresUserInput(draft)) {
        result.reply = draft.validation.findings[0]?.code === 'PROPOSAL_MISSING' && streamed ? streamed : draft.validation.findings[0]?.message || '请补充条件后再试。';
        draft = undefined;
      }
      const reply = result.reply || (draft ? '建议已生成，尚未应用。' : '没有可应用的变动。');
      // Only simulate streaming for the offline replay. A tool-only model response is already final.
      if (!directModel && !gatewayModel && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        showStatus('正在校验变更');
        for (let i = 0; i < reply.length; i += 2) {
          await new Promise(resolve => setTimeout(resolve, 44));
          if (!running()) return;
          updateTurn({ reply: reply.slice(0, i + 2) }, runTripId);
        }
      }
      if (currentTrip.current?.id !== doc.id || currentTrip.current.revision !== doc.revision)
        throw new Error('行程已改变，请基于当前版本重新规划。');
      if (draft && (directModel || gatewayModel)) draft = validatePreview(doc, draft);
      // A committed gateway turn is already synchronized. Only acknowledge it on top of a known,
      // unchanged baseline; a divergent local edit or an intervening remote write must still reconcile.
      if (gatewayModel && result.conversationVersion && result.reply === reply) {
        const before = turnsToSyncMessages(turns);
        const meta = readConversationSyncMeta(doc.id);
        const clean = meta ? meta.hash === conversationMessagesHash(before) : before.length === 0;
        if (clean && result.conversationVersion === (meta?.version ?? 0) + 1) {
          const after = turnsToSyncMessages([...turns.slice(-15), { question, reply }]);
          saveConversationSyncMeta(doc.id, { version: result.conversationVersion, hash: conversationMessagesHash(after) });
        }
      }
      result.alternatives = (result.alternatives ?? []).map(alt => validatePreview(doc, alt)).filter(alt => alt.id !== draft?.id);
      const conflicts = draft?.validation.findings.filter(f => f.severity === 'FAIL').length ?? 0;
      const affected = draft ? protectedAnchorFindings(doc, draft.changes).length : 0;
      const locks = affected ? '触及 ' + affected + ' 项保护' : '已保护 ' + protectedVisits.length + ' 项未动';
      const detail = (draft ? '规则校验 · ' + locks + ' · ' + conflicts + ' 硬冲突' : '未改动行程') + (usageLabel ? ' · ' + usageLabel : '');
      updateTurn({ reply, detail: detail + ' · ' + ((performance.now() - started) / 1000).toFixed(1) + 's', ...(result.clarification ?? clarification ? { clarification: result.clarification ?? clarification } : {}) }, runTripId);
      setProposal(draft ?? null);
      setAlternatives(result.alternatives ?? []);
      if (draft && question === prompt.trim()) setPrompt('');
    } catch (e) {
      if (!running()) return;
      if (e instanceof NetworkError && gatewayModelRef.current) setOfferGateway(true);
      setProposal(null);
      const message = e instanceof SyntaxError ? '无法读取规划结果，请重试。' : errText(e);
      updateTurn({ reply: '这次没有生成提案。', detail: '请求失败 · 未改动行程' }, runTripId);
      setError(message);
    } finally {
      if (abortRef.current === controller) { setBusy(false); activeRunId.current = ''; abortRef.current = null; }
    }
  };

  const cancelPlan = () => {
    abortRef.current?.abort(); abortRef.current = null;
    const runId = activeRunId.current; activeRunId.current = '';
    if (runId && csrfTokenRef.current) void fetch(`/api/plan-runs/${encodeURIComponent(runId)}`, { method: 'DELETE', headers: { 'X-CSRF-Token': csrfTokenRef.current } }).catch(() => undefined);
    setBusy(false); setProposal(null); updateTurn({ reply: '已停止本次规划', detail: '未改动行程' });
  };

  // Hand Discovery / Repair online handoff to main workbench assistant after state & render have settled.
  useEffect(() => {
    const pending = pendingAgentPrompt.current;
    if (!pending || !doc || busy || routeBusy || loadState !== 'ready') return;
    pendingAgentPrompt.current = null;
    void runPlan(pending);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoffTick, doc?.id, doc?.revision, busy, routeBusy, loadState]);

  const askAgentFromDiscovery = async (text: string, seed?: TripRequest) => {
    if (!seed || !text.trim() || busy) return;
    try {
      const created = createTripDocument(seed);
      pendingAgentPrompt.current = text.trim();
      const saved = await persist(created, null);
      setTempUnlocks([]); setFamilyPane(null); setProposal(null); setLastOp(null);
      setDayId(saved.core.days[0]?.id ?? ''); setRightView('assistant');
      if (matchMedia('(max-width: 760px)').matches) setMobilePane('assistant');
      setHandoffTick(t => t + 1);
    } catch (e) { setError(errText(e)); }
  };

  const askAgentFromRepair = (text: string) => {
    if (!doc || !text.trim() || busy || routeBusy) return;
    pendingAgentPrompt.current = text.trim();
    setTempUnlocks([]); setFamilyPane(null); setProposal(null);
    setRightView('assistant');
    if (matchMedia('(max-width: 760px)').matches) setMobilePane('assistant');
    setHandoffTick(t => t + 1);
  };

  const applyPlanProposal = async () => {
    if (!doc || !proposal || !store || busy) return;
    if (requiresUserInput(proposal)) { setProposal(null); setRunStatus('需要补充信息后才能生成可应用的建议。'); return; }
    if (proposal.validation.status === 'CONFLICT' || proposal.validation.findings.some((f) => f.severity === 'FAIL')) {
      setError('当前建议有明确冲突，不能应用。请先调整你设定的约束，再重新请求建议。'); return;
    }
    if (anchorConflicts.length) {
      setError('这份建议触碰了已保护的活动。请先决定保留原保护项，或仅本次解锁该项并重算。'); return;
    }
    if (proposal.baseRevision !== doc.revision) { setError('行程在建议生成后已改变，请重新检查或生成建议。'); return; }
    try {
      const operationId = opId();
      const saved = await store.applyProposal(doc.id, proposal, { opId: operationId, unlockOnce: tempUnlocks });
      currentTrip.current = saved; setDoc(saved); setTrips(items => items.map(item => item.id === saved.id ? saved : item)); setLastOp(operationId);
      setProposal(null); setAlternatives([]); setTempUnlocks([]);
      scheduleSyncPushRef.current(saved);
      if (view !== 'classic') tactileSound.perform(view, 'confirm', dayIndex);
      updateTurn({ status: '已应用' }, doc.id);
      const checked = validatePlan(saved); setFeedback(checked.status === 'FEASIBLE' ? '建议已应用' : '已应用，留有待核');
    } catch (e) { setError(errText(e)); }
  };

  return {
    turns, setTurns, turnsRef, turnsDocId, alternatives, setAlternatives,
    useGateway, setUseGateway, offerGateway, setOfferGateway, prompt, setPrompt, busy, runStatus,
    proposal, setProposal, trace, setTrace, localTraceRuns, tempUnlocks, setTempUnlocks, anchorConflicts,
    runPlan, cancelPlan, askAgentFromDiscovery, askAgentFromRepair, applyPlanProposal, unlockOnceAndRecompute, discardKeepingProtection,
  };
}
