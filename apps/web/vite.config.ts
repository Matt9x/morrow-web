import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';
import { morrowPwaPlugin } from './src/pwa/pwa-plugin.ts';

export default defineConfig({
  envDir: false,
  plugins: [react(), tailwindcss(), morrowPwaPlugin()],
  build: {
    license: { fileName: 'third-party-licenses.txt' },
    // React 运行时单独成 chunk：应用代码改动时用户仍可命中缓存的框架包，
    // 同时避免单个 chunk 超过 500 kB 的构建告警。
    rolldownOptions: {
      output: {
        // Stable city prefixes make the lazy scene boundary visible in network traces.
        chunkFileNames: chunk => /[/\\]island3d[/\\]kits[/\\]/.test(chunk.facadeModuleId ?? '')
          ? 'assets/island-[name]-[hash].js' : 'assets/[name]-[hash].js',
        codeSplitting: {
          groups: [
            { name: 'three-core', test: /three[\\/]build[\\/]three\.core/, priority: 6 },
            { name: 'three-render', test: /three[\\/]build[\\/]three\.module/, priority: 5 },
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 2 },
          ],
        },
      },
    },
  },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:4174',
      '/_AMapService': 'http://127.0.0.1:4174',
    },
  },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
});
