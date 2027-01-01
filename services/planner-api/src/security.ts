import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type Fastify from 'fastify';
import type { PlaceCandidate, RouteFact } from '@morrow/web-core';
import { z } from 'zod';
import { createSemaphore } from '@morrow/planner-engine';
import { SESSION_COOKIE, sessionTtlMs, type ApiConfig } from './config.ts';
import { logError } from './errors.ts';
import { factKey } from './route-query.ts';
import type { PlannerStorage } from './storage.ts';

export type Session = {
  id: string; csrf: string; ownerScope: string; actorId: string; createdAt: number; expiresAt: number;
  places: Map<string, PlaceCandidate>; routes: Map<string, RouteFact>; cache: Map<string, { expires: number; value: unknown }>;
  proxyWindowAt: number; proxyRequests: number; mapCalls: number;
};

export function digest(value: string): string { return createHash('sha256').update(value).digest('hex'); }
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(digest(a), 'hex'); const right = Buffer.from(digest(b), 'hex');
  return timingSafeEqual(left, right);
}
export function errorReply(reply: any, status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  const requestId = String(reply.request?.id ?? '');
  return reply.code(status).type('application/json').send({ error: { code, message, ...(requestId ? { requestId } : {}) }, ...extra });
}
export function boundedSet<K, V>(map: Map<K, V>, key: K, value: V, max: number) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value!);
}
export function sessionCookie(value: string, production: boolean) {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${value ? Math.floor(sessionTtlMs / 1000) : 0}${production ? '; Secure' : ''}`;
}
export function parseCookies(header = ''): Record<string, string> {
  const result: Record<string, string> = {};
  for (const part of header.split(';')) { const i = part.indexOf('='); if (i > 0) { const value = part.slice(i + 1).trim(); try { result[part.slice(0, i).trim()] = decodeURIComponent(value); } catch { result[part.slice(0, i).trim()] = ''; } } }
  return result;
}
export function isLoopbackAddress(address: string): boolean {
  const clean = address.replace(/^::ffff:/, '');
  return clean === '127.0.0.1' || clean === '::1';
}
export function isPrivateAddress(address: string): boolean {
  const clean = address.replace(/^::ffff:/, '').toLowerCase();
  if (isIP(clean) === 4) {
    const octets = clean.split('.').map(Number);
    return octets[0] === 10 || (octets[0] === 172 && octets[1]! >= 16 && octets[1]! <= 31) ||
      (octets[0] === 192 && octets[1] === 168) || (octets[0] === 169 && octets[1] === 254);
  }
  return isIP(clean) === 6 && (clean.startsWith('fe80:') || /^f[cd][0-9a-f]{2}:/.test(clean));
}
export const defaultSessionActorId = (ownerScope: string) => `actor_${digest(ownerScope).slice(0, 20)}`;
export const ACTOR_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

export function isLocalHost(host: string) {
  const value = host.toLowerCase().replace(/:\d+$/, '');
  return value === 'localhost' || value === '127.0.0.1' || value === '[::1]';
}
export function isPrivateLanHost(host: string) {
  const hostname = host.toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (isLocalHost(hostname)) return true;
  if (isIP(hostname) === 4) {
    const octets = hostname.split('.').map(Number);
    return octets[0] === 10 || octets[0] === 127 || (octets[0] === 172 && octets[1]! >= 16 && octets[1]! <= 31) || (octets[0] === 192 && octets[1] === 168) || (octets[0] === 169 && octets[1] === 254);
  }
  return isIP(hostname) === 6 && (hostname === '::1' || hostname.startsWith('fe80:') || /^f[cd][0-9a-f]{2}:/.test(hostname));
}
export function defaultHostAllowed(host: string, cfg: ApiConfig) {
  if (cfg.allowedHosts?.length) return cfg.allowedHosts.some((item) => item.toLowerCase() === host.toLowerCase());
  return isLocalHost(host) || (cfg.allowLan === true && isPrivateLanHost(host));
}
export function requestOriginAllowed(req: any) {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    return parsed.host.toLowerCase() === String(req.headers.host ?? '').toLowerCase();
  } catch { return false; }
}

export const conversationMessageSchema = z.object({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(4000) }).strict();

export async function withTimeout<T>(seconds: number, requestSignal: AbortSignal, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort(requestSignal.reason);
  if (requestSignal.aborted) controller.abort(requestSignal.reason);
  requestSignal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error('deadline')), seconds * 1000);
  timer.unref?.();
  try {
    controller.signal.throwIfAborted();
    return await new Promise<T>((resolve, reject) => {
      const cancelled = () => reject(controller.signal.reason);
      controller.signal.addEventListener('abort', cancelled, { once: true });
      Promise.resolve().then(() => action(controller.signal)).then(resolve, reject)
        .finally(() => controller.signal.removeEventListener('abort', cancelled));
    });
  } finally { clearTimeout(timer); requestSignal.removeEventListener('abort', abort); }
}

export function disconnectSignal(req: any, reply: any) {
  const controller = new AbortController();
  req.raw.once('aborted', () => controller.abort(new Error('client-disconnected')));
  reply.raw.once('close', () => { if (!reply.raw.writableEnded) controller.abort(new Error('client-disconnected')); });
  return controller.signal;
}

export type SessionSecurity = ReturnType<typeof createSessionSecurity>;

export function createSessionSecurity(opts: { app: ReturnType<typeof Fastify>; cfg: ApiConfig; storage: PlannerStorage; now: () => number; secrets: Array<string | undefined> }) {
  const { app, cfg, storage, now, secrets } = opts;

  const sessions = new Map<string, Session>();

  const mapSemaphore = createSemaphore(3);
  const dirtySessions = new Set<Session>();
  let sessionFlushTimer: ReturnType<typeof setTimeout> | null = null;
  const loginFailures = new Map<string, { count: number; windowStart: number }>();

  const mapLimit = Number.isSafeInteger(cfg.mapSessionLimit) && cfg.mapSessionLimit! > 0 ? cfg.mapSessionLimit! : 200;

  function persistSession(session: Session) {
    dirtySessions.delete(session);
    // A debounced flush or an in-flight map/planner response can arrive after logout.
    if (sessions.get(session.id) !== session || session.expiresAt <= now()) return;
    try {
      storage.saveSession({
        id: session.id, csrf: session.csrf, ownerScope: session.ownerScope, actorId: session.actorId,
        createdAt: session.createdAt, expiresAt: session.expiresAt,
        places: [...session.places.values()].slice(-500), routes: [...session.routes.values()].slice(-500), mapCalls: session.mapCalls,
      });
    } catch (error) { app.log.warn({ err: logError(error, secrets) }, 'failed to persist session'); }
  }
  function flushDirtySessions() {
    if (!dirtySessions.size) return;
    for (const session of [...dirtySessions]) persistSession(session);
  }
  function scheduleSessionPersist(session: Session) {
    dirtySessions.add(session);
    if (!sessionFlushTimer) {
      sessionFlushTimer = setTimeout(() => { sessionFlushTimer = null; flushDirtySessions(); }, 500);
      sessionFlushTimer.unref?.();
    }
  }

  async function withMapSlot<T>(session: Session, signal: AbortSignal, action: () => Promise<T>): Promise<T> {
    return mapSemaphore.run(signal, async () => {
      try {
        if (session.mapCalls >= mapLimit) throw new Error('MAP_SESSION_LIMIT');
        session.mapCalls++;
        return await action();
      } finally {
        // Debounced batch write instead of rewriting the whole SQLite session after every upstream request.
        scheduleSessionPersist(session);
      }
    });
  }

  function loadSessionById(id: string): Session | undefined {
    const cached = sessions.get(id);
    if (cached) return cached.expiresAt > now() ? cached : undefined;
    const stored = storage.loadSession(id);
    if (!stored || stored.expiresAt <= now()) { if (stored) storage.deleteSession(id); return undefined; }
    const session: Session = {
      id: stored.id, csrf: stored.csrf, ownerScope: stored.ownerScope, actorId: stored.actorId,
      createdAt: stored.createdAt, expiresAt: stored.expiresAt,
      places: new Map(stored.places.map(p => [p.id, p])), routes: new Map(stored.routes.map(r => [factKey(r), r])),
      cache: new Map(), proxyWindowAt: now(), proxyRequests: 0, mapCalls: stored.mapCalls,
    };
    sessions.set(id, session);
    return session;
  }

  function authorize(req: any, reply: any, requireCsrf = true): { id: string; session: Session } | null {
    const raw = parseCookies(String(req.headers.cookie ?? ''))[SESSION_COOKIE];
    if (!raw) { errorReply(reply, 401, 'SESSION_REQUIRED', 'Open a local session first.'); return null; }
    const id = digest(raw); const session = loadSessionById(id);
    if (!session || session.expiresAt <= now()) { sessions.delete(id); storage.deleteSession(id); errorReply(reply, 401, 'SESSION_EXPIRED', 'The session expired.'); return null; }
    if (requireCsrf) {
      const token = String(req.headers['x-csrf-token'] ?? '');
      if (!token || !safeEqual(token, session.csrf)) { errorReply(reply, 403, 'CSRF_INVALID', 'Refresh the session token and retry.'); return null; }
    }
    return { id, session };
  }

  function clearSessionFlushTimer() {
    if (sessionFlushTimer) { clearTimeout(sessionFlushTimer); sessionFlushTimer = null; }
  }
  function flushSessionsOnClose() {
    clearSessionFlushTimer();
    flushDirtySessions();
  }

  return { sessions, loginFailures, persistSession, flushDirtySessions, clearSessionFlushTimer, flushSessionsOnClose, loadSessionById, authorize, withMapSlot };
}
