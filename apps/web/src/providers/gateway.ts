import { ProposalSchema, publicTripDocument, type PlanProposal, type TripDocument } from '@morrow/web-core';
import { STREAM_EVENT_TYPES, StreamValidator, type ChoicesCard, type TokenUsage } from '@morrow/protocol';

type Callbacks = {
  onRun: (id: string) => void;
  onStatus: (message: string) => void;
  onTrace: (message: string) => void;
  onPreview: (proposal: PlanProposal) => void;
  onText?: (text: string) => void;
  onClarification?: (card: ChoicesCard) => void;
  onUsage?: (usage: TokenUsage) => void;
};

export type GatewayPlanOptions = {
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  conversationId?: string;
};

export type GatewayPlanResult = {
  proposal?: PlanProposal; alternatives: PlanProposal[]; clarification?: ChoicesCard; usage?: TokenUsage; reply: string;
};

export async function gatewayRequest(path: string, token: string, body: unknown, signal: AbortSignal) {
  const response = await fetch('/api/' + path, { method: 'POST', signal, redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token }, body: JSON.stringify(body) });
  if (!response.ok) {
    const code = (await response.json().catch(() => null))?.error?.code;
    if (code === 'UNKNOWN_PLACE' || code === 'PLACE_FACT_EXPIRED') throw new Error('请从本机会话的高德搜索结果重新选取地点。');
    throw new Error(`本机网关请求失败（${typeof code === 'string' && code ? code : `HTTP ${response.status}`}）。`);
  }
  return response;
}

const TOOL_LABELS: Record<string, string> = {
  search_places: '正在查询地点资料', search_nearby: '正在查询周边候选', get_route: '正在核对交通时段',
  get_weather: '正在查询天气', get_place_details: '正在核实场馆营业与费用信息',
  compare_destinations: '正在对比跨城门到门时长', evaluate_candidates: '正在并行评估候选方案',
  submit_plan: '正在校验候选方案', ask_clarification: '需要你的选择',
};

export async function planViaGateway(doc: TripDocument, token: string, prompt: string, signal: AbortSignal, callbacks: Callbacks,
  options: GatewayPlanOptions = {}): Promise<GatewayPlanResult> {
  // Shared wire-safe projection: strips booking, privateNotes, privateChecklistItems, actorPreferences, privateRevisions and private tombstones.
  const document = publicTripDocument(doc);
  const response = await gatewayRequest('plan-runs', token, {
    document, prompt, mode: doc.core.visits.length ? 'adjust' : 'generate',
    ...(options.history?.length ? { history: options.history.slice(-16) } : {}),
    ...(options.conversationId ? { conversationId: options.conversationId } : {}),
  }, signal);
  if (!response.body) throw new Error('本机网关没有返回规划结果。');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const validator = new StreamValidator();
  let canonical = false;
  let legacyTerminal = false;
  let buffer = '';
  let done = false;
  let streamedText = '';
  let explanation = '';
  let outcome: string | undefined;
  let proposal: PlanProposal | undefined;
  let clarification: ChoicesCard | undefined;
  let usage: TokenUsage | undefined;
  const alternatives: PlanProposal[] = [];
  let reportedRunId = '';
  const reportRun = (id: unknown) => {
    if (typeof id === 'string' && id && id !== reportedRunId) { reportedRunId = id; callbacks.onRun(id); }
  };

  const acceptProposal = (raw: unknown, role: 'primary' | 'alternative', fallbackValidation?: unknown) => {
    const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const candidate = fallbackValidation && typeof fallbackValidation === 'object'
      ? { ...record, validation: fallbackValidation } : record;
    const parsed = ProposalSchema.safeParse(candidate);
    if (!parsed.success) throw new Error('提案格式无效，请重新生成。');
    const plan = parsed.data as PlanProposal;
    if (role === 'alternative' || proposal) {
      if (proposal?.id !== plan.id && !alternatives.some(item => item.id === plan.id)) alternatives.push(plan);
      if (!proposal && role !== 'alternative') proposal = plan;
    } else {
      proposal = plan;
      callbacks.onPreview(plan);
    }
  };

  function handleCanonical(raw: unknown) {
    const event = validator.accept(raw);
    reportRun('runId' in event ? event.runId : undefined);
    switch (event.type) {
      case 'stage':
        if (event.message) callbacks.onStatus(event.message);
        if (event.status && ['first_proposal_rejected', 'repair_lookup', 'repair_finished'].includes(event.status) && event.message)
          callbacks.onTrace(event.message);
        break;
      case 'token':
        streamedText += event.text;
        callbacks.onText?.(event.text);
        break;
      case 'tool':
        if (event.phase === 'start' && TOOL_LABELS[event.name]) callbacks.onStatus(TOOL_LABELS[event.name]!);
        break;
      case 'card': {
        if (event.card.kind === 'choices') {
          clarification = event.card;
          callbacks.onClarification?.(event.card);
          explanation = event.card.prompt;
        } else if (event.card.kind === 'question') {
          const card: ChoicesCard = { kind: 'choices', prompt: event.card.prompt, options: event.card.options, multi: false };
          clarification = card;
          callbacks.onClarification?.(card);
          explanation = card.prompt;
        } else if (event.card.kind === 'plan') {
          const payload = event.payload && typeof event.payload === 'object' ? event.payload as Record<string, unknown> : {};
          if (payload.proposal) acceptProposal(payload.proposal, payload.role === 'alternative' ? 'alternative' : 'primary', payload.validation);
        }
        break;
      }
      case 'validation': {
        const details = event.details as PlanProposal['validation'] | undefined;
        if (details && Array.isArray(details.findings) && typeof details.status === 'string') {
          if (proposal) proposal = { ...proposal, validation: details };
          if (!proposal) explanation = details.findings.map(f => f.message).filter(Boolean).join('；') || explanation;
        }
        break;
      }
      case 'sources': break;
      case 'usage':
        usage = event.usage;
        callbacks.onUsage?.(event.usage);
        break;
      case 'error':
        throw new Error(event.message || `规划失败（${event.errorCode ?? event.code}）。`);
      case 'done':
        done = true;
        outcome = event.outcome;
        if (event.message) explanation = event.message;
        break;
    }
  }

  function handleLegacy(event: Record<string, any>) {
    if (event.type === 'started') reportRun(event.runId);
    if (event.type === 'error') throw new Error(event.message || '本机网关规划失败，请检查模型连接。');
    if (event.type === 'status' && event.message) {
      callbacks.onStatus(event.message);
      if (['first_proposal_rejected', 'repair_lookup', 'repair_finished'].includes(event.status)) callbacks.onTrace(event.message);
    }
    if (['needs_input', 'conflict', 'incomplete'].includes(event.status)) explanation = event.message || explanation || '请补充条件后再试。';
    if (event.type === 'proposal') acceptProposal(event.proposal, 'primary');
    if (event.type === 'validation' && proposal && event.validation) proposal = { ...proposal, validation: event.validation };
    if (event.type === 'usage') {
      const promptTokens = Number(event.usage?.inputTokens ?? event.usage?.promptTokens ?? 0);
      const completionTokens = Number(event.usage?.outputTokens ?? event.usage?.completionTokens ?? 0);
      if (Number.isFinite(promptTokens)) { usage = { promptTokens, completionTokens }; callbacks.onUsage?.(usage); }
    }
    if (event.type === 'done') { done = true; legacyTerminal = true; }
  }

  function processFrame(frame: string) {
    const dataLines = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart());
    if (!dataLines.length) return; // heartbeat comments
    if (done && canonical) throw new Error('协议错误：终止事件之后仍有数据。');
    const text = dataLines.join('\n');
    const event = JSON.parse(text) as Record<string, unknown>;
    if (typeof event.type === 'string' && (STREAM_EVENT_TYPES as readonly string[]).includes(event.type)) {
      canonical = true;
      handleCanonical(event);
    } else {
      handleLegacy(event);
    }
  }

  try {
    while (!done) {
      const next = await reader.read();
      if (next.done) break;
      buffer += next.value;
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? '';
      for (const frame of frames) processFrame(frame);
    }
    if (buffer.trim()) processFrame(buffer);
    if (canonical) validator.finish();
  } finally { void reader.cancel().catch(() => undefined); }
  signal.throwIfAborted();
  if (!canonical && !legacyTerminal && !done) throw new Error('规划连接提前结束，未确认的提案已丢弃。');

  const blocked = Boolean(clarification) || outcome === 'needs_input' || outcome === 'conflict' || outcome === 'incomplete' || outcome === 'cancelled';
  const reply = outcome === 'cancelled'
    ? explanation || '已停止本次规划。'
    : clarification
    ? `${clarification.prompt}（可选：${clarification.options.join(' / ')}）`
    : blocked
      ? explanation || '请补充条件后再试。'
      : (streamedText.trim() || explanation || (proposal ? '建议已生成，尚未应用。' : '没有可应用的变动。'));
  return { proposal: blocked ? undefined : proposal, alternatives: blocked ? [] : alternatives,
    ...(clarification ? { clarification } : {}), ...(usage ? { usage } : {}), reply };
}
