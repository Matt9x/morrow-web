import Fastify from 'fastify';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, relative, resolve, sep } from 'node:path';
import type { StreamEvent } from '@morrow/protocol';
import { allLiveConfigured, loadConfig, maxBodyBytes, type ApiConfig, type Dependencies } from './config.ts';
import { createSessionSecurity, defaultHostAllowed, errorReply, requestOriginAllowed } from './security.ts';
import { createMapTransports, registerMapProxyRoutes } from './routes/map-proxy.ts';
import { registerSessionRoutes } from './routes/session.ts';
import { registerPlanRunRoutes } from './routes/plan-runs.ts';
import { registerSyncRoutes } from './routes/sync.ts';
import { PlannerStorage } from './storage.ts';

export { canEdit, domainContext, mergePrivateFields, projectForActor } from './sync-projection.ts';
export { loadConfig, runMapRequestCap } from './config.ts';
export type { ApiConfig } from './config.ts';
export type RunEvent = StreamEvent;

export async function createApp(config: ApiConfig = {}, deps: Dependencies = {}) {
  const cfg = loadConfig(config);
  const now = deps.now ?? Date.now;
  const secrets = [cfg.modelApiKey, cfg.amapWebKey, cfg.amapSecurityCode, cfg.instanceCode];
  const loggerOptions = cfg.logger === false ? false as const : {
    level: cfg.logLevel ?? 'warn',
    redact: { paths: ['req.headers.authorization', 'req.headers.cookie', 'req.headers.x-csrf-token', 'req.headers["set-cookie"]'], censor: '[redacted]' },
  };
  const app = Fastify({ logger: loggerOptions, bodyLimit: maxBodyBytes, trustProxy: false, requestIdHeader: 'x-request-id' });
  const runs = new Map<string, { owner: string; controller: AbortController }>();
  const storage = new PlannerStorage(cfg.storagePath ?? ':memory:', now);
  let closing = false;

  const modelConfigured = Boolean(cfg.modelApiKey && cfg.modelBaseUrl);
  const mapConfigured = Boolean(cfg.amapWebKey);
  const live = allLiveConfigured(cfg);

  const security = createSessionSecurity({ app, cfg, storage, now, secrets });
  const mapTransports = createMapTransports({ cfg, config, deps, now, live });

  app.addHook('onRequest', async (req, reply) => {
    const host = String(req.headers.host ?? '');
    if (!defaultHostAllowed(host, cfg)) return errorReply(reply, 403, 'HOST_NOT_ALLOWED', 'This host is not allowed.');
    reply.header('x-request-id', String(req.id));
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!requestOriginAllowed(req)) return errorReply(reply, 403, 'ORIGIN_NOT_ALLOWED', 'Request origin is not allowed.');
      const emptyLogout = req.method === 'DELETE' && req.url === '/api/session' && !req.headers['content-type'] &&
        !req.headers['transfer-encoding'] && Number(req.headers['content-length'] ?? 0) === 0;
      if (!emptyLogout && req.url.startsWith('/api/') && req.headers['content-type']?.split(';')[0].trim() !== 'application/json' && !req.url.startsWith('/api/plan-runs/'))
        return errorReply(reply, 415, 'JSON_REQUIRED', 'Send a JSON request.');
    }
  });
  app.addHook('onResponse', async (req, reply) => {
    const elapsed = reply.elapsedTime;
    if (elapsed > 1500) req.log.warn({ method: req.method, path: req.url.split('?')[0], statusCode: reply.statusCode, durationMs: Math.round(elapsed) }, 'slow HTTP request');
  });

  app.addHook('preClose', async () => {
    closing = true;
    for (const run of runs.values()) run.controller.abort(new Error('server-shutdown'));
    security.flushSessionsOnClose();
  });
  app.addHook('onClose', async () => {
    security.flushSessionsOnClose();
    runs.clear();
    storage.close();
  });

  registerSessionRoutes(app, {
    cfg, live, modelConfigured, mapConfigured, now, storage,
    sessions: security.sessions, loginFailures: security.loginFailures,
    loadSessionById: security.loadSessionById, persistSession: security.persistSession, authorize: security.authorize,
    abortSessionRuns: id => {
      for (const run of runs.values()) if (run.owner === id) run.controller.abort(new Error('user-cancelled'));
    },
  });
  registerMapProxyRoutes(app, {
    cfg, live, mapConfigured, secrets, now,
    authorize: security.authorize, loadSessionById: security.loadSessionById, persistSession: security.persistSession,
    withMapSlot: security.withMapSlot, mapTransports,
  });
  registerPlanRunRoutes(app, {
    cfg, live, modelConfigured, mapConfigured, now, secrets, storage, runs, isClosing: () => closing,
    authorize: security.authorize, persistSession: security.persistSession, flushDirtySessions: security.flushDirtySessions,
    clearSessionFlushTimer: security.clearSessionFlushTimer, withMapSlot: security.withMapSlot, mapTransports, deps,
  });
  registerSyncRoutes(app, { authorize: security.authorize, storage, now });

  if (cfg.production) {
    const root = resolve(cfg.staticRoot ?? resolve(process.cwd(), 'apps/web/dist'));
    app.get('/*', async (req: any, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/_AMapService/')) return errorReply(reply, 404, 'NOT_FOUND', 'Not found.');
      let requested: string;
      try {
        requested = decodeURIComponent(String(req.url ?? '').split('?')[0] || '/').replace(/\\/g, '/');
        if (!requested.startsWith('/')) requested = `/${requested}`;
        if (requested.endsWith('/')) requested = `${requested}index.html`; // '/' and '/?view=rail' -> '/index.html'
      } catch { return errorReply(reply, 400, 'BAD_PATH', 'Invalid path.'); }
      // Resolve the decoded request path as-is (no posix.normalize) so '..' segments escaping the static root
      // are rejected with 404 instead of being clamped back onto /index.html or /sw.js.
      const target = resolve(root, `.${requested}`);
      if (!target.startsWith(`${root}${sep}`) && target !== resolve(root, 'index.html')) return errorReply(reply, 404, 'NOT_FOUND', 'Not found.');
      try {
        const info = await stat(target);
        const file = info.isFile() ? target : resolve(root, 'index.html');
        const fileInfo = info.isFile() ? info : await stat(file);
        const etag = `W/"${fileInfo.size.toString(16)}-${Math.trunc(fileInfo.mtimeMs).toString(16)}"`;
        // Derive the canonical path from the resolved file so dot segments, duplicate slashes, encoded characters
        // and case variants (on case-insensitive filesystems) all get the same cache policy.
        const rel = `/${relative(root, file).replace(/\\/g, '/')}`;
        const relLower = rel.toLowerCase();
        const ext = extname(file).toLowerCase();
        const isHtml = ext === '.html';
        const isPwaMetadata = ['/sw.js', '/manifest.webmanifest', '/pwa-manifest.json'].includes(relLower);
        const cacheControl = isHtml || isPwaMetadata ? 'no-cache' : relLower.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=86400';
        reply.header('ETag', etag).header('Cache-Control', cacheControl);
        if (req.headers['if-none-match'] && String(req.headers['if-none-match']).split(',').map(s => s.trim()).includes(etag)) {
          return reply.code(304).send();
        }
        const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8', '.json': 'application/json; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.glb': 'model/gltf-binary', '.webp': 'image/webp', '.woff2': 'font/woff2', '.woff': 'font/woff' };
        reply.type(types[ext] ?? 'application/octet-stream');
        reply.header('Content-Length', String(fileInfo.size));
        return reply.send(createReadStream(file));
      } catch { return errorReply(reply, 404, 'NOT_FOUND', 'Not found.'); }
    });
  }
  return app;
}

export async function startServer() {
  const config = loadConfig();
  if (config.allowLan && !config.instanceCode) throw new Error('LAN mode requires INSTANCE_CODE.');
  const storagePath = config.storagePath ?? resolve(process.cwd(), '.data/morrow.sqlite');
  const app = await createApp({ ...config, storagePath });
  const port = config.port ?? 4174;
  const host = config.host ?? (config.allowLan ? '0.0.0.0' : '127.0.0.1');
  await app.listen({ port, host });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'graceful shutdown started: aborting active runs');
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref?.();
    void app.close().then(() => process.exit(0), (error) => {
      app.log.error({ err: error }, 'graceful shutdown failed');
      process.exit(1);
    });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  return app;
}
