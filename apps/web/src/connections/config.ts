export type Connections = {
  amapKey: string;
  baseURL: string;
  model: string;
  apiKey: string;
};

export const CONNECTIONS_KEY = 'morrow.connections.v1';
export type ConnectionScope = 'local' | 'session';

export const emptyConnections = (): Connections => ({ amapKey: '', baseURL: '', model: '', apiKey: '' });

export function normalizeConnections(value: unknown): Connections {
  if (!value || typeof value !== 'object') return emptyConnections();
  const record = value as Record<string, unknown>;
  return {
    amapKey: typeof record.amapKey === 'string' ? record.amapKey.trim() : '',
    baseURL: typeof record.baseURL === 'string' ? record.baseURL.trim() : '',
    model: typeof record.model === 'string' ? record.model.trim() : '',
    apiKey: typeof record.apiKey === 'string' ? record.apiKey.trim() : '',
  };
}

export function readSavedConnections(): { config: Connections; scope: ConnectionScope } {
  let stored: string | null = null;
  try { stored = window.sessionStorage?.getItem(CONNECTIONS_KEY) ?? null; } catch { /* Local settings may still be accessible. */ }
  const scope = stored === null ? 'local' : 'session';
  try {
    stored ??= window.localStorage.getItem(CONNECTIONS_KEY);
    return { config: stored ? normalizeConnections(JSON.parse(stored)) : emptyConnections(), scope };
  } catch {
    return { config: emptyConnections(), scope };
  }
}

export function readConnections(): Connections {
  return readSavedConnections().config;
}

export function writeConnections(config: Connections, scope: ConnectionScope = 'local'): void {
  const target = scope === 'session' ? window.sessionStorage : window.localStorage;
  const other = scope === 'session' ? window.localStorage : window.sessionStorage;
  const previous = target.getItem(CONNECTIONS_KEY);
  // Only switch storage after the new copy succeeds. A failed session write
  // must never fall back to persisting the new key.
  target.setItem(CONNECTIONS_KEY, JSON.stringify(normalizeConnections(config)));
  try {
    if (other?.getItem(CONNECTIONS_KEY) != null) other.removeItem(CONNECTIONS_KEY);
  } catch (error) {
    if (previous === null) target.removeItem(CONNECTIONS_KEY);
    else target.setItem(CONNECTIONS_KEY, previous);
    throw error;
  }
}

export function clearConnections(): void {
  let failed = false;
  for (const area of ['sessionStorage', 'localStorage'] as const) {
    try { window[area]?.removeItem(CONNECTIONS_KEY); } catch { failed = true; }
  }
  if (failed) throw new Error('CONNECTIONS_CLEAR_FAILED');
}

export function hasModel(config: Connections): boolean {
  const normalized = normalizeConnections(config);
  return Boolean(normalized.model && normalized.apiKey && !validateBaseURL(normalized.baseURL));
}

export function hasMap(config: Connections): boolean {
  return Boolean(normalizeConnections(config).amapKey);
}

/** HTTPS is allowed everywhere; plain HTTP is limited to loopback development endpoints. */
export function validateBaseURL(input: string): string | null {
  const raw = input.trim();
  if (!raw) return '请填写兼容接口的 Base URL。';
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return '请输入完整 URL，例如 https://api.example.com/v1。';
  }
  if (url.username || url.password) return 'Base URL 不能包含用户名或密码。';
  if (url.search || url.hash || raw.includes('?') || raw.includes('#')) return 'Base URL 不能包含查询参数或片段。';
  if (url.protocol === 'https:') return null;
  const host = url.hostname.toLowerCase();
  const loopback = host === 'localhost' || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(host);
  return url.protocol === 'http:' && loopback ? null : '仅允许 HTTPS；HTTP 只可用于 localhost 或回环地址。';
}
