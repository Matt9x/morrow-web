import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { buildServiceWorkerScript, createPwaBuildManifest, type PwaBuildManifest } from './pwa-plugin.ts';

function syntheticBundle(htmlBase = '/') {
  return {
    'index.html': {
      type: 'asset', fileName: 'index.html',
      source: `<html><head><link rel="stylesheet" href="${htmlBase}assets/index-111.css"></head><body><div id="root"></div><script type="module" src="${htmlBase}assets/index-111.js"></script></body></html>`,
    },
    'assets/index-111.js': { type: 'chunk', fileName: 'assets/index-111.js', name: 'index', isEntry: true, code: 'console.log("entry");', imports: ['assets/react-222.js', 'assets/vendor-333.js'], dynamicImports: ['assets/LakeWorld-555.js', 'assets/TodayView-666.js', 'assets/Discovery-333.js'] },
    'assets/react-222.js': { type: 'chunk', fileName: 'assets/react-222.js', code: 'export const r = 1;', imports: [], dynamicImports: [] },
    'assets/vendor-333.js': { type: 'chunk', fileName: 'assets/vendor-333.js', code: 'export const v = 2;', imports: [], dynamicImports: [] },
    'assets/LakeWorld-555.js': { type: 'chunk', fileName: 'assets/LakeWorld-555.js', name: 'LakeWorld', facadeModuleId: '/repo/apps/web/src/island3d/LakeWorld.tsx', code: 'export const lake = 3;', imports: ['assets/three-core-777.js'], dynamicImports: [] },
    'assets/three-core-777.js': { type: 'chunk', fileName: 'assets/three-core-777.js', name: 'three-core', code: 'export const three = 4;', imports: [], dynamicImports: [] },
    'assets/island-hangzhou-888.js': { type: 'chunk', fileName: 'assets/island-hangzhou-888.js', name: 'hangzhou', facadeModuleId: '/repo/apps/web/src/island3d/kits/hangzhou.tsx', code: 'export const city = 5;', imports: [], dynamicImports: [] },
    'assets/TodayView-666.js': { type: 'chunk', fileName: 'assets/TodayView-666.js', name: 'TodayView', facadeModuleId: '/repo/apps/web/src/on-trip/TodayView.tsx', code: 'export const today = 1;', imports: ['assets/rolldown-runtime-121.js'], dynamicImports: [], viteMetadata: { importedCss: ['assets/TodayView-666.css'] } },
    'assets/ShareCardDialog-444.js': { type: 'chunk', fileName: 'assets/ShareCardDialog-444.js', name: 'ShareCardDialog', facadeModuleId: 'C:\\repo\\apps\\web\\src\\share\\ShareCardDialog.tsx', code: 'export const card = 1;', imports: [], dynamicImports: [], viteMetadata: { importedCss: ['assets/ShareCardDialog-444.css'] } },
    'assets/Repair-777.js': { type: 'chunk', fileName: 'assets/Repair-777.js', name: 'Repair', facadeModuleId: '/repo/apps/web/src/family-repair/Repair.tsx', code: 'export const repair = 1;', imports: ['assets/repair-policy-121.js'], dynamicImports: [], viteMetadata: { importedCss: ['assets/repair-555.css'] } },
    'assets/ConflictReplay-999.js': { type: 'chunk', fileName: 'assets/ConflictReplay-999.js', name: 'ConflictReplay', facadeModuleId: '/repo/apps/web/src/family-repair/ConflictReplay.tsx', code: 'export const replay = 1;', imports: ['assets/repair-policy-121.js'], dynamicImports: [], viteMetadata: { importedCss: ['assets/repair-555.css'] } },
    'assets/rolldown-runtime-121.js': { type: 'chunk', fileName: 'assets/rolldown-runtime-121.js', name: 'rolldown-runtime', code: 'export const rt = 1;', imports: [], dynamicImports: [] },
    'assets/repair-policy-121.js': { type: 'chunk', fileName: 'assets/repair-policy-121.js', name: 'repair-policy', code: 'export const p = 1;', imports: [], dynamicImports: [] },
    'assets/Discovery-333.js': { type: 'chunk', fileName: 'assets/Discovery-333.js', name: 'Discovery', facadeModuleId: '/repo/apps/web/src/family-discovery/Discovery.tsx', code: 'export const disc = 1;', imports: [], dynamicImports: [], viteMetadata: { importedCss: ['assets/Discovery-333.css'] } },
    'assets/index-111.css': { type: 'asset', fileName: 'assets/index-111.css', source: 'body{margin:0}' },
    'assets/TodayView-666.css': { type: 'asset', fileName: 'assets/TodayView-666.css', source: '.today{}' },
    'assets/ShareCardDialog-444.css': { type: 'asset', fileName: 'assets/ShareCardDialog-444.css', source: '.share{}' },
    'assets/repair-555.css': { type: 'asset', fileName: 'assets/repair-555.css', source: '.repair{}' },
    'assets/Discovery-333.css': { type: 'asset', fileName: 'assets/Discovery-333.css', source: '.discovery{}' },
    'assets/small-font-400.woff2': { type: 'asset', fileName: 'assets/small-font-400.woff2', source: new Uint8Array(15_000) },
    'assets/cjk-serif-600.woff2': { type: 'asset', fileName: 'assets/cjk-serif-600.woff2', source: new Uint8Array(1_528_000) },
    'assets/hangzhou-123.glb': { type: 'asset', fileName: 'assets/hangzhou-123.glb', source: new Uint8Array(3_000_000) },
    'assets/rail-456.webp': { type: 'asset', fileName: 'assets/rail-456.webp', source: new Uint8Array(400_000) },
  };
}

describe('pwa-plugin precache planner and SW source', () => {
  it('precaches index shell + lightweight offline views closure/CSS + small fonts, never 3D/large fonts/Discovery/.glb/.webp', () => {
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

    // Whitelisted lightweight offline views + their static deps + importedCss (including shared CSS deduped).
    expect(m.precache).toContain('assets/TodayView-666.js');
    expect(m.precache).toContain('assets/TodayView-666.css');
    expect(m.precache).toContain('assets/ShareCardDialog-444.js');
    expect(m.precache).toContain('assets/ShareCardDialog-444.css');
    expect(m.precache).toContain('assets/Repair-777.js');
    expect(m.precache).toContain('assets/ConflictReplay-999.js');
    expect(m.precache).toContain('assets/repair-policy-121.js');
    expect(m.precache.filter(p => p === 'assets/repair-555.css')).toHaveLength(1);
    expect(m.precache).toContain('assets/rolldown-runtime-121.js');

    // Never precache .glb, .webp, 3D chunks, non-whitelisted Discovery chunks or huge CJK fonts.
    expect(m.precache.some(p => /\.(glb|webp)$/.test(p))).toBe(false);
    expect(m.precache).not.toContain('assets/LakeWorld-555.js');
    expect(m.precache).not.toContain('assets/three-core-777.js');
    expect(m.precache).not.toContain('assets/island-hangzhou-888.js');
    expect(m.precache).not.toContain('assets/Discovery-333.js');
    expect(m.precache).not.toContain('assets/Discovery-333.css');
    expect(m.precache).not.toContain('assets/cjk-serif-600.woff2');
    expect(m.maxAssetEntries).toBeGreaterThanOrEqual(32);
    expect(m.precacheBytes).toBeLessThan(500_000);
  });

  it('fails build if a whitelisted offline view statically pulls heavy 3D chunks into precache', () => {
    const bundle = syntheticBundle('/');
    (bundle['assets/TodayView-666.js'] as { imports: string[] }).imports = ['assets/LakeWorld-555.js'];
    expect(() => createPwaBuildManifest('/', bundle)).toThrow(/heavy 3D chunk/);
  });

  it('resolves HTML asset URLs under GitHub Pages base /morrow-web/ and computes base-specific buildId', () => {
    const rootM = createPwaBuildManifest('/', syntheticBundle('/'));
    const pagesM = createPwaBuildManifest('/morrow-web', syntheticBundle('/morrow-web/')); // base without trailing slash normalized
    expect(pagesM.base).toBe('/morrow-web/');
    expect(pagesM.precache).toContain('assets/index-111.js');
    expect(pagesM.precache).toContain('assets/TodayView-666.js');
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
    expect(code).toContain('morrow-runtime-assets-v1');
    expect(code).toContain('opaqueredirect');
    expect(code).toContain('SKIP_WAITING');
    expect(code).toContain('function swClassify(');
  });
});
