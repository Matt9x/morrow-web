import type Fastify from 'fastify';
import { randomBytes } from 'node:crypto';
import { SESSION_COOKIE, sessionTtlMs, type ApiConfig } from '../config.ts';
import type { PlannerStorage } from '../storage.ts';
import {
  ACTOR_ID_PATTERN, boundedSet, defaultSessionActorId, digest, errorReply, isLocalHost, isLoopbackAddress, isPrivateAddress,
  parseCookies, safeEqual, sessionCookie, type Session,
} from '../security.ts';

type SessionRoutesOptions = {
  cfg: ApiConfig; live: boolean; modelConfigured: boolean; mapConfigured: boolean; now: () => number;
  storage: PlannerStorage;
  sessions: Map<string, Session>;
  loginFailures: Map<string, { count: number; windowStart: number }>;
  loadSessionById: (id: string) => Session | undefined;
  persistSession: (session: Session) => void;
  authorize: (req: any, reply: any) => { id: string; session: Session } | null;
  abortSessionRuns: (id: string) => void;
};

export function registerSessionRoutes(app: ReturnType<typeof Fastify>, opts: SessionRoutesOptions): void {
  const { cfg, live, modelConfigured, mapConfigured, now, storage, sessions, loginFailures, loadSessionById, persistSession } = opts;

  app.get('/api/health', async () => {
    const reasons = [];
    if (!cfg.liveEnabled) reasons.push('LIVE_DISABLED');
    if (!cfg.quotaConfirmed) reasons.push('QUOTA_UNCONFIRMED');
    if (!modelConfigured) reasons.push('MODEL_KEY_MISSING');
    if (cfg.modelApiKey && !cfg.modelBaseUrl) reasons.push('MODEL_ENDPOINT_MISSING');
    if (!mapConfigured) reasons.push('AMAP_KEY_MISSING');
    return { ready: reasons.length === 0, serverAvailable: true, modelConfigured, mapConfigured, liveEnabled: cfg.liveEnabled === true, quotaConfirmed: cfg.quotaConfirmed === true, model: cfg.modelId, reasons };
  });
  app.get('/api/client-config', async () => ({ amapJsKey: live ? cfg.amapJsKey ?? null : null, amapServiceHost: '/_AMapService' }));

  // Idempotent, read-only session probe: lets returning LAN browsers reuse their HttpOnly cookie on page reload
  // without sending an empty POST that fails code validation, returns 401 and increments loginFailures toward a 429 lockout.
  app.get('/api/session', async (req: any, reply: any) => {
    const host = String(req.headers.host ?? '');
    const remoteIp = String(req.ip ?? '');
    const bridgeTrustedLocal = cfg.trustContainerProxy === true && cfg.allowLan !== true && isPrivateAddress(remoteIp);
    const localRequest = isLocalHost(host) && (isLoopbackAddress(remoteIp) || bridgeTrustedLocal);
    reply.header('cache-control', 'no-store');
    const raw = parseCookies(String(req.headers.cookie ?? ''))[SESSION_COOKIE];
    if (raw) {
      const id = digest(raw);
      const session = loadSessionById(id);
      if (session && session.expiresAt > now()) {
        return { authenticated: true, csrfToken: session.csrf, actorId: session.actorId, localRequest,
          defaultActor: session.actorId === defaultSessionActorId(session.ownerScope) };
      }
      sessions.delete(id);
      storage.deleteSession(id);
    }
    return { authenticated: false, requiresCode: !localRequest, localRequest };
  });

  app.delete('/api/session', async (req: any, reply: any) => {
    reply.header('cache-control', 'no-store');
    const auth = opts.authorize(req, reply); if (!auth) return;
    storage.deleteSession(auth.id);
    sessions.delete(auth.id);
    opts.abortSessionRuns(auth.id);
    reply.header('set-cookie', sessionCookie('', cfg.production === true));
    return { authenticated: false };
  });

  app.post('/api/session', async (req: any, reply: any) => {
    const ip = String(req.ip ?? 'unknown');
    const host = String(req.headers.host ?? '');
    const cookies = parseCookies(String(req.headers.cookie ?? ''));
    const suppliedCode = typeof req.body?.code === 'string' && req.body.code ? req.body.code : undefined;
    const validSharedCode = Boolean(suppliedCode && cfg.instanceCode && safeEqual(suppliedCode, cfg.instanceCode));
    if (req.body?.actorId !== undefined && (typeof req.body.actorId !== 'string' || !ACTOR_ID_PATTERN.test(req.body.actorId))) {
      return errorReply(reply, 400, 'INVALID_ACTOR_ID', 'actorId must be 1-80 alphanumeric, dash or underscore characters.');
    }
    const requestedActorId = typeof req.body?.actorId === 'string' ? req.body.actorId : undefined;
    const remoteIp = String(req.ip ?? '');
    // Bridge-gateway peer IP (e.g. 172.17.0.1) counts as local ONLY when explicitly enabled by compose
    // (TRUST_CONTAINER_PROXY=true) AND the server is not exposed in LAN mode (ALLOW_LAN=false) AND Host is loopback.
    const bridgeTrustedLocal = cfg.trustContainerProxy === true && cfg.allowLan !== true && isPrivateAddress(remoteIp);
    const localRequest = isLocalHost(host) && (isLoopbackAddress(remoteIp) || bridgeTrustedLocal);
    const limit = Math.max(2, Math.floor(cfg.sessionAttemptLimit ?? 8));
    const windowMs = cfg.sessionAttemptWindowMs ?? 600_000;
    const bucket = loginFailures.get(ip);
    if (bucket && now() - bucket.windowStart >= windowMs) loginFailures.delete(ip);

    if (!localRequest) {
      const current = loginFailures.get(ip);
      if (current && current.count >= limit && now() - current.windowStart < windowMs) {
        reply.header('retry-after', Math.ceil((windowMs - (now() - current.windowStart)) / 1000));
        return errorReply(reply, 429, 'SESSION_CODE_RATE_LIMIT', 'Too many invalid access code attempts. Try again later.');
      }
      if (!cfg.allowLan || !cfg.instanceCode || !validSharedCode) {
        const entry = loginFailures.get(ip) ?? { count: 0, windowStart: now() };
        entry.count++;
        boundedSet(loginFailures, ip, entry, 10_000);
        req.log.warn({ ip, failures: entry.count }, 'invalid session access code');
        if (entry.count >= limit) {
          reply.header('retry-after', Math.ceil(windowMs / 1000));
          return errorReply(reply, 429, 'SESSION_CODE_RATE_LIMIT', 'Too many invalid access code attempts. Try again later.');
        }
        return errorReply(reply, 401, 'SESSION_CODE_INVALID', 'The session code is invalid.');
      }
    }
    loginFailures.delete(ip);
    if (sessions.size > 500) {
      for (const [id, session] of sessions) if (session.expiresAt <= now()) { sessions.delete(id); storage.deleteSession(id); }
      if (sessions.size > 500) return errorReply(reply, 503, 'SESSION_CAPACITY', 'Session capacity is temporarily full.');
    }
    const sid = randomBytes(32).toString('base64url'); const csrf = randomBytes(32).toString('base64url');
    // Encode a stable browser-owner secret alongside the random session id in ONE cookie value so existing
    // single-cookie clients keep working while re-authenticated sessions retain the same sync scope.
    const priorOwner = cookies[SESSION_COOKIE]?.split('.')[1];
    const ownerPart = priorOwner && /^[A-Za-z0-9_-]{40,64}$/.test(priorOwner) ? priorOwner : randomBytes(32).toString('base64url');
    const rawCookieValue = `${sid}.${ownerPart}`;
    const ownerScope = cfg.instanceCode ? `instance:${digest(cfg.instanceCode)}` : `owner:${digest(ownerPart)}`;
    const id = digest(rawCookieValue); const timestamp = now();
    const session: Session = {
      id, csrf, ownerScope, actorId: requestedActorId ?? defaultSessionActorId(ownerScope), createdAt: timestamp, expiresAt: timestamp + sessionTtlMs,
      places: new Map(), routes: new Map(), cache: new Map(), proxyWindowAt: timestamp, proxyRequests: 0, mapCalls: 0,
    };
    sessions.set(id, session);
    persistSession(session);
    reply.header('set-cookie', sessionCookie(rawCookieValue, cfg.production === true));
    reply.header('cache-control', 'no-store');
    return { csrfToken: csrf, actorId: session.actorId, defaultActor: session.actorId === defaultSessionActorId(ownerScope) };
  });
}
