import { access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createApp } from '../services/planner-api/src/app.ts';

const staticRoot = fileURLToPath(new URL('../apps/web/dist/', import.meta.url));
await access(fileURLToPath(new URL('../apps/web/dist/index.html', import.meta.url))).catch(() => {
  throw new Error('请先从项目目录运行 pnpm web:build。');
});
const app = await createApp({
  production: true, staticRoot, host: '127.0.0.1', port: 4188, allowLan: false,
  allowedHosts: [], liveEnabled: false, quotaConfirmed: false,
  amapJsKey: '', amapWebKey: '', modelApiKey: '', amapSecurityCode: '', instanceCode: '',
});
try {
  console.log('向野家庭出游试用版：' + await app.listen({ port: 4188, host: '127.0.0.1' }));
} catch (error) {
  if (error.code !== 'EADDRINUSE') throw error;
  console.error('4188 端口已占用；若原试用服务仍在运行，请打开 http://127.0.0.1:4188/ 。');
  process.exitCode = 1;
}
