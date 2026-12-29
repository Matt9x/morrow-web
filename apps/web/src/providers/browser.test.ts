import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSampleTrip } from '@morrow/web-core';
import { planInBrowser } from './browser';

afterEach(() => vi.unstubAllGlobals());

function sseResponse(chunks: unknown[]): Response {
  const encoder = new TextEncoder();
  const lines = [...chunks.map(c => `data: ${JSON.stringify(c)}\n\n`), 'data: [DONE]\n\n'].join('');
  return new Response(new ReadableStream({
    start(controller) { controller.enqueue(encoder.encode(lines)); controller.close(); },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

describe('browser direct planner retry recovery', () => {
  it('clears transient model failures after a successful retry so an intentional no-change reply does not throw old error', async () => {
    const doc = createSampleTrip('杭州', 1);
    const config = { amapKey: 'map-key', baseURL: 'https://model.invalid/v1', model: 'fixture-model', apiKey: 'model-key' };
    let modelAttempts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('https://model.invalid/')) {
        modelAttempts++;
        if (modelAttempts === 1) {
          return Response.json({ error: { message: 'bad gateway transient' } }, { status: 503, headers: { 'retry-after': '0' } });
        }
        // Retry succeeds over SSE: model reasonably concludes no itinerary change is needed.
        return sseResponse([
          { id: 'ok-1', object: 'chat.completion.chunk', created: 1, model: 'fixture-model', choices: [{ index: 0, delta: { role: 'assistant', content: '按现有安排即可，无需改动行程。' }, finish_reason: null }] },
          { id: 'ok-1', object: 'chat.completion.chunk', created: 1, model: 'fixture-model', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 } },
        ]);
      }
      throw new Error('unexpected external fetch: ' + url);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await planInBrowser(config, doc, '今天按原计划走可以吗', new AbortController().signal, () => undefined, () => undefined);
    expect(modelAttempts).toBe(2);
    expect(result.proposal.changes).toEqual([]);
    expect(result.reply).toContain('无需改动');
  });
});
