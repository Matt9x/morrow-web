import { afterEach, describe, expect, it, vi } from 'vitest';
import { testConnections } from '../providers/browser';
import { emptyConnections } from './config';

const model = { ...emptyConnections(), baseURL: 'https://provider.invalid/v1', apiKey: 'unit-placeholder', model: 'test' };
const check = (signal = new AbortController().signal) => testConnections(model, signal);
afterEach(() => vi.unstubAllGlobals());

describe('manual connectivity diagnostics without external requests', () => {
  it('uses the project fetch guard until a test explicitly supplies a fixture', async () => {
    await expect(fetch('data:,local')).rejects.toThrow('EXTERNAL_NETWORK_DISABLED_IN_TESTS');
  });

  it('reports both configured services independently when one credential fails', async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ status:'0', infocode:'10001' }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'OK' } }] }));
    vi.stubGlobal('fetch', request);
    const result = await testConnections({ ...model, amapKey: 'map-placeholder' }, new AbortController().signal).catch(e => e);
    expect(result).toMatchObject({ code: 'auth' });
    expect(result.message).toMatch(/高德.*无效.*模型连接成功/);
    expect(result.message).not.toContain('placeholder');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([[401, 'auth'], [403, 'auth'], [404, 'endpoint'], [429, 'quota'], [503, 'endpoint']] as const)(
    'classifies HTTP %i without probing an accessible response or exposing its body', async (status, code) => {
      const request = vi.fn().mockResolvedValue(new Response('provider-diagnostic-canary', { status }));
      vi.stubGlobal('fetch', request);
      const result = await check().catch(error => error);
      expect(result).toMatchObject({ code });
      expect(result.message).not.toMatch(/provider-diagnostic-canary|unit-placeholder/);
      expect(request).toHaveBeenCalledTimes(1);
    });

  it('distinguishes a reachable cross-origin host and gives explicit gateway instructions', async () => {
    const request = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response(null, {status: 204}));
    vi.stubGlobal('fetch', request);
    const result = await check().catch(error => error);
    expect(result).toMatchObject({ code: 'cors' });
    expect(result.message).toMatch(/CORS.*Fastify.*pnpm web:start/);
    expect(request).toHaveBeenCalledTimes(2);
    const [url, init] = request.mock.calls[1]!;
    expect(new URL(url).origin).toBe('https://provider.invalid');
    expect(init).toMatchObject({ method: 'HEAD', mode: 'no-cors', credentials: 'omit', referrerPolicy: 'no-referrer' });
    expect(init.headers).toBeUndefined();
    expect(init.body).toBeUndefined();
    expect(JSON.stringify([url,init])).not.toContain(model.apiKey);
  });

  it('reports an unreachable model separately when even an anonymous request fails', async () => {
    const request = vi.fn().mockRejectedValue(new TypeError('network unavailable'));
    vi.stubGlobal('fetch', request);
    await expect(check()).rejects.toMatchObject({ code: 'endpoint', message: expect.stringContaining('模型端点不可达') });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('does not diagnose same-origin failures as CORS or probe after cancellation', async () => {
    const request = vi.fn().mockRejectedValue(new TypeError('network unavailable'));
    vi.stubGlobal('fetch', request);
    vi.stubGlobal('location', new URL(model.baseURL));
    await expect(check()).rejects.toMatchObject({ code: 'endpoint' });
    const stop = new AbortController();
    stop.abort();
    await expect(check(stop.signal)).rejects.toThrow(/取消/);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('keeps successful, malformed, and invalid AMap responses distinct', async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'OK' } }] }))
      .mockResolvedValueOnce(Response.json({ choices: [] }))
      .mockResolvedValueOnce(Response.json({ status: '0', infocode: '10001' }));
    vi.stubGlobal('fetch', request);
    await expect(check()).resolves.toContain('模型连接成功');
    await expect(check()).rejects.toMatchObject({ code: 'protocol' });
    await expect(testConnections({ ...emptyConnections(), amapKey: 'map-placeholder' }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'auth' });
    expect(request).toHaveBeenCalledTimes(3);
  });
});
