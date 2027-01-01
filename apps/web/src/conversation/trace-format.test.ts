import { describe, expect, it } from 'vitest';
import {
  normalizeAgentRunTrace, normalizeBrowserRunTrace, normalizeRunListItems, normalizeTokenUsage,
  redactTraceData, redactTraceText, summarizeTraceValue,
} from './trace-format';

function gatewayEnvelope() {
  return {
    runId: 'abc123run', durationMs: 4820, startedAt: '2026-12-29T10:00:00.000Z', outcome: 'proposal_ready',
    trace: {
      runId: 'abc123run', tripId: 'doc-1', model: 'deepseek-chat', mode: 'adjust',
      startedAt: '2026-12-29T10:00:00.000Z', durationMs: 4820, outcome: 'proposal_ready', errorCode: null,
      prompt: '下午下雨换室内', historyMessages: 2,
      statusEvents: [
        { status: 'gathering_facts', message: '正在核对行程与地图事实', at: '2026-12-29T10:00:00.100Z' },
        { status: 'first_proposal_rejected', message: '首案未通过校验：16:40 才抵达展馆，已错过 16:10 的固定预约（晚 30 分钟）。', at: '2026-12-29T10:00:02.000Z' },
        { status: 'repair_finished', message: '修正方案已通过规则检查。', at: '2026-12-29T10:00:04.000Z' },
      ],
      toolProgress: [{ name: 'search_nearby', phase: 'start', at: '2026-12-29T10:00:01.000Z' }],
      tokenUsage: { promptTokens: 1200, completionTokens: 340, totalTokens: 1540 },
      estimatedCost: null,
      toolCalls: [
        { step: 1, tool: 'search_nearby', args: { center: '西湖', radius: 1500, query: '博物馆' }, result: { places: [{ name: '杭州博物馆', distanceMeters: 820 }] }, durationMs: 310, at: '2026-12-29T10:00:01.300Z' },
        {
          step: 2, tool: 'submit_plan', args: { summary: '换去远展馆', changes: [{ kind: 'replaceVisit', title: '远展馆' }] },
          result: {
            accepted: false, action: 'REPAIR_ONCE',
            findings: [
              { code: 'CONNECTION_LATE', severity: 'FAIL', message: '16:40 到达，比 16:10 晚 30 分钟' },
              { code: 'OPENING_WINDOW_UNKNOWN', severity: 'UNKNOWN', message: '开放时间尚未核实' },
            ],
          },
          durationMs: 12, at: '2026-12-29T10:00:02.000Z',
        },
        { step: 3, tool: 'get_route', args: { from: 'A', to: 'B', mode: 'transit' }, result: [{ durationMinutes: 22 }], durationMs: 185, at: '2026-12-29T10:00:03.200Z' },
        {
          step: 4, tool: 'submit_plan', args: { summary: '换去近处博物馆' },
          result: { accepted: true, status: 'DRAFT', findings: [{ code: 'VENUE_WALK_UNKNOWN', severity: 'UNKNOWN', message: '场馆内部步行距离未知' }] },
          durationMs: 10, at: '2026-12-29T10:00:04.000Z',
        },
      ],
    },
  };
}

describe('Agent Run Trace normalization and redaction', () => {
  it('normalizes gateway envelope into timeline calls, durations, rejection reasons, tokens and cost', () => {
    const trace = normalizeAgentRunTrace(gatewayEnvelope());
    expect(trace.runId).toBe('abc123run');
    expect(trace.model).toBe('deepseek-chat');
    expect(trace.durationMs).toBe(4820);
    expect(trace.toolCalls).toHaveLength(4);
    expect(trace.toolCalls[0]).toMatchObject({ tool: 'search_nearby', durationMs: 310, status: 'ok' });
    expect(trace.toolCalls[0]!.argsSummary).toContain('西湖');
    expect(trace.toolCalls[0]!.resultSummary).toContain('杭州博物馆');
    expect(trace.toolCalls[1]!.status).toBe('rejected');
    expect(trace.toolCalls[2]).toMatchObject({ tool: 'get_route', status: 'ok', durationMs: 185 });
    expect(trace.toolCalls[3]!.status).toBe('ok'); // UNKNOWN findings on an accepted plan are NOT hard rejections

    // Quantitative rejection reasons only from FAIL findings and first_proposal_rejected events.
    expect(trace.rejectionReasons.join(' ')).toContain('晚 30 分钟');
    expect(trace.rejectionReasons.join(' ')).not.toContain('开放时间尚未核实');
    expect(trace.rejectionReasons.some(r => r.startsWith('首案未通过校验：'))).toBe(false);

    expect(trace.tokenUsage).toEqual({ promptTokens: 1200, completionTokens: 340, totalTokens: 1540 });
    expect(trace.estimatedCostText).toBeNull();
  });

  it('never fabricates estimated cost unless finite numeric amount is explicitly present', () => {
    const withCost = normalizeAgentRunTrace({ ...gatewayEnvelope(), trace: { ...gatewayEnvelope().trace, estimatedCost: { amount: 0.0043219, currency: 'CNY' } } });
    expect(withCost.estimatedCostText).toContain('0.004322');
    expect(withCost.estimatedCostText).toContain('CNY');

    const missingCost = normalizeBrowserRunTrace({
      runId: 'r1', tripId: 't1', startedAt: '2026-12-29T00:00:00Z', durationMs: 900, model: 'local-model',
      prompt: '调整', toolCalls: [], usage: { inputTokens: 80, outputTokens: 20 },
    });
    expect(missingCost.tokenUsage).toEqual({ promptTokens: 80, completionTokens: 20, totalTokens: 100 });
    expect(missingCost.estimatedCostText).toBeNull();
    expect(normalizeTokenUsage({})).toBeNull();
    expect(normalizeTokenUsage(null)).toBeNull();
  });

  it('redacts API keys, bearer tokens, cookies, CSRF, URL key= params and all private booking/note fields', () => {
    const dirty = {
      runId: 'sec1', durationMs: 100, outcome: 'incomplete',
      trace: {
        model: 'test-model', prompt: '调用 https://restapi.amap.com/v3/place/text?key=supersecretamapkey999999&city=hz Authorization: Bearer abcdefgh12345678',
        tokenUsage: { promptTokens: 10, completionTokens: 2 },
        estimatedCost: null,
        toolCalls: [{
          step: 1, tool: 'search_places', durationMs: 20,
          args: {
            apiKey: 'fixture-apikey-canary-0001', key: 'raw-amap-key-should-hide',
            headers: { Cookie: 'morrow_session=sessioncanary123456', Authorization: 'Bearer bearercanary999', 'X-CSRF-Token': 'csrfcanary777' },
          },
          result: {
            booking: { trainCode: 'G99999', remark: 'BOOKING_SECRET_CANARY' },
            privateNotes: [{ body: 'PRIVATE_NOTE_CANARY' }],
            privateChecklistItems: [{ label: 'PRIVATE_CHECKLIST_CANARY' }],
            actorPreferences: [{ values: ['ACTOR_PREF_CANARY'] }],
            ok: true,
          },
          error: 'upstream failed with key=errkeycanary123456789',
        }],
      },
    };
    const normalized = normalizeAgentRunTrace(dirty);
    const serialized = JSON.stringify(normalized);
    for (const forbidden of [
      'supersecretamapkey999999', 'fixture-apikey-canary-0001', 'raw-amap-key-should-hide',
      'sessioncanary123456', 'bearercanary999', 'csrfcanary777', 'abcdefgh12345678',
      'BOOKING_SECRET_CANARY', 'G99999', 'PRIVATE_NOTE_CANARY', 'PRIVATE_CHECKLIST_CANARY', 'ACTOR_PREF_CANARY',
      'errkeycanary123456789', 'ownerScope',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
    expect(serialized).toContain('[已脱敏]');
    expect(serialized).toContain('[私人字段已隐藏]');
    // Legitimate token counts survive redaction (keys like promptTokens must not be stripped).
    expect(normalized.tokenUsage?.promptTokens).toBe(10);
    expect(redactTraceText('morrow_session=xyz789; Path=/')).not.toContain('xyz789');
    expect(redactTraceData({ cookie: 'a=b' })).toEqual({ cookie: '[已脱敏]' });
    expect(summarizeTraceValue({ a: 'x'.repeat(500) }, 50).length).toBeLessThanOrEqual(52);
  });

  it('falls back to pairing toolProgress when structured toolCalls are absent', () => {
    const trace = normalizeAgentRunTrace({
      runId: 'prog1', durationMs: 500,
      trace: {
        prompt: 'test', tokenUsage: null, estimatedCost: null,
        toolProgress: [
          { name: 'search_places', phase: 'start', at: '2026-12-29T00:00:00Z' },
          { name: 'search_places', phase: 'result', ok: true, at: '2026-12-29T00:00:01Z' },
          { name: 'get_route', phase: 'start', at: '2026-12-29T00:00:02Z' },
          { name: 'get_route', phase: 'result', ok: false, at: '2026-12-29T00:00:03Z' },
        ],
      },
    });
    expect(trace.toolCalls).toHaveLength(2);
    expect(trace.toolCalls[0]).toMatchObject({ tool: 'search_places', status: 'ok', durationMs: null });
    expect(trace.toolCalls[1]).toMatchObject({ tool: 'get_route', status: 'error', durationMs: null });
  });

  it('normalizes run list items to explicit primitive fields only (drops ownerScope and payload blobs)', () => {
    const items = normalizeRunListItems([
      { runId: 'r1', ownerScope: 'instance:secret-hash', tripId: 't1', startedAt: '2026-12-29T10:00:00Z', durationMs: 1234, outcome: 'proposal_ready', document: { secret: true } },
      { runId: 42 },
      null,
    ]);
    expect(items).toEqual([{ runId: 'r1', tripId: 't1', startedAt: '2026-12-29T10:00:00Z', durationMs: 1234, outcome: 'proposal_ready' }]);
    expect(JSON.stringify(items)).not.toContain('ownerScope');
    expect(normalizeRunListItems('not array')).toEqual([]);
  });
});

describe('extraSecrets literal redaction (Medium 6)', () => {
  const amapKey = '0123456789abcdef0123456789abcdef'; // 32-hex AMap key (no sk- prefix)
  const modelKey = 'dashscope-plain-token-ABCDEF987654321'; // non-sk- model key

  it('redactTraceText and redactTraceData replace non-empty extraSecrets literals first, ignoring blank entries', () => {
    const text = `请求 https://restapi.amap.com/v3/place/text?key=${amapKey} 失败，上游返回 token ${modelKey}；key=${amapKey}`;
    const clean = redactTraceText(text, 2000, [amapKey, modelKey, '', '   ', 'ab']);
    expect(clean).not.toContain(amapKey);
    expect(clean).not.toContain(modelKey);
    expect(clean).toContain('[已脱敏]');
    // Without extraSecrets, 32-hex and non-sk keys are not matched by sk- prefix rules -> proves extraSecrets is doing the work.
    expect(redactTraceText(`plain ${amapKey}`)).toContain(amapKey);
    expect(redactTraceText(`plain ${amapKey}`, 2000, ['', undefined as unknown as string])).toContain(amapKey);

    const data = redactTraceData({ note: `my key is ${modelKey}`, nested: [`url=${amapKey}`] }, 0, new WeakSet<object>(), [amapKey, modelKey]);
    expect(JSON.stringify(data)).not.toContain(amapKey);
    expect(JSON.stringify(data)).not.toContain(modelKey);
  });

  it('normalizeBrowserRunTrace masks extraSecrets across prompt, model, tool args/results/errors and status messages', () => {
    const normalized = normalizeBrowserRunTrace({
      runId: 'r-secret', tripId: 't1', startedAt: '2026-12-29T00:00:00Z', durationMs: 120, model: `model-${modelKey}`,
      prompt: `请用 ${modelKey} 查询，地图 key 是 ${amapKey}`,
      statusEvents: [{ status: 'first_proposal_rejected', message: `首案未通过校验：${modelKey} 步行超限`, at: '2026-12-29T00:00:00Z' }],
      toolCalls: [
        { tool: 'search_places', args: { endpoint: `https://restapi.amap.com/v3/place/text?key=${amapKey}` }, result: { rawKey: amapKey }, durationMs: 10, error: `auth failed for ${modelKey}` },
        { tool: 'submit_plan', args: { summary: amapKey }, result: { accepted: false, findings: [{ severity: 'FAIL', message: `key ${modelKey} rejected` }] } },
      ],
      usage: { inputTokens: 10, outputTokens: 5 },
    }, [amapKey, modelKey]);
    const serialized = JSON.stringify(normalized);
    expect(serialized).not.toContain(amapKey);
    expect(serialized).not.toContain(modelKey);
    expect(serialized).toContain('[已脱敏]');
    expect(normalized.tokenUsage).toMatchObject({ promptTokens: 10, completionTokens: 5 });
    expect(normalized.statusMessages).toContain('首案未通过校验：[已脱敏] 步行超限');
    expect(normalized.rejectionReasons).toContain('[已脱敏] 步行超限');
    expect(normalized.estimatedCostText).toBeNull(); // never invents cost
  });
});
