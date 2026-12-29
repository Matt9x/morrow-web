import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyConnections } from './config';
import { MODEL_PRESETS, applyModelPreset, gatewayReasonGuides, gatewayReadyForModel, gatewaySummaryText } from './presets';
import { clearConnections, validateBaseURL } from './config';

afterEach(() => vi.unstubAllGlobals());

describe('BYOK model presets and gateway health guides', () => {
  it('provides the five mainstream presets with valid Base URLs and non-empty model placeholders', () => {
    const ids = MODEL_PRESETS.map(item => item.id);
    expect(ids).toEqual(['openai', 'deepseek', 'dashscope', 'gemini', 'ollama']);
    for (const preset of MODEL_PRESETS) {
      expect(validateBaseURL(preset.baseURL)).toBeNull();
      expect(preset.model.trim().length).toBeGreaterThan(0);
      expect(preset.baseURL.startsWith('https://') || preset.id === 'ollama').toBe(true);
    }
    expect(MODEL_PRESETS.find(p => p.id === 'ollama')!.baseURL).toBe('http://127.0.0.1:11434/v1');
    expect(MODEL_PRESETS.find(p => p.id === 'dashscope')!.baseURL).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1');
  });

  it('applies presets filling only Base URL and model, never API keys, never network calls', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const blank = emptyConnections();
    for (const preset of MODEL_PRESETS) {
      const next = applyModelPreset(blank, preset.id);
      expect(next.baseURL).toBe(preset.baseURL);
      expect(next.model).toBe(preset.model);
      expect(next.apiKey).toBe('');
      expect(next.amapKey).toBe('');
    }

    // Switching provider with an existing key drops the old key so it is never sent to a new endpoint.
    const withKey = { ...blank, baseURL: 'https://api.openai.com/v1', model: 'old', apiKey: 'user-owned-key', amapKey: 'amap-user-key' };
    const deepseek = applyModelPreset(withKey, 'deepseek');
    expect(deepseek).toEqual({ ...withKey, baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: '' });
    expect(deepseek.amapKey).toBe('amap-user-key');

    // Re-applying same provider preset (identical endpoint) does not wipe the user's own key.
    const ollama = applyModelPreset({ ...blank, baseURL: 'http://127.0.0.1:11434/v1/', model: 'llama3', apiKey: 'local-ollama-key' }, 'ollama');
    expect(ollama.apiKey).toBe('local-ollama-key');
    expect(ollama.model).toBe('qwen2.5:7b');

    // Unknown preset id returns unchanged copy.
    expect(applyModelPreset(withKey, 'nonexistent')).toEqual(withKey);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('translates gateway health reasons into Chinese .env guidance and handles unknown/dedup codes', () => {
    const guides = gatewayReasonGuides([
      'LIVE_DISABLED', 'QUOTA_UNCONFIRMED', 'MODEL_KEY_MISSING', 'AMAP_KEY_MISSING',
      'LIVE_DISABLED', 'MODEL_ENDPOINT_MISSING', 'CUSTOM_REASON_<script>',
    ]);
    expect(guides).toHaveLength(6); // duplicate removed
    const byCode = Object.fromEntries(guides.map(g => [g.code, g.message]));
    expect(byCode.LIVE_DISABLED).toContain('LIVE_ENABLED=true');
    expect(byCode.LIVE_DISABLED).toContain('.env');
    expect(byCode.QUOTA_UNCONFIRMED).toContain('EXISTING_QUOTA_CONFIRMED=true');
    expect(byCode.MODEL_KEY_MISSING).toContain('MORROW_MODEL_API_KEY');
    expect(byCode.MODEL_KEY_MISSING).toContain('AGNES_API_KEY');
    expect(byCode.AMAP_KEY_MISSING).toContain('AMAP_WEB_KEY');
    expect(byCode.MODEL_ENDPOINT_MISSING).toContain('MORROW_MODEL_BASE_URL');
    expect(guides.at(-1)!.message).not.toContain('<script>');

    expect(gatewayReasonGuides([])).toEqual([]);
    expect(gatewaySummaryText({ ready: true, reasons: [] })).toContain('已就绪');
    expect(gatewaySummaryText({ ready: false, reasons: ['LIVE_DISABLED'] })).toContain('本地编辑');
    expect(gatewayReadyForModel({ ready: true, reasons: [] })).toBe(true);
    expect(gatewayReadyForModel({ ready: true, reasons: ['LIVE_DISABLED'] })).toBe(false);
  });

  it('clears connection keys from both localStorage and sessionStorage', () => {
    const localRemove = vi.fn();
    const sessionRemove = vi.fn();
    vi.stubGlobal('window', {
      localStorage: { removeItem: localRemove },
      sessionStorage: { removeItem: sessionRemove },
    });
    clearConnections();
    expect(localRemove).toHaveBeenCalledWith('morrow.connections.v1');
    expect(sessionRemove).toHaveBeenCalledWith('morrow.connections.v1');
  });
});
