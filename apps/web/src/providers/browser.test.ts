import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSampleTrip, createTripDocument } from '@morrow/web-core';
import { runPlanner, type PlannerResult } from '@morrow/planner-engine';
import { planInBrowser } from './browser';

vi.mock('@morrow/planner-engine', async importOriginal => {
  const planner = await importOriginal<typeof import('@morrow/planner-engine')>();
  return { ...planner, runPlanner: vi.fn(planner.runPlanner) };
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function sseResponse(chunks: unknown[]): Response {
  const encoder = new TextEncoder();
  const lines = [...chunks.map(c => `data: ${JSON.stringify(c)}\n\n`), 'data: [DONE]\n\n'].join('');
  return new Response(new ReadableStream({
    start(controller) { controller.enqueue(encoder.encode(lines)); controller.close(); },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const config = { amapKey: 'map-key', baseURL: 'https://model.invalid/v1', model: 'fixture-model', apiKey: 'model-key' };
const noop = () => undefined;
function emptyResult(): PlannerResult {
  const validation = { status: 'DRAFT' as const, findings: [] };
  return {
    proposal: { id: 'sample', baseRevision: 0, createdAt: '2030-01-01T00:00:00Z', expiresAt: '2030-01-01T00:10:00Z',
      summary: '无变更', changes: [], sources: [], validation },
    validation, alternatives: [], reply: '无变更', clarifications: [], trace: [],
  };
}

describe('browser planner and gateway parity', () => {
  it('merges SDK headers, strips private data, displays nine tool labels and retains repair status in order', async () => {
    const doc = createSampleTrip('杭州', 1);
    doc.core.privateNotes.push({ id: 'n', tripId: doc.core.trip.id, creatorId: doc.core.trip.creatorId, version: 1, visitId: null, body: 'PRIVATE_NOTE' });
    doc.visitDetails[doc.core.visits[0]!.id]!.booking = { category: 'transit', confirmedAt: null, trainCode: 'PRIVATE_CODE', remark: null };
    const send = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({}));
    vi.stubGlobal('fetch', send);
    const statuses: string[] = [];
    vi.mocked(runPlanner).mockImplementationOnce(async (input, options, _, stream) => {
      expect(JSON.stringify(input.document)).not.toMatch(/PRIVATE_NOTE|PRIVATE_CODE/);
      await options.fetch!('https://model.invalid/v1/chat/completions', {
        headers: new Headers({ 'X-SDK-Trace': '42', 'Content-Type': 'application/json;charset=utf-8', Authorization: 'not-the-configured-key' }),
      });
      for (const name of ['search_places', 'search_nearby', 'get_route', 'get_weather', 'get_place_details', 'compare_destinations',
        'evaluate_candidates', 'submit_plan', 'ask_clarification']) {
        stream!.onTool(name, 'start');
        stream!.onTool(name, 'result', true);
      }
      input.onStatus!('first_proposal_rejected', '首案未通过校验：步行超限');
      input.onStatus!('repair_lookup', '查询替代点');
      input.onStatus!('repair_finished', '已修正');
      return emptyResult();
    });
    const result = await planInBrowser(config, doc, '调整', new AbortController().signal, noop, message => statuses.push(message));
    const headers = new Headers(send.mock.calls[0]![1]?.headers);
    expect(headers.get('X-SDK-Trace')).toBe('42');
    expect(headers.get('Content-Type')).toBe('application/json;charset=utf-8');
    expect(headers.get('Authorization')).toBe('Bearer model-key');
    expect(send.mock.calls[0]![1]).toMatchObject({ credentials: 'omit', redirect: 'error', cache: 'no-store' });
    expect(statuses).toHaveLength(12);
    expect(new Set(statuses.slice(0, 9)).size).toBe(9);
    expect(result.statusEvents.map(item => item.status)).toEqual(['first_proposal_rejected', 'repair_lookup', 'repair_finished']);
    expect(result.statusEvents.map(item => item.message)).toEqual(statuses.slice(-3));
  });

  it('coalesces identical lookups across planning and repair and limits every map HTTP request to 3 concurrent and 3 QPS', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const starts: number[] = [];
    let active = 0;
    let peak = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      starts.push(performance.now());
      peak = Math.max(peak, ++active);
      await new Promise<void>(resolve => setTimeout(resolve, 1200));
      active--;
      return Response.json({ status: '1', pois: [] });
    }));
    vi.mocked(runPlanner).mockImplementationOnce(async input => {
      const search = (query: string) => input.searchPlaces('杭州', query, input.signal);
      const pending = Promise.all(['园', ' 园 ', '桥', '湖', '茶室'].map(search));
      await vi.advanceTimersByTimeAsync(5000);
      await pending;
      input.onStatus!('first_proposal_rejected', '超时');
      await search('园');
      return emptyResult();
    });
    await planInBrowser(config, createSampleTrip('杭州', 1), '调整', new AbortController().signal, noop, noop);
    expect(starts).toHaveLength(4);
    expect(peak).toBe(3);
    for (let i = 1; i < starts.length; i++) expect(starts[i]! - starts[i - 1]!).toBeGreaterThanOrEqual(333);
  });

  it('evicts failed lookups and cancels a queued retry without spending another map call', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const send = vi.fn(async () => Response.json({ status: '1', pois: [] }))
      .mockResolvedValueOnce(Response.json({ status: '0', infocode: '10001' }));
    vi.stubGlobal('fetch', send);
    const controller = new AbortController();
    vi.mocked(runPlanner).mockImplementationOnce(async input => {
      const search = (query: string) => input.searchPlaces('杭州', query, input.signal);
      await expect(search('园')).rejects.toThrow('授权');
      const retry = search('园');
      await vi.advanceTimersByTimeAsync(500);
      await expect(retry).resolves.toEqual([]);
      const queued = search('湖');
      controller.abort();
      await queued;
      return emptyResult();
    });
    await expect(planInBrowser(config, createSampleTrip('杭州', 1), '调整', controller.signal, noop, noop)).rejects.toThrow('取消');
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each([{ generate: true, cap: 100, timeout: 180_000 }, { generate: false, cap: 40, timeout: 90_000 }])(
    'bounds uncached calls to $cap within a $timeout ms run, sharing the budget with repair', async ({ generate, cap, timeout }) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      const deadlines = vi.spyOn(AbortSignal, 'timeout');
      const send = vi.fn(async () => Response.json({ status: '1', pois: [] }));
      vi.stubGlobal('fetch', send);
      const sample = createSampleTrip('杭州', 1);
      const doc = generate ? createTripDocument(sample.request) : sample;
      vi.mocked(runPlanner).mockImplementationOnce(async input => {
        const search = (query: string) => input.searchPlaces('杭州', query, input.signal);
        const pending = Promise.all(Array.from({ length: cap }, (_, i) => search(`园${i}`)));
        await vi.advanceTimersByTimeAsync(40_000);
        await pending;
        input.onStatus!('repair_lookup', '查替代点');
        await search('园0'); // cached even after hitting the cap
        await search('额外地点');
        return emptyResult();
      });
      await expect(planInBrowser(config, doc, '安排', new AbortController().signal, noop, noop)).rejects.toThrow('REQUEST_CAP');
      expect(deadlines).toHaveBeenCalledWith(timeout);
      expect(send).toHaveBeenCalledTimes(cap);
    });
});

describe('browser direct planner retry recovery', () => {
  it('clears transient model failures after a successful retry so an intentional no-change reply does not throw old error', async () => {
    const doc = createSampleTrip('杭州', 1);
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
