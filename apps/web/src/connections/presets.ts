import type { Connections } from './config';

export type ModelPreset = {
  id: 'openai' | 'deepseek' | 'dashscope' | 'gemini' | 'ollama';
  label: string;
  baseURL: string;
  model: string;
  hint: string;
};

/**
 * Standard public OpenAI-compatible endpoints and model placeholders only.
 * Applying a preset NEVER fills an API key and NEVER makes a network request.
 */
export const MODEL_PRESETS: readonly ModelPreset[] = [
  { id: 'openai', label: 'OpenAI', baseURL: 'https://api.openai.com/v1', model: 'gpt-4o-mini', hint: '填入后可替换为你账户可用的模型' },
  { id: 'deepseek', label: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hint: 'DeepSeek 官方兼容接口' },
  { id: 'dashscope', label: '通义千问 DashScope', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', hint: '阿里云百炼 DashScope 兼容模式' },
  { id: 'gemini', label: 'Gemini 兼容端点', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash', hint: 'Google AI Studio OpenAI 兼容端点' },
  { id: 'ollama', label: '本机 Ollama', baseURL: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', hint: '本机回环 Ollama（需已在本地拉取该模型）' },
];

/**
 * Fill only Base URL and model placeholder. Never injects an API key.
 * Clears a previously entered key if the Base URL changes (prevents leaking a key across providers);
 * keeps an existing key only when the target Base URL is identical.
 */
export function applyModelPreset(current: Connections, presetId: string): Connections {
  const preset = MODEL_PRESETS.find(item => item.id === presetId);
  if (!preset) return { ...current };
  const sameEndpoint = current.baseURL.trim().replace(/\/+$/, '') === preset.baseURL.replace(/\/+$/, '');
  return {
    ...current,
    baseURL: preset.baseURL,
    model: preset.model,
    apiKey: sameEndpoint ? current.apiKey : '',
  };
}

const REASON_GUIDES: Record<string, string> = {
  LIVE_DISABLED: '真实调用未开启：在网关根目录 .env 中设置 LIVE_ENABLED=true，保存后重启 pnpm web:start。',
  QUOTA_UNCONFIRMED: '额度未确认：确认你的模型与高德账户额度可用后，在 .env 中设置 EXISTING_QUOTA_CONFIRMED=true 并重启网关。',
  MODEL_KEY_MISSING: '缺少模型凭据：在 .env 中填写 MORROW_MODEL_API_KEY（旧配置 AGNES_API_KEY 也兼容），并确保 MORROW_MODEL_BASE_URL 指向对应服务商。',
  MODEL_ENDPOINT_MISSING: '缺少模型接口地址：已配置模型 Key 但未填 Base URL，请在 .env 中补全 MORROW_MODEL_BASE_URL（例如 https://api.deepseek.com/v1）。',
  AMAP_KEY_MISSING: '缺少高德服务端 Key：在 .env 中填写 AMAP_WEB_KEY 以支持在线地点与路线查询；纯行程编辑与同步不需要此项。',
};

export type GatewayReasonGuide = { code: string; message: string };

/** Translate /api/health `reasons` codes into actionable Chinese .env guidance. Unknown codes are safely echoed. */
export function gatewayReasonGuides(reasons: readonly string[]): GatewayReasonGuide[] {
  const seen = new Set<string>();
  const out: GatewayReasonGuide[] = [];
  for (const raw of reasons) {
    if (typeof raw !== 'string') continue;
    const code = raw.trim();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    const message = Object.prototype.hasOwnProperty.call(REASON_GUIDES, code)
      ? REASON_GUIDES[code]!
      : `网关返回配置提示 ${code.replace(/[^A-Z0-9_]/gi, '').slice(0, 40) || 'UNKNOWN'}，请对照 .env.example 核对服务端环境变量。`;
    out.push({ code, message });
  }
  return out;
}

export function gatewayReadyForModel(health: { ready: boolean; reasons?: string[] } | null | undefined): boolean {
  return Boolean(health && health.ready && (!health.reasons || health.reasons.length === 0));
}

export function gatewaySummaryText(health: { ready: boolean; reasons?: readonly string[] }): string {
  const reasons = health.reasons ?? [];
  if (health.ready && reasons.length === 0) return '本机网关已就绪：模型、地图与开关均已满足在线调用条件。';
  return '本机网关可连接，但尚未满足在线调用条件；本地编辑、导入导出与已登录会话的同步仍可正常使用。';
}
