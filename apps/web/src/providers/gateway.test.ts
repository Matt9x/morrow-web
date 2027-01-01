import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSampleTrip, type PlanProposal } from '@morrow/web-core';
import type { StreamEvent } from '@morrow/protocol';
import { gatewayRequest, planViaGateway } from './gateway.ts';

function streamResponse(frames: string[]): Response {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  for (const frame of frames) {
    const bytes = encoder.encode(frame);
    for (let i = 0; i < bytes.length; i += 23) chunks.push(bytes.slice(i, i + 23)); // split mid-frame to test buffering
  }
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function dataFrame(event: unknown): string { return `data: ${JSON.stringify(event)}\n\n`; }

afterEach(() => vi.unstubAllGlobals());

describe('gateway canonical protocol client', () => {
  it.each([[401, 'SESSION_EXPIRED'], [403, 'CSRF_INVALID']] as const)('requests a session probe on HTTP %d without replaying a POST', async (status, code) => {
    const dispatchEvent = vi.fn();
    const send = vi.fn(async () => Response.json({ error: { code } }, { status }));
    vi.stubGlobal('window', { dispatchEvent });
    vi.stubGlobal('fetch', send);
    await expect(gatewayRequest('plan-runs', 'old', {}, new AbortController().signal)).rejects.toThrow('重新登录');
    expect(dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'morrow:session-invalid' }));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('keeps trip access denial separate from expired credentials', async () => {
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { dispatchEvent });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { code: 'NOT_AUTHORIZED' } }, { status: 403 })));
    await expect(gatewayRequest('plan-runs', 'valid', {}, new AbortController().signal)).rejects.toThrow('权限');
    expect(dispatchEvent).not.toHaveBeenCalled();
  });

  it('rejects legacy frames rather than accepting a mixed-version preview', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => streamResponse([dataFrame({ type: 'started' }), dataFrame({ type: 'done', reason: 'completed' })])));
    const noop = () => undefined;
    await expect(planViaGateway(createSampleTrip('杭州', 1), 'valid', 'x', new AbortController().signal,
      { onRun: noop, onStatus: noop, onTrace: noop, onPreview: noop })).rejects.toThrow(/unknown event type/);
  });

  it('streams tokens and usage and returns a clickable ChoicesCard without emitting a proposal', async () => {
    const doc = createSampleTrip('杭州', 1);
    const frames = [
      dataFrame({ type: 'stage', stage: 'understanding', at: '2030-01-01T00:00:00Z', runId: 'r1' }),
      ': heartbeat 123\n\n',
      dataFrame({ type: 'stage', stage: 'retrieving', at: '2030-01-01T00:00:01Z', runId: 'r1' }),
      dataFrame({ type: 'token', text: '需要确认', runId: 'r1' }),
      dataFrame({ type: 'tool', name: 'ask_clarification', phase: 'start', runId: 'r1' }),
      dataFrame({ type: 'tool', name: 'ask_clarification', phase: 'result', ok: true, runId: 'r1' }),
      dataFrame({ type: 'card', index: 0, card: { kind: 'choices', prompt: '选择节奏？', options: ['轻松', '紧凑'], multi: false }, runId: 'r1' }),
      dataFrame({ type: 'token', text: '一下', runId: 'r1' }),
      dataFrame({ type: 'usage', usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 }, runId: 'r1' }),
      dataFrame({ type: 'done', reason: 'completed', outcome: 'needs_input', runId: 'r1', message: '选择节奏？\n1. 轻松；2. 紧凑', conversationVersion: 2 }),
    ];
    const fetchMock = vi.fn(async () => streamResponse(frames));
    vi.stubGlobal('fetch', fetchMock);
    const tokens: string[] = []; const usages: unknown[] = []; const statuses: string[] = [];
    const result = await planViaGateway(doc, 'csrf', '帮我安排', new AbortController().signal, {
      onRun: () => undefined, onStatus: s => statuses.push(s), onTrace: () => undefined, onPreview: () => { throw new Error('no preview expected'); },
      onText: t => tokens.push(t), onUsage: u => usages.push(u),
    });
    expect(tokens.join('')).toBe('需要确认一下');
    expect(usages).toEqual([{ promptTokens: 10, completionTokens: 5, totalTokens: 15 }]);
    expect(result.proposal).toBeUndefined();
    expect(result.clarification).toEqual({ kind: 'choices', prompt: '选择节奏？', options: ['轻松', '紧凑'], multi: false });
    expect(result.reply).toBe('选择节奏？\n1. 轻松；2. 紧凑');
    expect(result.conversationVersion).toBe(2);
    expect(statuses.length).toBeGreaterThan(0);
  });

  it('forwards each sources frame, preserving evidence order, and bounds long history entries', async () => {
    const doc = createSampleTrip('杭州', 1);
    const evidence = ['A', 'B'].map(id => ({ id, kind: 'AMAP_ROUTE', description: `路线 ${id}`, retrievedAt: null, expiresAt: null }));
    const frames = [
      ...evidence.map(item => dataFrame({ type: 'sources', items: [item] })),
      dataFrame({ type: 'done', reason: 'completed', outcome: 'incomplete' }),
    ];
    const send = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => streamResponse(frames));
    vi.stubGlobal('fetch', send);
    const noop = () => undefined;
    const onSources = vi.fn();
    const result = await planViaGateway(doc, 'csrf', '继续', new AbortController().signal,
      { onRun: noop, onStatus: noop, onTrace: noop, onPreview: noop, onSources },
      { dayIndex: 0, history: [{ role: 'user', content: '问'.repeat(4001) }, { role: 'assistant', content: '答'.repeat(4200) }] });
    expect(result.sources).toEqual(evidence);
    expect(onSources.mock.calls).toEqual([[[evidence[0]]], [[evidence[1]]]]);
    expect(JSON.parse(String(send.mock.calls[0]![1]?.body))).toMatchObject({ dayIndex: 0, prompt: '继续', history: [
      { role: 'user', content: '问'.repeat(4000) }, { role: 'assistant', content: '答'.repeat(4000) },
    ] });
  });

  it('collects PlanCard primary + alternatives, forwards history and strips private fields', async () => {
    const doc = createSampleTrip('杭州', 1);
    doc.core.privateNotes.push({ id: 'n1', tripId: doc.core.trip.id, version: 1, creatorId: doc.core.trip.creatorId, visitId: null, body: 'CANARY_NOTE' });
    const visitId = doc.core.visits[0]!.id;
    const validation = { status: 'FEASIBLE' as const, findings: [] };
    const proposalA: PlanProposal = {
      id: 'pa', baseRevision: doc.revision, createdAt: '2030-01-01T00:00:00Z', expiresAt: '2030-01-01T00:15:00Z', summary: '方案A',
      changes: [{ kind: 'updateVisit', visitId, title: '新标题A' }], sources: [], validation,
    };
    const proposalB: PlanProposal = { ...proposalA, id: 'pb', summary: '方案B', changes: [{ kind: 'updateVisit', visitId, title: '新标题B' }] };
    const events: StreamEvent[] = [
      { type: 'stage', stage: 'understanding', at: '2030-01-01T00:00:00Z' },
      { type: 'stage', stage: 'validating', at: '2030-01-01T00:00:01Z' },
      { type: 'card', index: 0, card: { kind: 'plan', proposalId: 'pa', days: [] }, payload: { proposal: proposalA, validation, role: 'primary' } },
      { type: 'card', index: 1, card: { kind: 'plan', proposalId: 'pb', days: [] }, payload: { proposal: proposalB, validation, role: 'alternative' } },
      { type: 'validation', result: { status: 'SATISFIED', findings: [] }, details: validation },
      { type: 'usage', usage: { promptTokens: 3, completionTokens: 4 } },
      { type: 'done', reason: 'completed', outcome: 'proposal_ready' },
    ];
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => streamResponse(events.map(dataFrame)));
    vi.stubGlobal('fetch', fetchMock);
    const previews: PlanProposal[] = [];
    const result = await planViaGateway(doc, 'csrf', '继续', new AbortController().signal, {
      onRun: () => undefined, onStatus: () => undefined, onTrace: () => undefined, onPreview: p => previews.push(p),
    }, { history: [{ role: 'user', content: '之前问题' }, { role: 'assistant', content: '1. A 2. B' }], conversationId: doc.id });

    expect(result.proposal?.id).toBe('pa');
    expect(result.alternatives.map(p => p.id)).toEqual(['pb']);
    expect(previews.map(p => p.id)).toEqual(['pa']);
    const sent = JSON.parse(String(fetchMock.mock.calls[0]![1]!.body));
    expect(sent.history).toHaveLength(2);
    expect(sent.conversationId).toBe(doc.id);
    expect(sent.document.core.privateNotes).toEqual([]);
    expect(JSON.stringify(sent.document)).not.toContain('CANARY_NOTE');
  });

  it('reports canonical runId via onRun so stop button can issue DELETE, and strips privateChecklistItems/booking', async () => {
    const doc = createSampleTrip('杭州', 1);
    const visitId = doc.core.visits[0]!.id;
    doc.core.privateChecklistItems.push({ id: 'pci-1', tripId: doc.core.trip.id, version: 1, creatorId: doc.core.trip.creatorId, category: 'other', label: 'CANARY_PRIVATE_CHECKLIST', checked: false });
    doc.core.actorPreferences.push({ id: 'ap-1', tripId: doc.core.trip.id, version: 1, creatorId: doc.core.trip.creatorId, dimension: 'pace', values: ['relaxed'] });
    doc.visitDetails[visitId]!.booking = { category: 'transit', confirmedAt: null, trainCode: 'G123', remark: 'CANARY_BOOKING' };
    const events: StreamEvent[] = [
      { type: 'stage', stage: 'understanding', at: '2030-01-01T00:00:00Z', runId: 'run-canonical-123' },
      { type: 'stage', stage: 'retrieving', at: '2030-01-01T00:00:01Z', runId: 'run-canonical-123' },
      { type: 'token', text: '已停止本次规划。', runId: 'run-canonical-123' },
      { type: 'done', reason: 'manual', outcome: 'cancelled', runId: 'run-canonical-123', message: '已停止本次规划。' },
    ];
    vi.stubGlobal('fetch', vi.fn(async () => streamResponse(events.map(dataFrame))));
    const runIds: string[] = [];
    const result = await planViaGateway(doc, 'csrf', 'x', new AbortController().signal, {
      onRun: id => runIds.push(id), onStatus: () => undefined, onTrace: () => undefined, onPreview: () => undefined,
    });
    expect(runIds).toEqual(['run-canonical-123']);
    expect(result.proposal).toBeUndefined();
    expect(result.reply).toContain('已停止');
    const sent = JSON.parse(String((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![1].body));
    expect(sent.document.core.privateChecklistItems).toEqual([]);
    expect(sent.document.core.actorPreferences).toEqual([]);
    expect(JSON.stringify(sent.document)).not.toMatch(/CANARY_PRIVATE_CHECKLIST|CANARY_BOOKING/);
  });

  it('never returns a stale preview proposal when stream ends cancelled', async () => {
    const doc = createSampleTrip('杭州', 1);
    const proposal: PlanProposal = {
      id: 'stale-p', baseRevision: doc.revision, createdAt: '2030-01-01T00:00:00Z', expiresAt: '2030-01-01T00:15:00Z', summary: '旧预览',
      changes: [{ kind: 'updateVisit', visitId: doc.core.visits[0]!.id, title: '旧预览' }], sources: [], validation: { status: 'DRAFT', findings: [] },
    };
    const events: StreamEvent[] = [
      { type: 'card', index: 0, card: { kind: 'plan', proposalId: 'stale-p', days: [] }, payload: { proposal, validation: proposal.validation, role: 'primary' }, runId: 'rc' },
      { type: 'done', reason: 'manual', outcome: 'cancelled', runId: 'rc' },
    ];
    vi.stubGlobal('fetch', vi.fn(async () => streamResponse(events.map(dataFrame))));
    const result = await planViaGateway(doc, 'csrf', 'x', new AbortController().signal, {
      onRun: () => undefined, onStatus: () => undefined, onTrace: () => undefined, onPreview: () => undefined,
    });
    expect(result.proposal).toBeUndefined();
    expect(result.alternatives).toEqual([]);
  });

  it('rejects out-of-order stages, card index jumps and truncated streams', async () => {
    const doc = createSampleTrip('杭州', 1);
    const callbacks = { onRun: () => undefined, onStatus: () => undefined, onTrace: () => undefined, onPreview: () => undefined };
    vi.stubGlobal('fetch', vi.fn(async () => streamResponse([
      dataFrame({ type: 'stage', stage: 'retrieving', at: '2030-01-01T00:00:00Z' }),
      dataFrame({ type: 'stage', stage: 'understanding', at: '2030-01-01T00:00:01Z' }),
      dataFrame({ type: 'done', reason: 'completed', outcome: 'incomplete' }),
    ])));
    await expect(planViaGateway(doc, 'csrf', 'x', new AbortController().signal, callbacks)).rejects.toThrow(/stage|STAGE/i);

    vi.stubGlobal('fetch', vi.fn(async () => streamResponse([
      dataFrame({ type: 'stage', stage: 'understanding', at: '2030-01-01T00:00:00Z' }),
    ])));
    await expect(planViaGateway(doc, 'csrf', 'x', new AbortController().signal, callbacks)).rejects.toThrow(/terminal event|提前结束/);

    vi.stubGlobal('fetch', vi.fn(async () => streamResponse([
      dataFrame({ type: 'card', index: 2, card: { kind: 'text', body: 'hi' } }),
      dataFrame({ type: 'done', reason: 'completed' }),
    ])));
    await expect(planViaGateway(doc, 'csrf', 'x', new AbortController().signal, callbacks)).rejects.toThrow(/index/i);
  });
});
