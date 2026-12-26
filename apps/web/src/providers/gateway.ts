import { ProposalSchema, type PlanProposal, type TripDocument } from '@morrow/web-core';

type Callbacks = {
  onRun: (id: string) => void;
  onStatus: (message: string) => void;
  onTrace: (message: string) => void;
  onPreview: (proposal: PlanProposal) => void;
};

export async function gatewayRequest(path: string, token: string, body: unknown, signal: AbortSignal) {
  const response = await fetch('/api/' + path, { method: 'POST', signal, redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token }, body: JSON.stringify(body) });
  if (!response.ok) {
    const code = (await response.json().catch(() => null))?.error?.code;
    if (code === 'UNKNOWN_PLACE' || code === 'PLACE_FACT_EXPIRED') throw new Error('请从本机会话的高德搜索结果重新选取地点。');
    throw new Error(`本机网关请求失败（HTTP ${response.status}），请检查连接设置。`);
  }
  return response;
}

export async function planViaGateway(doc: TripDocument, token: string, prompt: string, signal: AbortSignal, callbacks: Callbacks) {
  // The local gateway uses its own session and provider credentials.
  const document = structuredClone(doc);
  for (const details of Object.values(document.visitDetails)) delete details.booking;
  document.core.privateNotes = [];
  document.core.privateRevisions = [];
  const response = await gatewayRequest('plan-runs', token, { document, prompt, mode: doc.core.visits.length ? 'adjust' : 'generate' }, signal);
  if (!response.body) throw new Error('本机网关没有返回规划结果。');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let proposal: PlanProposal | undefined;
  let explanation = '';
  let done = false;
  function processFrame(frame: string) {
    for (const line of frame.split(/\r?\n/)) {
      if (!line.startsWith('data:') || done || signal.aborted) continue;
      const event = JSON.parse(line.slice(5).trim());
      if (event.type === 'started') callbacks.onRun(event.runId);
      if (event.type === 'error') throw new Error('本机网关规划失败，请检查模型连接。');
      if (event.type === 'status' && event.message) {
        callbacks.onStatus(event.message);
        if (['first_proposal_rejected','repair_lookup','repair_finished'].includes(event.status)) callbacks.onTrace(event.message);
      }
      if (['needs_input','conflict','incomplete'].includes(event.status)) explanation = event.message || explanation || '请补充条件后再试。';
      if (event.type === 'proposal') {
        const parsed = ProposalSchema.safeParse(event.proposal);
        if (!parsed.success) throw new Error('提案格式无效，请重新生成。');
        proposal = parsed.data as PlanProposal;
        if (proposal.changes.length && !explanation) callbacks.onPreview(proposal);
      }
      if (event.type === 'validation' && proposal) {
        const verified = ProposalSchema.safeParse({ ...proposal, validation: event.validation });
        if (!verified.success) throw new Error('提案校验格式无效。');
        proposal = verified.data as PlanProposal;
      }
      if (event.type === 'done') done = true;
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
  } finally { void reader.cancel().catch(() => undefined); }
  signal.throwIfAborted();
  if (!done) throw new Error('规划连接提前结束，未确认的提案已丢弃。');
  return { proposal: explanation ? undefined : proposal, reply: explanation };
}
