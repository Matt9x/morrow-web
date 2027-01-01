import { ProposalSchema, publicTripDocument, type PlanProposal, type TripDocument } from '@morrow/web-core';
import { formatClarification, StreamValidator, type ChoicesCard, type RunOutcome, type SourceItem, type TokenUsage } from '@morrow/protocol';

type Callbacks = {
  onRun: (id: string) => void;
  onStatus: (message: string) => void;
  onTrace: (message: string) => void;
  onPreview: (proposal: PlanProposal) => void;
  onText?: (text: string) => void;
  onClarification?: (card: ChoicesCard) => void;
  onSources?: (items: SourceItem[]) => void;
  onUsage?: (usage: TokenUsage) => void;
};

export type GatewayPlanOptions = {
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  conversationId?: string;
  dayIndex?: number;
};

export type GatewayPlanResult = {
  proposal?: PlanProposal; alternatives: PlanProposal[]; clarification?: ChoicesCard; usage?: TokenUsage; reply: string;
  sources: SourceItem[]; conversationVersion?: number;
};

export async function gatewayRequest(path: string, token: string, body: unknown, signal: AbortSignal) {
  const response = await fetch('/api/' + path, { method: 'POST', signal, redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token }, body: JSON.stringify(body) });
  if (!response.ok) {
    const code = (await response.json().catch(() => null))?.error?.code;
    signal.throwIfAborted();
    if ((response.status === 401 || response.status === 403) && code !== 'NOT_AUTHORIZED') {
      // Re-probe the shared session. Never replay a planning POST automatically: it can spend quota.
      if (typeof window !== 'undefined') window.dispatchEvent?.(new Event('morrow:session-invalid'));
      throw new Error('网关会话已过期或验证信息已更新，请重试；如未连接，请重新登录。');
    }
    if (code === 'NOT_AUTHORIZED') throw new Error('当前成员没有操作此行程的权限。');
    if (code === 'UNKNOWN_PLACE') throw new Error('请从本机会话的高德搜索结果重新选取地点。');
    throw new Error(`本机网关请求失败（${typeof code === 'string' && code ? code : `HTTP ${response.status}`}）。`);
  }
  return response;
}

export const TOOL_LABELS: Readonly<Record<string, string>> = {
  search_places: '正在查询地点资料', search_nearby: '正在查询周边候选', get_route: '正在核对交通时段',
  get_weather: '正在查询天气', get_place_details: '正在核实场馆营业与费用信息',
  compare_destinations: '正在对比跨城门到门时长', evaluate_candidates: '正在并行评估候选方案',
  submit_plan: '正在校验候选方案', ask_clarification: '需要你的选择',
};

export async function planViaGateway(doc: TripDocument, token: string, prompt: string, signal: AbortSignal, callbacks: Callbacks,
  options: GatewayPlanOptions = {}): Promise<GatewayPlanResult> {
  const document = publicTripDocument(doc);
  const history = options.history?.slice(-16).map(({ role, content }) => ({ role, content: content.trim().slice(0, 4000) })).filter(item => item.content);
  const response = await gatewayRequest('plan-runs', token, {
    document, prompt, mode: doc.core.visits.length ? 'adjust' : 'generate',
    ...(history?.length ? { history } : {}),
    ...(options.conversationId ? { conversationId: options.conversationId } : {}),
    ...(options.dayIndex !== undefined ? { dayIndex: options.dayIndex } : {}),
  }, signal);
  if (!response.body) throw new Error('本机网关没有返回规划结果。');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const validator = new StreamValidator();
  let buffer = '';
  let streamedText = '';
  let explanation = '';
  let outcome: RunOutcome | undefined;
  let proposal: PlanProposal | undefined;
  let clarification: ChoicesCard | undefined;
  let usage: TokenUsage | undefined;
  let conversationVersion: number | undefined;
  const alternatives: PlanProposal[] = [];
  const sources: SourceItem[] = [];
  let reportedRunId = '';

  const acceptProposal = (raw: unknown, role: 'primary' | 'alternative', fallbackValidation?: unknown) => {
    const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const candidate = fallbackValidation && typeof fallbackValidation === 'object'
      ? { ...record, validation: fallbackValidation } : record;
    const parsed = ProposalSchema.safeParse(candidate);
    if (!parsed.success) throw new Error('提案格式无效，请重新生成。');
    const plan = parsed.data as PlanProposal;
    if (role === 'alternative' || proposal) {
      if (proposal?.id !== plan.id && !alternatives.some(item => item.id === plan.id)) alternatives.push(plan);
    } else {
      proposal = plan;
      callbacks.onPreview(plan);
    }
  };

  function processFrame(frame: string) {
    const dataLines = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart());
    if (!dataLines.length) return; // heartbeat comments
    const event = validator.accept(JSON.parse(dataLines.join('\n')));
    if (event.runId && event.runId !== reportedRunId) {
      reportedRunId = event.runId;
      callbacks.onRun(event.runId);
    }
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
        if (event.phase === 'start' && Object.hasOwn(TOOL_LABELS, event.name)) callbacks.onStatus(TOOL_LABELS[event.name]!);
        break;
      case 'card': {
        if (event.card.kind === 'choices' || event.card.kind === 'question') {
          clarification = event.card.kind === 'choices' ? event.card : { ...event.card, kind: 'choices', multi: false };
          callbacks.onClarification?.(clarification);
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
          else explanation = details.findings.map(f => f.message).filter(Boolean).join('；') || explanation;
        }
        break;
      }
      case 'sources':
        if (!Array.isArray(event.items) || event.items.some(item => typeof item?.description !== 'string')) throw new Error('规划依据格式无效。');
        sources.push(...event.items);
        callbacks.onSources?.(event.items);
        break;
      case 'usage':
        usage = event.usage;
        callbacks.onUsage?.(event.usage);
        break;
      case 'error':
        throw new Error(event.message || `规划失败（${event.errorCode ?? event.code}）。`);
      case 'done':
        outcome = event.outcome;
        if (event.message) explanation = event.message;
        if (Number.isSafeInteger(event.conversationVersion)) conversationVersion = event.conversationVersion;
        break;
    }
  }

  try {
    while (!validator.sawTerminal) {
      const next = await reader.read();
      if (next.done) break;
      buffer += next.value;
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? '';
      for (const frame of frames) processFrame(frame);
    }
    if (buffer.trim()) processFrame(buffer);
    signal.throwIfAborted();
    if (!validator.sawTerminal) throw new Error('规划连接提前结束，未确认的提案已丢弃。');
  } finally { void reader.cancel().catch(() => undefined); }

  const blocked = Boolean(clarification) || outcome === 'needs_input' || outcome === 'conflict' || outcome === 'incomplete' || outcome === 'cancelled';
  // A successful gateway persists the exact done message, including numbered clarification choices.
  const reply = outcome === 'cancelled' ? explanation || '已停止本次规划。'
    : clarification ? explanation || formatClarification(clarification.prompt, clarification.options)
    : blocked ? explanation || '请补充条件后再试。'
    : explanation || streamedText.trim() || proposal?.summary || '没有可应用的变动。';
  return { proposal: blocked ? undefined : proposal, alternatives: blocked ? [] : alternatives, sources,
    ...(clarification ? { clarification } : {}), ...(usage ? { usage } : {}), reply, conversationVersion };
}
