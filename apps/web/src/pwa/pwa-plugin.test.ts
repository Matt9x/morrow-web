import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { buildServiceWorkerScript, createPwaBuildManifest, type PwaBuildManifest } from './pwa-plugin.ts';

function syntheticBundle(htmlBase = '/') {
  return {
    'index.html': {
      type: 'asset', fileName: 'index.html',
      source: `<html><head><link rel="stylesheet" href="${htmlBase}assets/index-111.css"></head><body><div id="root"></div><script type="module" src="${htmlBase}assets/index-111.js"></script></body></html>`,
    },
    'assets/index-111.js': { type: 'chunk', fileName: 'assets/index-111.js', isEntry: true, code: 'console.log("entry");', imports: ['assets/react-222.js', 'assets/vendor-333.js'], dynamicImports: ['assets/LakeWorld-555.js', 'assets/TodayView-666.js'] },
    'assets/react-222.js': { type: 'chunk', fileName: 'assets/react-222.js', code: 'export const r = 1;', imports: [], dynamicImports: [] },
    'assets/vendor-333.js': { type: 'chunk', fileName: 'assets/vendor-333.js', code: 'export const v = 2;', imports: [], dynamicImports: [] },
    'assets/LakeWorld-555.js': { type: 'chunk', fileName: 'assets/LakeWorld-555.js', code: 'export const lake = 3;', imports: ['assets/three-core-777.js'], dynamicImports: [] },
    'assets/three-core-777.js': { type: 'chunk', fileName: 'assets/three-core-777.js', code: 'export const three = 4;', imports: [], dynamicImports: [] },
    'assets/island-hangzhou-888.js': { type: 'chunk', fileName: 'assets/island-hangzhou-888.js', code: 'export const city = 5;', imports: [], dynamicImports: [] },
    'assets/TodayView-666.js': { type: 'chunk', fileName: 'assets/TodayView-666.js', code: 'export const today = 1;', imports: [], dynamicImports: [] },
    'assets/index-111.css': { type: 'asset', fileName: 'assets/index-111.css', source: 'body{margin:0}' },
    'assets/Repair-lazy.css': { type: 'asset', fileName: 'assets/Repair-lazy.css', source: '.repair{}' },
    'assets/small-font-400.woff2': { type: 'asset', fileName: 'assets/small-font-400.woff2', source: new Uint8Array(15_000) },
    'assets/cjk-serif-600.woff2': { type: 'asset', fileName: 'assets/cjk-serif-600.woff2', source: new Uint8Array(1_528_000) },
    'assets/hangzhou-123.glb': { type: 'asset', fileName: 'assets/hangzhou-123.glb', source: new Uint8Array(3_000_000) },
    'assets/rail-456.webp': { type: 'asset', fileName: 'assets/rail-456.webp', source: new Uint8Array(400_000) },
  };
}

describe('pwa-plugin precache planner and SW source', () => {
  it('precaches only index.html + static import closure + main CSS + small fonts + icons for base /', () => {
    const m = createPwaBuildManifest('/', syntheticBundle('/'));
    expect(m.base).toBe('/');
    expect(m.appShell).toBe('index.html');
    expect(m.precache).toContain('index.html');
    expect(m.precache).toContain('assets/index-111.js');
    expect(m.precache).toContain('assets/react-222.js');
    expect(m.precache).toContain('assets/vendor-333.js');
    expect(m.precache).toContain('assets/index-111.css');
    expect(m.precache).toContain('assets/small-font-400.woff2');
    expect(m.precache).toContain('icons/icon-192.png');

    // Never precache .glb, .webp, lazy chunks or huge CJK fonts.
    expect(m.precache.some(p => /\.(glb|webp)$/.test(p))).toBe(false);
    expect(m.precache).not.toContain('assets/LakeWorld-555.js');
    expect(m.precache).not.toContain('assets/three-core-777.js');
    expect(m.precache).not.toContain('assets/island-hangzhou-888.js');
    expect(m.precache).not.toContain('assets/TodayView-666.js');
    expect(m.precache).not.toContain('assets/Repair-lazy.css');
    expect(m.precache).not.toContain('assets/cjk-serif-600.woff2');
    expect(m.precacheBytes).toBeLessThan(500_000);
  });

  it('resolves HTML asset URLs under GitHub Pages base /morrow-web/ and computes base-specific buildId', () => {
    const rootM = createPwaBuildManifest('/', syntheticBundle('/'));
    const pagesM = createPwaBuildManifest('/morrow-web', syntheticBundle('/morrow-web/')); // base without trailing slash normalized
    expect(pagesM.base).toBe('/morrow-web/');
    expect(pagesM.precache).toContain('assets/index-111.js');
    expect(pagesM.precache).toContain('assets/index-111.css');
    expect(pagesM.precache.some(p => p.startsWith('morrow-web/'))).toBe(false); // stored relative to scope
    expect(pagesM.buildId).not.toBe(rootM.buildId);
    expect(createPwaBuildManifest('/morrow-web/', syntheticBundle('/morrow-web/'))).toEqual(pagesM); // deterministic
  });

  it('enforces the light-shell byte budget at build time', () => {
    const bundle = syntheticBundle('/');
    (bundle['assets/vendor-333.js'] as { code: string }).code = 'x'.repeat(7 * 1024 * 1024);
    expect(() => createPwaBuildManifest('/', bundle)).toThrow(/light-shell budget/);
  });

  it('emits syntactically valid self-contained Service Worker JS with embedded manifest and no external imports', () => {
    const manifest: PwaBuildManifest = createPwaBuildManifest('/', syntheticBundle('/'));
    const code = buildServiceWorkerScript(manifest);
    expect(() => new vm.Script(code)).not.toThrow();
    expect(code).not.toContain('importScripts(');
    expect(code).not.toContain('workbox');
    expect(code).toContain(manifest.buildId);
    expect(code).toContain('SKIP_WAITING');
    expect(code).toContain('function swClassify(');
  });
});
