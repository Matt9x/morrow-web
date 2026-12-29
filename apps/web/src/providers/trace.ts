import { normalizeAgentRunTrace, normalizeRunListItems, type AgentRunListItem, type NormalizedRunTrace } from '../conversation/trace-format.ts';

/** GET /api/agent-runs (session cookie auth, CSRF not required for GET). Never exposes ownerScope or secrets. */
export async function listGatewayAgentRuns(signal?: AbortSignal): Promise<AgentRunListItem[]> {
  const response = await fetch('/api/agent-runs', {
    method: 'GET', credentials: 'same-origin', redirect: 'error',
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    const code = response.status === 401 ? '会话未登录或已过期' : `HTTP ${response.status}`;
    throw new Error(`运行记录加载失败（${code}）。`);
  }
  const data = await response.json().catch(() => null) as { runs?: unknown } | null;
  return normalizeRunListItems(data?.runs);
}

/** GET /api/plan-runs/:id/trace and normalize + redact immediately before returning to React state. */
export async function pullGatewayRunTrace(runId: string, signal?: AbortSignal): Promise<NormalizedRunTrace> {
  const cleanId = runId.trim();
  if (!cleanId || !/^[A-Za-z0-9_-]{1,120}$/.test(cleanId)) throw new Error('运行编号无效。');
  const response = await fetch(`/api/plan-runs/${encodeURIComponent(cleanId)}/trace`, {
    method: 'GET', credentials: 'same-origin', redirect: 'error',
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    const code = response.status === 404 ? '该次运行记录不存在或尚未落盘' : response.status === 401 ? '会话未登录或已过期' : `HTTP ${response.status}`;
    throw new Error(`Trace 加载失败（${code}）。`);
  }
  const data = await response.json().catch(() => null);
  return normalizeAgentRunTrace(data, { runId: cleanId });
}
