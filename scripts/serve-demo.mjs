import { createServer } from 'node:http';
import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const prefix = '/morrow-web/';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../apps/web/dist-demo');
await stat(resolve(root, 'index.html')).catch(() => { throw new Error('先运行 pnpm web:build:demo 生成静态演示。'); });
const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary', '.woff2': 'font/woff2', '.woff': 'font/woff',
};
const server = createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    if (!['GET', 'HEAD'].includes(request.method)) { response.writeHead(405, { allow: 'GET, HEAD' }).end(); return; }
    if (pathname === '/' || pathname === prefix.slice(0, -1)) { response.writeHead(302, { location: prefix }).end(); return; }
    if (!pathname.startsWith(prefix)) { response.writeHead(404).end(); return; }
    const file = await realpath(resolve(root, pathname.slice(prefix.length) || 'index.html'));
    const mime = types[extname(file)];
    if (!file.startsWith(root + sep) || !mime) { response.writeHead(404).end(); return; }
    const body = await readFile(file);
    response.writeHead(200, { 'content-type': mime, 'content-length': body.length, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'service-worker-allowed': prefix });
    response.end(request.method === 'HEAD' ? undefined : body);
  } catch { response.writeHead(404).end(); }
});
const port = Number(process.env.MORROW_DEMO_PORT ?? 4189);
server.listen(port, '127.0.0.1', () => console.log('Morrow demo http://127.0.0.1:' + port + prefix));
