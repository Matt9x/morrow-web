export type Connections = {
  amapKey: string;
  baseURL: string;
  model: string;
  apiKey: string;
};

const STORAGE_KEY = 'morrow.connections.v1';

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

export function readConnections(): Connections {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return stored ? normalizeConnections(JSON.parse(stored)) : emptyConnections();
  } catch {
    return emptyConnections();
  }
}

export function writeConnections(config: Connections): void {
  const value = normalizeConnections(config);
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
}

export function clearConnections(): void {
  window.localStorage.removeItem(STORAGE_KEY);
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
