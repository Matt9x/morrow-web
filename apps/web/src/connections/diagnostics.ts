export type DiagnosticCode = 'auth' | 'endpoint' | 'cors' | 'quota' | 'protocol' | 'cancelled';

export class ConnectionIssue extends Error {
  readonly code: DiagnosticCode;
  constructor(code: DiagnosticCode, message: string) {
    super(message);
    this.code = code;
  }
}

export function modelFailure(status: number): ConnectionIssue {
  if (status === 401 || status === 403) return new ConnectionIssue('auth', '模型鉴权失败，密钥无效或没有该模型的访问权限。');
  if (status === 429) return new ConnectionIssue('quota', '模型请求受限，请检查额度或稍后再试。');
  if (status === 404 || status >= 500) return new ConnectionIssue('endpoint', `模型端点不可达（HTTP ${status}），请检查 Base URL、Model 和服务状态。`);
  return new ConnectionIssue('protocol', `模型请求失败（HTTP ${status}），请检查接口兼容性。`);
}

// Fetch hides CORS details. Only an explicit connection test probes the same
// provider's origin. Never replay the key, request body, URL path or query.
export async function diagnoseNetwork(service: '模型' | '高德', endpoint: string, signal: AbortSignal): Promise<ConnectionIssue> {
  const origin = new URL(endpoint).origin;
  signal.throwIfAborted();
  if (origin !== globalThis.location?.origin) {
    try {
      await fetch(origin + '/', {
        method: 'HEAD', mode: 'no-cors', credentials: 'omit', referrerPolicy: 'no-referrer',
        cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
      });
      return new ConnectionIssue('cors', `${service}服务可达，浏览器可能受到 CORS 拦截。可在控制台核对。改用本地 Fastify 网关时，先配置并启用网关，再运行 pnpm web:build 和 pnpm web:start，打开 127.0.0.1:4174。网关使用自己的密钥。`);
    } catch {
      signal.throwIfAborted();
    }
  }
  return new ConnectionIssue('endpoint', `${service}端点不可达，请检查网络、地址和服务状态。`);
}
