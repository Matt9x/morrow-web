import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkSession, createSession, needsInstanceCode, sessionFailureText, shouldPromptSessionForm } from './session.ts';

afterEach(() => vi.unstubAllGlobals());

describe('LAN session provider', () => {
  it('creates loopback sessions without code and never requires CSRF or stores code', async () => {
    const writes: Array<[string, string]> = [];
    vi.stubGlobal('localStorage', { setItem: (k: string, v: string) => writes.push([k, v]), getItem: () => null, removeItem: () => undefined });
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ csrfToken: 'csrf-1', actorId: 'actor_abc' }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await createSession('');
    expect(result).toEqual({ ok: true, session: { csrfToken: 'csrf-1', actorId: 'actor_abc' } });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/session');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect(JSON.parse(String(init.body))).toEqual({ code: '' });
    expect((init.headers as Record<string, string>)['X-CSRF-Token']).toBeUndefined();
    expect(writes).toEqual([]);
  });

  it('submits INSTANCE_CODE and optional actorId, trimming actorId and omitting empty actorId', async () => {
    const bodies: unknown[] = [];
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return Response.json({ csrfToken: 'csrf-lan', actorId: 'alice' });
    });
    vi.stubGlobal('fetch', fetchMock);

    await createSession('lan-passphrase', '  alice  ');
    await createSession('lan-passphrase', '   ');
    expect(bodies).toEqual([
      { code: 'lan-passphrase', actorId: 'alice' },
      { code: 'lan-passphrase' },
    ]);
  });

  it('maps 401 SESSION_CODE_INVALID / SESSION_REQUIRED / SESSION_EXPIRED to promptable Chinese guidance', async () => {
    for (const code of ['SESSION_CODE_INVALID', 'SESSION_REQUIRED', 'SESSION_EXPIRED']) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: { code, message: 'unauthorized' } }, { status: 401 })));
      const result = await createSession('');
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(needsInstanceCode(result.failure.code)).toBe(true);
      expect(shouldPromptSessionForm(result.failure)).toBe(true);
      expect(sessionFailureText(result.failure).length).toBeGreaterThan(5);
      if (code === 'SESSION_CODE_INVALID') expect(sessionFailureText(result.failure)).toContain('INSTANCE_CODE');
    }
  });

  it('explains 429 SESSION_CODE_RATE_LIMIT with retry-after seconds or minutes', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ error: { code: 'SESSION_CODE_RATE_LIMIT', message: 'Too many attempts' } }),
      { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '45' } },
    )));
    const result = await createSession('bad-code');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure.code).toBe('SESSION_CODE_RATE_LIMIT');
    expect(result.failure.retryAfterSeconds).toBe(45);
    expect(shouldPromptSessionForm(result.failure)).toBe(true);
    expect(sessionFailureText(result.failure)).toContain('限流');
    expect(sessionFailureText(result.failure)).toContain('45 秒');
    expect(sessionFailureText({ ...result.failure, retryAfterSeconds: 300 })).toContain('5 分钟');
    expect(sessionFailureText({ ...result.failure, retryAfterSeconds: null })).toContain('稍后');
  });

  it('explains INVALID_ACTOR_ID and stays silent (no auto-prompt) when gateway is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: { code: 'INVALID_ACTOR_ID' } }, { status: 400 })));
    const invalidActor = await createSession('code', 'bad space');
    expect(invalidActor.ok).toBe(false);
    if (!invalidActor.ok) {
      expect(invalidActor.failure.code).toBe('INVALID_ACTOR_ID');
      expect(sessionFailureText(invalidActor.failure)).toContain('成员标识');
      expect(shouldPromptSessionForm(invalidActor.failure)).toBe(false);
    }

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed https://internal-host:4174/api/session?x=1')));
    const offline = await createSession('');
    expect(offline.ok).toBe(false);
    if (!offline.ok) {
      expect(offline.failure.status).toBe(0);
      expect(offline.failure.code).toBe('NETWORK_ERROR');
      expect(sessionFailureText(offline.failure)).not.toContain('internal-host');
      expect(shouldPromptSessionForm(offline.failure)).toBe(false);
    }
  });

  it('covers full LAN login sequence: loopback 401 -> wrong code 401 -> 429 -> valid code without persisting code', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => { storage.set(k, String(v)); },
      removeItem: (k: string) => { storage.delete(k); },
    });
    const responses: Array<{ status: number; body: unknown; headers?: Record<string, string> }> = [
      { status: 401, body: { error: { code: 'SESSION_CODE_INVALID' } } },
      { status: 401, body: { error: { code: 'SESSION_CODE_INVALID' } } },
      { status: 429, body: { error: { code: 'SESSION_CODE_RATE_LIMIT' } }, headers: { 'Retry-After': '120' } },
      { status: 200, body: { csrfToken: 'csrf-lan-ok', actorId: 'bob' } },
    ];
    const seenBodies: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      seenBodies.push(JSON.parse(String(init.body)));
      const next = responses.shift()!;
      return new Response(JSON.stringify(next.body), {
        status: next.status, headers: { 'Content-Type': 'application/json', ...(next.headers ?? {}) },
      });
    }));

    const auto = await createSession('');
    expect(!auto.ok && shouldPromptSessionForm(auto.failure)).toBe(true);
    const wrong = await createSession('wrong-one', 'bob');
    expect(!wrong.ok && wrong.failure.code === 'SESSION_CODE_INVALID').toBe(true);
    const limited = await createSession('wrong-two', 'bob');
    expect(!limited.ok && limited.failure.status === 429).toBe(true);
    if (!limited.ok) expect(sessionFailureText(limited.failure)).toContain('2 分钟');
    const ok = await createSession('correct-lan-code', 'bob');
    expect(ok.ok && ok.session.csrfToken === 'csrf-lan-ok').toBe(true);
    expect(seenBodies).toEqual([
      { code: '' }, { code: 'wrong-one', actorId: 'bob' }, { code: 'wrong-two', actorId: 'bob' }, { code: 'correct-lan-code', actorId: 'bob' },
    ]);
    expect([...storage.values()].join('')).not.toContain('correct-lan-code');
  });
});

describe('checkSession (GET /api/session read-only probe)', () => {
  it('parses authenticated cookie session via GET without body or CSRF and without incrementing errors', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ authenticated: true, csrfToken: 'csrf-cookie', actorId: 'alice', localRequest: false }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await checkSession();
    expect(result).toEqual({ authenticated: true, csrfToken: 'csrf-cookie', actorId: 'alice', localRequest: false });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/session');
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('same-origin');
    expect(init.body).toBeUndefined();
    expect((init.headers as Record<string, string> | undefined)?.['X-CSRF-Token']).toBeUndefined();
  });

  it('parses unauthenticated LAN (requiresCode:true) vs loopback (requiresCode:false) probes', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ authenticated: false, requiresCode: true, localRequest: false }))
      .mockResolvedValueOnce(Response.json({ authenticated: false, requiresCode: false, localRequest: true })));

    expect(await checkSession()).toEqual({ authenticated: false, requiresCode: true, localRequest: false });
    expect(await checkSession()).toEqual({ authenticated: false, requiresCode: false, localRequest: true });
  });

  it('allows empty-code createSession to switch actorId on loopback and returns null on network/non-OK failure', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ csrfToken: 'csrf-local-switch', actorId: 'editor-chen' }))
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValueOnce(Response.json({ error: { code: 'HOST_NOT_ALLOWED' } }, { status: 403 }));
    vi.stubGlobal('fetch', fetchMock);

    const switched = await createSession('', 'editor-chen');
    expect(switched.ok && switched.session.actorId === 'editor-chen').toBe(true);
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1].body))).toEqual({ code: '', actorId: 'editor-chen' });

    expect(await checkSession()).toBeNull(); // network failure -> graceful null, never throws
    expect(await checkSession()).toBeNull(); // non-OK response -> null
  });

  it('handles legacy POST-shaped session mocks (missing authenticated field) via requiresCode:false fallback', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ csrfToken: 'legacy-mock-token' })));
    const result = await checkSession();
    expect(result).toEqual({ authenticated: false, requiresCode: false, localRequest: false });
  });
});


it('logout is a credentialed CSRF-protected DELETE without an instance code', async () => {
  const { endSession } = await import('./session');
  const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ authenticated: false }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  vi.stubGlobal('fetch', fetchMock);
  await endSession('current'); await endSession('expired');
  expect(fetchMock.mock.calls[0]).toEqual(['/api/session', {
    method: 'DELETE', credentials: 'same-origin', redirect: 'error', headers: { 'X-CSRF-Token': 'current' },
  }]);
});
