export type SessionInfo = { csrfToken: string; actorId: string; defaultActor?: boolean };

export type SessionCheckResult =
  | { authenticated: true; csrfToken: string; actorId: string; defaultActor?: boolean; localRequest: boolean }
  | { authenticated: false; requiresCode: boolean; localRequest: boolean };

/**
 * Read-only probe of GET /api/session: never increments failed code counters and never returns 401 for a guest.
 * Returns null when the gateway is unreachable or responds non-OK so callers can fall back gracefully offline.
 * For backward compatibility with minimal/legacy session mocks that only return { csrfToken } (no `authenticated` flag),
 * reports `{ authenticated: false, requiresCode: false }` so callers can fall back to a single POST /api/session.
 */
export async function checkSession(signal?: AbortSignal): Promise<SessionCheckResult | null> {
  let response: Response;
  try {
    response = await fetch('/api/session', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      ...(signal ? { signal } : {}),
    });
  } catch {
    if (signal?.aborted) throw signal.reason ?? new Error('ABORTED');
    return null;
  }
  if (!response.ok) return null;
  const data = await response.json().catch(() => null) as {
    authenticated?: unknown; csrfToken?: unknown; actorId?: unknown; defaultActor?: unknown; requiresCode?: unknown; localRequest?: unknown;
  } | null;
  if (!data || typeof data !== 'object') return null;
  if (data.authenticated === true && typeof data.csrfToken === 'string' && data.csrfToken) {
    return {
      authenticated: true, csrfToken: data.csrfToken,
      actorId: typeof data.actorId === 'string' ? data.actorId : '',
      ...(typeof data.defaultActor === 'boolean' ? { defaultActor: data.defaultActor } : {}),
      localRequest: data.localRequest === true,
    };
  }
  if (data.authenticated === false) {
    const localRequest = data.localRequest === true;
    return {
      authenticated: false,
      requiresCode: typeof data.requiresCode === 'boolean' ? data.requiresCode : !localRequest,
      localRequest,
    };
  }
  // Legacy fallback shape (e.g. older proxy/mock returning { csrfToken }) -> let POST handle login.
  return { authenticated: false, requiresCode: false, localRequest: data.localRequest === true };
}

export type SessionFailure = {
  status: number;
  code: string;
  retryAfterSeconds: number | null;
};

export type SessionResult = { ok: true; session: SessionInfo } | { ok: false; failure: SessionFailure };

/** Codes that mean the browser must supply INSTANCE_CODE (or re-authenticate) before syncing. */
export function needsInstanceCode(code: string | undefined): boolean {
  return code === 'SESSION_CODE_INVALID' || code === 'SESSION_REQUIRED' || code === 'SESSION_EXPIRED';
}

/** Auto-open the lightweight LAN session prompt only for actionable code/rate-limit responses. */
export function shouldPromptSessionForm(failure: SessionFailure): boolean {
  return failure.status === 401 || failure.status === 429 || needsInstanceCode(failure.code) || failure.code === 'SESSION_CODE_RATE_LIMIT';
}

function retryAfterFrom(response: Response): number | null {
  const raw = response.headers.get('retry-after');
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const dateMs = Date.parse(raw);
  return Number.isFinite(dateMs) ? Math.max(0, Math.ceil((dateMs - Date.now()) / 1000)) : null;
}

export function sessionFailureText(failure: SessionFailure): string {
  if (failure.code === 'SESSION_CODE_RATE_LIMIT' || failure.status === 429) {
    if (failure.retryAfterSeconds !== null && failure.retryAfterSeconds > 0) {
      const seconds = failure.retryAfterSeconds;
      const wait = seconds >= 120 ? `约 ${Math.ceil(seconds / 60)} 分钟` : `约 ${seconds} 秒`;
      return `实例口令尝试次数过多，已触发限流保护。请${wait}后再试。`;
    }
    return '实例口令尝试次数过多，已触发限流保护。请稍后再试。';
  }
  if (failure.code === 'SESSION_CODE_INVALID') return '实例口令不正确，请核对服务端 .env 中配置的 INSTANCE_CODE。';
  if (failure.code === 'SESSION_EXPIRED') return '局域网会话已过期，请重新输入实例口令登录。';
  if (failure.code === 'SESSION_REQUIRED') return '连接局域网会话需要实例口令，请输入服务端配置的 INSTANCE_CODE。';
  if (failure.code === 'INVALID_ACTOR_ID') return '成员标识格式无效：须为 1–80 位字母、数字、短横线（-）或下划线（_）。';
  if (failure.status === 0 || failure.code === 'NETWORK_ERROR') return '暂时无法连接本机网关，请确认网关服务正在运行且网络可达。';
  return `会话登录未完成（${failure.code || `HTTP ${failure.status}`}），请检查口令与服务配置。`;
}

/**
 * Exchange INSTANCE_CODE (and optional member actorId) for an HttpOnly session cookie + CSRF token.
 * Never persists the instance code in browser storage; never sends CSRF on session creation.
 */
export async function createSession(code: string, actorId?: string, signal?: AbortSignal): Promise<SessionResult> {
  const trimmedActor = (actorId ?? '').trim();
  const body: Record<string, string> = { code };
  if (trimmedActor) body.actorId = trimmedActor;
  let response: Response;
  try {
    response = await fetch('/api/session', {
      method: 'POST',
      credentials: 'same-origin',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  } catch {
    if (signal?.aborted) throw signal.reason ?? new Error('ABORTED');
    return { ok: false, failure: { status: 0, code: 'NETWORK_ERROR', retryAfterSeconds: null } };
  }
  const data = await response.json().catch(() => null) as {
    csrfToken?: unknown; actorId?: unknown; defaultActor?: unknown; error?: { code?: unknown; message?: unknown };
  } | null;
  if (response.ok && data && typeof data.csrfToken === 'string' && data.csrfToken) {
    return { ok: true, session: { csrfToken: data.csrfToken, actorId: typeof data.actorId === 'string' ? data.actorId : '',
      ...(typeof data.defaultActor === 'boolean' ? { defaultActor: data.defaultActor } : {}) } };
  }
  const codeFromBody = typeof data?.error?.code === 'string' ? data.error.code : '';
  return {
    ok: false,
    failure: { status: response.status, code: codeFromBody, retryAfterSeconds: retryAfterFrom(response) },
  };
}

/** A stale cookie is already logged out. Never send a code or persist the token. */
export async function endSession(token: string): Promise<void> {
  const response = await fetch('/api/session', {
    method: 'DELETE', credentials: 'same-origin', redirect: 'error', headers: { 'X-CSRF-Token': token },
  });
  if (response.ok || response.status === 401) return;
  if (response.status === 403) window.dispatchEvent(new Event('morrow:session-invalid'));
  throw new Error('退出未完成，请检查连接后重试。');
}
