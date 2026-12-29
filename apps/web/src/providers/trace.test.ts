import { afterEach, describe, expect, it, vi } from 'vitest';
import { listGatewayAgentRuns, pullGatewayRunTrace } from './trace';

afterEach(() => vi.unstubAllGlobals());

describe('gateway trace API client', () => {
  it('lists gateway agent runs with same-origin credentials and allowlisted fields', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({
      runs: [{ runId: 'run_1', ownerScope: 'owner:hashsecret', tripId: 't1', startedAt: '2026-12-29T01:02:03Z', durationMs: 222, outcome: 'proposal_ready' }],
    }));
    vi.stubGlobal('fetch', fetchMock);
    const runs = await listGatewayAgentRuns();
    expect(runs).toHaveLength(1);
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/agent-runs');
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: 'GET', credentials: 'same-origin', redirect: 'error' });
    expect(JSON.stringify(runs)).not.toContain('hashsecret');
  });

  it('fetches and normalizes run trace immediately (redacted before returning to UI)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({
      runId: 'run/abc', durationMs: 500, startedAt: '2026-12-29T01:02:03Z', outcome: 'conflict',
      trace: {
        model: 'qwen-plus', prompt: '测试', durationMs: 500, outcome: 'conflict', estimatedCost: null, tokenUsage: null,
        toolCalls: [{ step: 1, tool: 'submit_plan', durationMs: 5, args: { apiKey: 'should-never-surface-12345' }, result: { accepted: false, findings: [{ severity: 'FAIL', message: '超预算 500 元' }] } }],
      },
    }));
    vi.stubGlobal('fetch', fetchMock);
    // run/abc is rejected by strict ID pattern without making a network request:
    await expect(pullGatewayRunTrace('../etc/passwd')).rejects.toThrow('运行编号无效');
    await expect(pullGatewayRunTrace('a/b')).rejects.toThrow('运行编号无效');
    expect(fetchMock).not.toHaveBeenCalled();

    const trace = await pullGatewayRunTrace('run_abc-1');
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/plan-runs/run_abc-1/trace');
    expect(trace.rejectionReasons).toContain('超预算 500 元');
    expect(JSON.stringify(trace)).not.toContain('should-never-surface-12345');
  });

  it('throws sanitized errors on 401/404 without leaking response details or URLs', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ error: { message: 'secret internal detail' } }, { status: 401 })));
    await expect(listGatewayAgentRuns()).rejects.toThrow('会话未登录或已过期');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ error: { message: 'secret internal detail' } }, { status: 404 })));
    await expect(pullGatewayRunTrace('missing1')).rejects.toThrow('不存在或尚未落盘');
  });
});
