import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createSampleTrip } from '@morrow/web-core';
import { AgentTraceDialog, TraceTimeline, filterGatewayRunsForTrip, initialTraceSelection, type TraceSource } from './TracePanel';
import { normalizeAgentRunTrace } from './trace-format';
import { Conversation } from './Conversation';
import ConnectionDrawer from '../connections/ConnectionDrawer';
import { emptyConnections } from '../connections/config';

const noop = () => undefined;

describe('Trace panel and ConnectionDrawer rendering (SSR markup)', () => {
  const sampleTrace = normalizeAgentRunTrace({
    runId: 'trace_demo', durationMs: 2345, startedAt: '2026-12-29T09:00:00Z', outcome: 'proposal_ready',
    trace: {
      model: 'deepseek-chat', prompt: '把下午换成室内', durationMs: 2345, outcome: 'proposal_ready',
      tokenUsage: { promptTokens: 1000, completionTokens: 200, totalTokens: 1200 }, estimatedCost: null,
      statusEvents: [{ status: 'first_proposal_rejected', message: '首案未通过校验：步行 5200 米，超过上限 3000 米（超 2200 米）' }],
      toolCalls: [
        { step: 1, tool: 'search_nearby', args: { radius: 1000 }, result: { count: 3 }, durationMs: 120 },
        { step: 2, tool: 'submit_plan', args: { summary: '测试' }, result: { accepted: false, findings: [{ severity: 'FAIL', message: '步行 5200 米，超过上限 3000 米' }] }, durationMs: 8 },
      ],
    },
  });

  it('TraceTimeline renders folded tool call timeline with durations, summaries, reasons, tokens and honest cost note', () => {
    const html = renderToStaticMarkup(<TraceTimeline trace={sampleTrace} />);
    expect(html).toContain('工具调用时间线（2 次）');
    expect(html).toContain('search_nearby');
    expect(html).toContain('submit_plan');
    expect(html).toContain('120 ms');
    expect(html).toContain('2345 ms');
    expect(html).toContain('首案未通过校验的量化原因');
    expect(html).toContain('超过上限 3000 米');
    expect(html).toContain('入参摘要');
    expect(html).toContain('返回状态与摘要');
    expect(html).toContain('输入 1000 · 输出 200');
    expect(html).toContain('未配置单价，不估算费用');
    expect(html).toContain('<details open=""'); // rejected item expanded by default
  });

  it('AgentTraceDialog and Conversation expose accessible entry points and labels', () => {
    const source: TraceSource = {
      gatewayReady: true, currentTripId: 't1', localRuns: [],
      loadGatewayRuns: async () => [], loadGatewayTrace: async id => ({ ...sampleTrace, runId: id }),
    };
    const dialogHtml = renderToStaticMarkup(<AgentTraceDialog source={source} onClose={noop} />);
    expect(dialogHtml).toContain('aria-labelledby="agent-trace-title"');
    expect(dialogHtml).toContain('aria-label="关闭运行追踪"');
    expect(dialogHtml).toContain('aria-label="刷新运行记录"');

    const doc = createSampleTrip('杭州', 1);
    const baseProps = {
      doc, day: doc.core.days[0]!, turns: [], busy: false, routeBusy: false, prompt: '', setPrompt: noop, onSend: noop, onStop: noop,
      proposal: null, changes: [], previewing: false, status: '', trace: [], protectedNames: [], conflicts: [], temporary: 0,
      onPreview: noop, onUnlock: noop, onApply: noop, onDiscard: noop,
    };
    expect(renderToStaticMarkup(<Conversation {...baseProps} traceSource={source} />)).toContain('aria-label="查看运行追踪"');
    expect(renderToStaticMarkup(<Conversation {...baseProps} />)).not.toContain('查看运行追踪');

    const localSource: TraceSource = { ...source, gatewayReady: false, localRuns: [sampleTrace] };
    expect(renderToStaticMarkup(<Conversation {...baseProps} traceSource={localSource} />)).toContain('aria-label="查看运行追踪"');
  });

  it('ConnectionDrawer renders presets with empty initial key fields and gateway health reason guidance', () => {
    const baseProps = { onClose: noop, onChange: noop, onTest: async () => '' };
    const html = renderToStaticMarkup(<ConnectionDrawer {...baseProps} gatewayHealth={{
      ready: false, modelConfigured: false, mapConfigured: false, liveEnabled: false, quotaConfirmed: false,
      model: 'fixture-model', reasons: ['LIVE_DISABLED', 'QUOTA_UNCONFIRMED', 'MODEL_KEY_MISSING', 'AMAP_KEY_MISSING'], serverAvailable: true,
    }} onGateway={noop} useGateway={false} />);
    for (const label of ['OpenAI', 'DeepSeek', '通义千问 DashScope', 'Gemini 兼容端点', '本机 Ollama']) {
      expect(html).toContain(label);
    }
    expect(html).toContain('aria-labelledby="model-presets-label"');
    expect(html).toContain('aria-label="OpenAI 兼容 API Key"');
    expect(html).toContain('本机网关状态');
    expect(html).toContain('aria-label="网关待配置原因"');
    for (const code of ['LIVE_DISABLED', 'QUOTA_UNCONFIRMED', 'MODEL_KEY_MISSING', 'AMAP_KEY_MISSING']) {
      expect(html).toContain(code);
    }
    expect(html).toContain('.env.example');
    expect(html).not.toContain('一键切换到本机网关</button>'); // not ready -> no active switch button

    // Ready gateway -> offers one-click switch; when already using gateway -> shows badge.
    const readyHealth = { ready: true, modelConfigured: true, mapConfigured: true, liveEnabled: true, quotaConfirmed: true, model: 'qwen-plus', reasons: [], serverAvailable: true };
    const readyHtml = renderToStaticMarkup(<ConnectionDrawer {...baseProps} gatewayHealth={readyHealth} onGateway={noop} useGateway={false} />);
    expect(readyHtml).toContain('一键切换到本机网关');
    const usingHtml = renderToStaticMarkup(<ConnectionDrawer {...baseProps} gatewayHealth={readyHealth} onGateway={undefined} useGateway={true} />);
    expect(usingHtml).toContain('当前正在使用本机网关');

    // Demo / gateway-unreachable -> gateway health block hidden, existing privacy copy intact.
    const demoHtml = renderToStaticMarkup(<ConnectionDrawer {...baseProps} gatewayHealth={null} />);
    expect(demoHtml).not.toContain('本机网关状态');
    expect(demoHtml).toContain('默认保存到当前浏览器的 localStorage。');
    expect(emptyConnections().apiKey).toBe('');
  });
});

describe('TracePanel currentTripId initial selection & non-gateway local runs (Medium 6)', () => {
  const runA = { runId: 'run-A', tripId: 'trip-A', startedAt: '2026-12-29T09:00:00Z', durationMs: 100, outcome: 'proposal_ready' };
  const runB1 = { runId: 'run-B1', tripId: 'trip-B', startedAt: '2026-12-29T09:01:00Z', durationMs: 200, outcome: 'proposal_ready' };
  const runB2 = { runId: 'run-B2', tripId: 'trip-B', startedAt: '2026-12-29T09:02:00Z', durationMs: 300, outcome: 'proposal_ready' };

  it('initialTraceSelection selects visibleGatewayRuns[0] under currentTripId and never an unhighlighted other-trip run', () => {
    const gateway = [runA, runB1, runB2];
    const local = [normalizeAgentRunTrace({ runId: 'local-1', prompt: '本地直连', toolCalls: [] })];
    const visibleB = filterGatewayRunsForTrip(gateway, 'trip-B');
    expect(visibleB.map(i => i.runId)).toEqual(['run-B1', 'run-B2']);

    const sel = initialTraceSelection(gateway, local, 'trip-B');
    expect(sel).toEqual({ kind: 'gateway', id: 'run-B1' });
    expect(visibleB.some(i => sel?.kind === 'gateway' && i.runId === sel.id)).toBe(true); // present & highlightable in left list

    // Without currentTripId -> first overall.
    expect(initialTraceSelection(gateway, local, undefined)).toEqual({ kind: 'gateway', id: 'run-A' });
    // No gateway match for currentTripId -> falls back to highlighted local run (never run-A on another trip).
    expect(initialTraceSelection(gateway, local, 'trip-C')).toEqual({ kind: 'local', id: 'local-1' });
    expect(initialTraceSelection(gateway, [], 'trip-C')).toBeNull();

    // Unattributed gateway run (tripId: null) stays visible and selectable (backward compatible with legacy runs).
    const untagged = { runId: 'run-null', tripId: null, startedAt: '2026-12-29T09:03:00Z', durationMs: 400, outcome: 'proposal_ready' };
    const visibleWithUntagged = filterGatewayRunsForTrip([runA, untagged], 'trip-B');
    expect(visibleWithUntagged.map(i => i.runId)).toEqual(['run-null']);
    expect(initialTraceSelection([runA, untagged], local, 'trip-B')).toEqual({ kind: 'gateway', id: 'run-null' });
  });

  it('AgentTraceDialog with gatewayReady:false (static demo / offline BYOK) renders latest local run immediately with accessible labels', () => {
    const localTrace = normalizeAgentRunTrace({
      runId: 'demo-local-trace', durationMs: 456, outcome: 'proposal_ready',
      model: 'byok-model', prompt: '静态演示直连',
      toolCalls: [{ step: 1, tool: 'search_places', args: { city: '杭州' }, result: { count: 2 }, durationMs: 45 }],
      usage: { inputTokens: 30, outputTokens: 10 },
    });
    const source: TraceSource = {
      gatewayReady: false, currentTripId: 'trip-static', localRuns: [localTrace],
      loadGatewayRuns: async () => [], loadGatewayTrace: async () => localTrace,
    };
    const html = renderToStaticMarkup(<AgentTraceDialog source={source} onClose={noop} />);
    expect(html).toContain('aria-label="关闭运行追踪"');
    expect(html).toContain('本次会话 · 浏览器直连（内存）');
    expect(html).toContain('aria-label="运行汇总指标"');
    expect(html).toContain('456 ms');
    expect(html).toContain('byok-model');
    expect(html).toContain('search_places');
    // Gateway section & refresh button disabled/hidden when gateway is not ready.
    expect(html).not.toContain('本机网关 · 最近运行');
  });
});
