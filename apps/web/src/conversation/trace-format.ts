export type NormalizedTokenUsage = { promptTokens: number; completionTokens: number; totalTokens?: number };
export type ToolCallStatus = 'ok' | 'error' | 'rejected';

export type NormalizedToolCall = {
  id: string;
  tool: string;
  step: number | null;
  durationMs: number | null;
  status: ToolCallStatus;
  argsSummary: string;
  resultSummary: string;
  errorText?: string;
  rejectionReasons: string[];
};

export type NormalizedRunTrace = {
  runId: string;
  model: string | null;
  startedAt: string | null;
  durationMs: number | null;
  outcome: string;
  prompt: string;
  toolCalls: NormalizedToolCall[];
  statusMessages: string[];
  rejectionReasons: string[];
  tokenUsage: NormalizedTokenUsage | null;
  estimatedCostText: string | null;
};

export type AgentRunListItem = {
  runId: string;
  tripId: string | null;
  startedAt: string;
  durationMs: number;
  outcome: string;
};

export type BrowserTraceRecord = {
  runId: string;
  tripId: string;
  startedAt: string;
  durationMs: number;
  model: string;
  prompt: string;
  toolCalls: unknown[];
  statusEvents?: Array<{ status: string; message: string; at: string }>;
  usage?: unknown;
  outcome?: string;
};

const SENSITIVE_KEY = /^(?:api[-_]?key|authorization|cookie|set-cookie|x-csrf-token|csrf(?:token)?|access[-_]?token|refresh[-_]?token|id[-_]?token|secret|client[-_]?secret|password|instance[-_]?code|session[-_]?code|key)$/i;
const PRIVATE_BODY_KEY = /^(?:booking|privateNotes|privateChecklistItems|actorPreferences|privateRevisions)$/i;

/** Scrub API keys, bearer tokens, session cookies and credential query params from free text. */
export function redactTraceText(input: string, maxLength = 1200, extraSecrets?: readonly string[]): string {
  let text = String(input ?? '');
  // Literal replacement FIRST so configured API keys (32-hex AMap keys, non-sk model keys, etc.) never appear verbatim.
  const secrets = [...new Set((extraSecrets ?? []).map(item => (typeof item === 'string' ? item.trim() : '')).filter(item => item.length >= 4))]
    .sort((a, b) => b.length - a.length);
  for (const secret of secrets) {
    if (text.includes(secret)) text = text.split(secret).join('[已脱敏]');
  }
  text = text
    .replace(/(morrow_session=)[^;\s"']+/gi, '$1[已脱敏]')
    .replace(/Bearer\s+[^\s"',}]+/gi, 'Bearer [已脱敏]')
    .replace(/\b(?:sk|pk)-[A-Za-z0-9_-]{8,}\b/g, '[已脱敏]')
    .replace(/\bAIza[A-Za-z0-9_-]{10,}\b/g, '[已脱敏]')
    .replace(/(^|[\s?&,(])(?:key|api_key|jscode|security_code|token|access_token|password|secret)=[^\s,;)}"']+/gi, '$1[参数已脱敏]')
    .replace(/(Authorization|Cookie|Set-Cookie|X-CSRF-Token)\s*:\s*[^\r\n]+/gi, '$1: [已脱敏]');
  if (text.length > maxLength) text = text.slice(0, maxLength) + '…';
  return text;
}

/** Deep-redact object fields (keys/cookies/tokens) and private trip fields (booking/notes/checklists/preferences). */
export function redactTraceData(value: unknown, depth = 0, seen = new WeakSet<object>(), extraSecrets?: readonly string[]): unknown {
  if (depth > 8) return '[层级过深已省略]';
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === 'string') return redactTraceText(value, 600, extraSecrets);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value !== 'object') return String(value);
  const obj = value as object;
  if (seen.has(obj)) return '[循环引用已省略]';
  seen.add(obj);
  try {
    if (Array.isArray(value)) return value.slice(0, 50).map(item => redactTraceData(item, depth + 1, seen, extraSecrets));
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(key)) { out[key] = '[已脱敏]'; continue; }
      if (PRIVATE_BODY_KEY.test(key)) { out[key] = '[私人字段已隐藏]'; continue; }
      out[key] = redactTraceData(item, depth + 1, seen, extraSecrets);
    }
    return out;
  } finally {
    seen.delete(obj);
  }
}

export function summarizeTraceValue(value: unknown, maxLength = 260, extraSecrets?: readonly string[]): string {
  if (value === undefined) return '（无返回内容）';
  const clean = redactTraceData(value, 0, new WeakSet<object>(), extraSecrets);
  let text: string;
  try { text = typeof clean === 'string' ? clean : JSON.stringify(clean); } catch { text = String(clean); }
  text = redactTraceText(text ?? '', maxLength + 20, extraSecrets);
  return text.length > maxLength ? text.slice(0, maxLength) + '…' : text;
}

export function normalizeTokenUsage(raw: unknown): NormalizedTokenUsage | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const num = (...keys: string[]) => {
    for (const key of keys) {
      const value = Number(record[key]);
      if (Number.isFinite(value) && value >= 0) return value;
    }
    return undefined;
  };
  const prompt = num('promptTokens', 'inputTokens');
  const completion = num('completionTokens', 'outputTokens');
  if (prompt === undefined && completion === undefined) return null;
  const promptTokens = prompt ?? 0;
  const completionTokens = completion ?? 0;
  const total = num('totalTokens');
  return { promptTokens, completionTokens, ...(total !== undefined ? { totalTokens: total } : { totalTokens: promptTokens + completionTokens }) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finiteNonNegative(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

function findingsMessages(result: unknown, extraSecrets?: readonly string[]): string[] {
  if (!isRecord(result) || !Array.isArray(result.findings)) return [];
  return result.findings.flatMap(item => {
    if (!isRecord(item) || typeof item.message !== 'string' || !item.message.trim()) return [];
    if (item.severity && item.severity !== 'FAIL') return [];
    return [redactTraceText(item.message, 300, extraSecrets)];
  });
}

function costTextFrom(raw: unknown): string | null {
  let amount: number | undefined;
  let currency = '';
  if (typeof raw === 'number' && Number.isFinite(raw)) amount = raw;
  else if (isRecord(raw)) {
    const candidate = Number(raw.amount);
    if (typeof raw.amount === 'number' && Number.isFinite(candidate)) amount = candidate;
    if (typeof raw.currency === 'string' && /^[A-Z]{3}$/i.test(raw.currency.trim())) currency = ' ' + raw.currency.trim().toUpperCase();
  }
  if (amount === undefined || !Number.isFinite(amount) || amount < 0) return null;
  const formatted = Number(amount.toFixed(6)).toString();
  return `估算费用：${formatted}${currency}（按已配置单价估算）`;
}

function normalizeCalls(rawCalls: unknown, toolProgress: unknown, extraSecrets?: readonly string[]): NormalizedToolCall[] {
  if (Array.isArray(rawCalls) && rawCalls.length) {
    return rawCalls.slice(0, 60).map((entry, index) => {
      const record = isRecord(entry) ? entry : {};
      const toolName = typeof record.tool === 'string' && record.tool ? record.tool : typeof record.name === 'string' && record.name ? record.name : 'unknown_tool';
      const result = record.result;
      const errorText = typeof record.error === 'string' && record.error ? redactTraceText(record.error, 200, extraSecrets) : undefined;
      const rejected = (isRecord(result) && result.accepted === false) || toolName === 'submit_plan' && findingsMessages(result, extraSecrets).length > 0;
      const failed = Boolean(errorText) || (isRecord(result) && 'error' in result && result.error !== undefined && result.error !== null && result.error !== false && result.error !== '');
      const callReasons = rejected || failed ? findingsMessages(result, extraSecrets) : [];
      return {
        id: `${index}-${toolName}`,
        tool: toolName.slice(0, 80),
        step: finiteNonNegative(record.step),
        durationMs: finiteNonNegative(record.durationMs),
        status: errorText || failed ? 'error' as const : rejected ? 'rejected' as const : 'ok' as const,
        argsSummary: summarizeTraceValue(record.args, 260, extraSecrets),
        resultSummary: summarizeTraceValue(result, 260, extraSecrets),
        ...(errorText ? { errorText } : {}),
        rejectionReasons: callReasons.slice(0, 6),
      };
    });
  }
  if (Array.isArray(toolProgress)) {
    // Fallback when structured toolCalls are absent: pair start/result progress entries by tool name.
    const calls: NormalizedToolCall[] = [];
    const openByTool = new Map<string, NormalizedToolCall>();
    for (const entry of toolProgress.slice(0, 120)) {
      if (!isRecord(entry) || typeof entry.name !== 'string' || !entry.name) continue;
      const toolName = entry.name.slice(0, 80);
      if (entry.phase === 'start') {
        const call: NormalizedToolCall = {
          id: `${calls.length}-${toolName}`, tool: toolName, step: null,
          durationMs: null, status: 'ok', argsSummary: '（来自阶段进度记录）', resultSummary: '进行中…', rejectionReasons: [],
        };
        openByTool.set(toolName, call);
        calls.push(call);
      } else {
        const target = openByTool.get(toolName);
        if (target) {
          target.status = entry.ok === false ? 'error' : 'ok';
          target.resultSummary = entry.ok === false ? '返回状态：未成功' : '返回状态：已完成';
          openByTool.delete(toolName);
        } else {
          calls.push({
            id: `${calls.length}-${toolName}`, tool: toolName, step: null, durationMs: null,
            status: entry.ok === false ? 'error' : 'ok', argsSummary: '（来自阶段进度记录）',
            resultSummary: entry.ok === false ? '返回状态：未成功' : '返回状态：已完成', rejectionReasons: [],
          });
        }
      }
    }
    return calls.slice(0, 60);
  }
  return [];
}

/** Normalize gateway trace payload or persisted run envelope into a redacted, UI-ready structure. */
export function normalizeAgentRunTrace(input: unknown, fallback: Partial<NormalizedRunTrace> = {}, extraSecrets?: readonly string[]): NormalizedRunTrace {
  const root = isRecord(input) ? input : {};
  const inner = isRecord(root.trace) ? root.trace : root;
  const statusEvents = Array.isArray(inner.statusEvents) ? inner.statusEvents : [];
  const statusMessages = statusEvents.flatMap(item => isRecord(item) && typeof item.message === 'string' && item.message.trim()
    ? [redactTraceText(item.message, 400, extraSecrets)] : []).slice(0, 30);
  const topRejections = statusEvents.flatMap(item =>
    isRecord(item) && item.status === 'first_proposal_rejected' && typeof item.message === 'string'
      ? [redactTraceText(item.message.replace(/^首案未通过校验：/, ''), 400, extraSecrets)] : []);

  const toolCalls = normalizeCalls(inner.toolCalls, inner.toolProgress, extraSecrets);
  const allReasons = [...topRejections];
  for (const call of toolCalls) if (call.rejectionReasons.length) allReasons.push(...call.rejectionReasons);
  const rejectionReasons = [...new Set(allReasons.map(r => r.trim()).filter(Boolean))].slice(0, 12);

  const rawCost = inner.estimatedCost !== undefined ? inner.estimatedCost : root.estimatedCost;
  const runIdRaw = root.runId ?? inner.runId ?? fallback.runId ?? 'run';
  return {
    runId: String(runIdRaw).slice(0, 120),
    model: typeof inner.model === 'string' && inner.model ? redactTraceText(inner.model, 120, extraSecrets) : (fallback.model ? redactTraceText(fallback.model, 120, extraSecrets) : null),
    startedAt: typeof (inner.startedAt ?? root.startedAt) === 'string' ? String(inner.startedAt ?? root.startedAt) : fallback.startedAt ?? null,
    durationMs: finiteNonNegative(inner.durationMs ?? root.durationMs) ?? fallback.durationMs ?? null,
    outcome: redactTraceText(String(inner.outcome ?? root.outcome ?? fallback.outcome ?? 'unknown'), 80, extraSecrets),
    prompt: redactTraceText(String(inner.prompt ?? fallback.prompt ?? ''), 1500, extraSecrets),
    toolCalls,
    statusMessages,
    rejectionReasons,
    tokenUsage: normalizeTokenUsage(inner.tokenUsage ?? inner.usage ?? root.tokenUsage ?? root.usage ?? fallback.tokenUsage ?? null),
    estimatedCostText: costTextFrom(rawCost) ?? fallback.estimatedCostText ?? null,
  };
}

/** Normalize in-memory browser-direct runPlanner result (trace + AI SDK usage). Never persists or invents cost. */
export function normalizeBrowserRunTrace(record: BrowserTraceRecord, extraSecrets?: readonly string[]): NormalizedRunTrace {
  return normalizeAgentRunTrace({
    runId: record.runId, startedAt: record.startedAt, durationMs: record.durationMs, outcome: record.outcome ?? 'proposal_ready',
    model: record.model, prompt: record.prompt, toolCalls: record.toolCalls, statusEvents: record.statusEvents, usage: record.usage, estimatedCost: null,
  }, { runId: record.runId, durationMs: record.durationMs, startedAt: record.startedAt, model: record.model, prompt: record.prompt }, extraSecrets);
}

/** Normalize /api/agent-runs list items to an explicit primitive allowlist (drops ownerScope or any extra fields). */
export function normalizeRunListItems(raw: unknown): AgentRunListItem[] {
  if (!Array.isArray(raw)) return [];
  const out: AgentRunListItem[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.runId !== 'string' || !item.runId.trim()) continue;
    out.push({
      runId: item.runId.slice(0, 120),
      tripId: typeof item.tripId === 'string' ? item.tripId.slice(0, 120) : null,
      startedAt: typeof item.startedAt === 'string' ? item.startedAt.slice(0, 60) : '',
      durationMs: finiteNonNegative(item.durationMs) ?? 0,
      outcome: redactTraceText(String(item.outcome ?? ''), 80),
    });
  }
  return out.slice(0, 20);
}
