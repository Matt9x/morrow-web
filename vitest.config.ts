import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vitest/config';
export default defineConfig({
  envDir: false,
  resolve: { alias: { '@': fileURLToPath(new URL('./apps/web/src', import.meta.url)), '@morrow/planner-engine': fileURLToPath(new URL('./packages/planner-engine/src/index.ts', import.meta.url)) } },
  test: {
    setupFiles: ['./scripts/no-external-network.mjs'],
    include: ['packages/amap/test/**/*.test.ts', 'packages/planner-engine/test/**/*.test.ts', 'packages/web-core/test/**/*.test.ts', 'packages/web-store/test/**/*.test.ts', 'services/planner-api/test/**/*.test.ts', 'apps/web/src/**/*.test.ts', 'apps/web/src/**/*.test.tsx'],
    environment: 'node', testTimeout: 15000, pool: 'forks', maxWorkers: 3,
  },
});
