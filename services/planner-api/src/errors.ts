import { isAmapError } from '@morrow/amap';
import type { StopReason } from '@morrow/protocol';

export function errorCodeOf(error: unknown): string {
  if (error instanceof Error && error.message === 'deadline') return 'deadline';
  if (isAmapError(error) && error.code) return error.code;
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(code)) return code;
  }
  if (error instanceof Error && /^[A-Z][A-Z0-9_]*$/.test(error.message)) return error.message;
  return 'UNKNOWN_ERROR';
}

export function redactSecrets(value: string, secrets: Array<string | undefined>): string {
  let out = value;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) out = out.split(secret).join('[redacted]');
  }
  return out;
}

export function logError(error: unknown, secrets: Array<string | undefined> = []): Record<string, unknown> {
  if (error instanceof Error) {
    return { name: error.name, message: redactSecrets(error.message, secrets).slice(0, 500), code: errorCodeOf(error),
      stack: error.stack ? redactSecrets(error.stack, secrets).slice(0, 2000) : undefined };
  }
  return { message: redactSecrets(String(error), secrets).slice(0, 300), code: errorCodeOf(error) };
}

export type ClassifiedPlannerError = { stopReason: StopReason; errorCode: string; message: string; httpStatus: number };

export function classifyPlannerError(error: unknown): ClassifiedPlannerError {
  const code = errorCodeOf(error);
  if (code === 'deadline' || (error instanceof Error && error.name === 'TimeoutError')) {
    return { stopReason: 'timeout', errorCode: 'TIMEOUT', message: '规划超时，未确认的方案已丢弃。', httpStatus: 504 };
  }
  if (code === 'MAP_AUTH_FAILED') return { stopReason: 'server_error', errorCode: code, message: '高德地图 Key 无效或未授权服务端接口。', httpStatus: 503 };
  if (code === 'MAP_QUOTA_EXCEEDED') return { stopReason: 'server_error', errorCode: code, message: '高德地图当日配额已用尽，请检查配额或明日重试。', httpStatus: 429 };
  if (code === 'MAP_RATE_LIMITED' || code === 'MAP_RATE_LIMIT') return { stopReason: 'server_error', errorCode: 'MAP_RATE_LIMITED', message: '高德地图请求频率受限，请稍后重试。', httpStatus: 429 };
  if (code === 'MAP_NETWORK') return { stopReason: 'network_error', errorCode: code, message: '连接高德地图失败，请检查本机网络。', httpStatus: 503 };
  if (code === 'MAP_UNAVAILABLE') return { stopReason: 'server_error', errorCode: code, message: '地图服务未启用或未配置。', httpStatus: 503 };
  if (code.startsWith('MAP_')) return { stopReason: 'server_error', errorCode: code, message: '地图上游服务暂时无法提供结果。', httpStatus: 503 };
  if (code === 'CITY_CODE_UNKNOWN' || code === 'ROUTE_CITY_CODE_UNKNOWN')
    return { stopReason: 'server_error', errorCode: code, message: '地点缺少公交规划所需的城市代码。', httpStatus: 422 };
  if (code === 'REQUEST_CAP' || code === 'MAP_SESSION_LIMIT')
    return { stopReason: 'server_error', errorCode: code, message: '本次会话地图请求额度已达上限，请缩小调整范围或稍后再试。', httpStatus: 429 };

  if (code === 'MODEL_AUTH_FAILED') return { stopReason: 'server_error', errorCode: code, message: '模型服务鉴权失败，请检查服务端模型 Key 与接口权限。', httpStatus: 502 };
  if (code === 'MODEL_RATE_LIMITED') return { stopReason: 'server_error', errorCode: code, message: '模型服务请求频率受限，自动重试后仍未恢复。', httpStatus: 503 };
  if (code === 'MODEL_UPSTREAM') return { stopReason: 'server_error', errorCode: code, message: '模型上游服务暂时不可用，自动重试后仍未恢复。', httpStatus: 502 };
  if (code === 'MODEL_NETWORK') return { stopReason: 'network_error', errorCode: code, message: '无法连接模型服务，请检查网络与模型 Base URL。', httpStatus: 502 };

  const statusCode = error && typeof error === 'object'
    ? Number((error as { statusCode?: unknown; status?: unknown }).statusCode ?? (error as { status?: unknown }).status)
    : NaN;
  if (statusCode === 401 || statusCode === 403)
    return { stopReason: 'server_error', errorCode: 'MODEL_AUTH_FAILED', message: '模型服务鉴权失败，请检查服务端模型 Key 与接口权限。', httpStatus: 502 };
  if (statusCode === 429)
    return { stopReason: 'server_error', errorCode: 'MODEL_RATE_LIMITED', message: '模型服务请求频率受限，自动重试后仍未恢复。', httpStatus: 503 };
  if (Number.isFinite(statusCode) && statusCode >= 500)
    return { stopReason: 'server_error', errorCode: 'MODEL_UPSTREAM', message: '模型上游服务暂时不可用，自动重试后仍未恢复。', httpStatus: 502 };
  if (code === 'INCOMPLETE_STREAM')
    return { stopReason: 'server_error', errorCode: code, message: '模型流式响应提前中断，未确认的提案已丢弃。', httpStatus: 502 };
  if (error instanceof TypeError && /fetch failed|network|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|socket|terminated|other side closed/i.test(error.message))
    return { stopReason: 'network_error', errorCode: 'MODEL_NETWORK', message: '无法连接模型服务，请检查网络与模型 Base URL。', httpStatus: 502 };
  return { stopReason: 'system_error', errorCode: code === 'UNKNOWN_ERROR' ? 'PLANNER_ERROR' : code, message: '规划未完成，未确认的方案已丢弃。', httpStatus: 500 };
}
