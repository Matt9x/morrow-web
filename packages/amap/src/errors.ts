export type AmapErrorCode =
  | 'MAP_UNAVAILABLE'
  | 'MAP_NETWORK'
  | 'MAP_AUTH_FAILED'
  | 'MAP_QUOTA_EXCEEDED'
  | 'MAP_RATE_LIMITED'
  | 'MAP_UPSTREAM'
  | 'MAP_BAD_RESPONSE'
  | 'MAP_NO_ROUTE'
  | 'CITY_CODE_UNKNOWN'
  | 'PLACE_COORDINATE_UNKNOWN'
  | 'INVALID_INPUT';

const messages: Record<AmapErrorCode, string> = {
  MAP_UNAVAILABLE: '高德地图服务未配置或未启用。',
  MAP_NETWORK: '网络连接失败，请检查网络或浏览器跨域（CORS）设置。',
  MAP_AUTH_FAILED: '高德地图 Key 配置无效或未获当前服务授权。',
  MAP_QUOTA_EXCEEDED: '高德地图请求额度或频率受限，请检查配额后重试。',
  MAP_RATE_LIMITED: '高德地图请求过于频繁，稍后重试。',
  MAP_UPSTREAM: '高德地图暂时无法提供结果。',
  MAP_BAD_RESPONSE: '高德地图返回了无法读取的数据。',
  MAP_NO_ROUTE: '高德地图没有返回可用路线。',
  CITY_CODE_UNKNOWN: '地点缺少高德公交城市代码，请重新搜索地点。',
  PLACE_COORDINATE_UNKNOWN: '地点坐标未知，请重新搜索地点。',
  INVALID_INPUT: '地图查询参数无效。',
};

export class AmapError extends Error {
  readonly code: AmapErrorCode;
  readonly retryable: boolean;
  readonly httpStatus?: number;
  readonly infoCode?: string;
  readonly upstreamStatus?: number;

  constructor(code: AmapErrorCode, options: { message?: string; retryable?: boolean; httpStatus?: number; infoCode?: string; upstreamStatus?: number } = {}) {
    super(options.message ?? messages[code]);
    this.name = 'AmapError';
    this.code = code;
    this.retryable = options.retryable ?? (code === 'MAP_NETWORK' || code === 'MAP_RATE_LIMITED' || code === 'MAP_UPSTREAM');
    this.httpStatus = options.httpStatus;
    this.infoCode = options.infoCode;
    this.upstreamStatus = options.upstreamStatus;
  }
}

export class NetworkError extends AmapError {
  constructor() {
    super('MAP_NETWORK');
    this.name = 'NetworkError';
  }
}

const AUTH_INFOCODES = new Set(['10001', '10002', '10005', '10006', '10008', '10009', '10010', '10011', '10012', '10013', '10014', '10015', '10016', '10050', '10051', '10052']);
const DAILY_QUOTA_INFOCODES = new Set(['10003', '10017', '10020', '10043']);
const QPS_INFOCODES = new Set(['10004', '10018', '10019', '10021', '10022', '10023', '10024', '10025', '10026', '10027', '10028', '10029', '10030', '10044', '10045', '10046', '10047', '10048', '10049', '10053', '10054', '10055', '10056', '10057']);

/** Never include AMap `info` or raw bodies in thrown errors: upstream echoes keys inside `info`. */
export function classifyAmapFailure(body: Record<string, unknown>, httpStatus?: number): AmapError {
  const infoCode = typeof body.infocode === 'string' || typeof body.infocode === 'number' ? String(body.infocode) : undefined;
  if (httpStatus === 401 || httpStatus === 403 || (infoCode && AUTH_INFOCODES.has(infoCode))) {
    return new AmapError('MAP_AUTH_FAILED', { infoCode, upstreamStatus: httpStatus });
  }
  if (httpStatus === 429 || (infoCode && QPS_INFOCODES.has(infoCode))) {
    return new AmapError('MAP_RATE_LIMITED', { infoCode, upstreamStatus: httpStatus });
  }
  if (infoCode && DAILY_QUOTA_INFOCODES.has(infoCode)) {
    return new AmapError('MAP_QUOTA_EXCEEDED', { infoCode, upstreamStatus: httpStatus });
  }
  return new AmapError('MAP_UPSTREAM', { infoCode, upstreamStatus: httpStatus, retryable: httpStatus !== undefined && httpStatus >= 500 });
}

export function isAmapError(error: unknown): error is AmapError {
  return error instanceof AmapError || Boolean(error && typeof error === 'object' && error instanceof Error && 'code' in error &&
    typeof (error as { code?: unknown }).code === 'string' && String((error as { code?: unknown }).code).startsWith('MAP_'));
}

export function errorCodeOf(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') return (error as { code: string }).code;
  if (error instanceof Error && /^[A-Z][A-Z0-9_]+$/.test(error.message)) return error.message;
  return 'UNKNOWN_ERROR';
}
