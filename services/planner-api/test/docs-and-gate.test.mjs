import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** Normalizes either Windows ('\\') or POSIX ('/') relative paths to public-archive POSIX form. */
function toPublicRel(relPath) {
  return relPath.replace(/\\/g, '/');
}

function stripFences(text) {
  return text.replace(/```[\s\S]*?```/g, '');
}

/** Mirrors GitHub's slugger (github-slugger) for headings: lowercase, strip punctuation, spaces -> '-', dedupe. */
function githubSlugs(markdown) {
  const slugs = new Set();
  const seen = new Map();
  const plain = stripFences(markdown);
  for (const line of plain.split(/\r?\n/)) {
    const m = line.match(/^ {0,3}#{1,6}\s+(.+?)\s*#*$/);
    if (!m) continue;
    let text = m[1]
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[`*_]/g, '')
      .trim()
      .toLowerCase();
    text = text.replace(/[^\p{L}\p{M}\p{N} _-]/gu, '').replace(/ /g, '-');
    const count = seen.get(text) ?? 0;
    seen.set(text, count + 1);
    slugs.add(count === 0 ? text : `${text}-${count}`);
  }
  return slugs;
}

function extractLinks(markdown) {
  const links = [];
  const re = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  const plain = stripFences(markdown);
  let m;
  while ((m = re.exec(plain))) links.push(m[1]);
  return links;
}

function listMarkdownLinkTargets(docRelPath) {
  const fullPath = resolve(root, docRelPath);
  assert.ok(existsSync(fullPath), `${docRelPath} must exist`);
  const content = readFileSync(fullPath, 'utf8');
  const links = extractLinks(content).filter(href => !/^(?:https?:|mailto:|data:)/i.test(href));
  const targets = [];
  for (const href of links) {
    const [rawPath, rawHash] = href.split('#');
    const cleanPath = decodeURIComponent(rawPath);
    const targetFile = cleanPath ? resolve(dirname(fullPath), cleanPath) : fullPath;
    const relToRoot = relative(root, targetFile);
    assert.ok(relToRoot && !relToRoot.startsWith('..') && !relToRoot.startsWith(sep) || targetFile === root, `link must stay inside repo: ${docRelPath} -> ${href}`);
    assert.ok(existsSync(targetFile), `broken relative link in ${docRelPath}: ${href} (resolved to ${relToRoot})`);
    if (rawHash) {
      assert.equal(statSync(targetFile).isFile(), true, `anchor link target must be a file: ${href}`);
      const slugs = githubSlugs(readFileSync(targetFile, 'utf8'));
      const hash = decodeURIComponent(rawHash).toLowerCase();
      assert.ok(slugs.has(hash), `broken anchor in ${docRelPath}: ${href} (no heading slug '${hash}')`);
    }
    targets.push(targetFile);
  }
  return { content, targets };
}

const SKIPPED_MARKDOWN_DIRS = new Set([
  '.git', 'node_modules', '.pnpm-store', '.cache', '.data', 'dist', 'dist-demo',
  'outputs', 'test-results', 'playwright-report', 'eval-results', 'coverage',
]);

/** Lists every tracked-style repository Markdown document, skipping generated/vendor directories. */
function listRepoMarkdown(dir = root, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_MARKDOWN_DIRS.has(entry.name)) listRepoMarkdown(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      out.push(toPublicRel(relative(root, full)));
    }
  }
  return out.sort();
}

test('M5-2: ARCHITECTURE.md covers required layers, Mermaid diagrams and core boundaries', () => {
  const { content } = listMarkdownLinkTargets('ARCHITECTURE.md');
  for (const pkg of ['@morrow/domain', '@morrow/protocol', '@morrow/amap', '@morrow/web-core', '@morrow/web-store', '@morrow/planner-engine', 'services/planner-api', 'apps/web']) {
    assert.ok(content.includes(pkg), `ARCHITECTURE.md must mention ${pkg}`);
  }
  const mermaidBlocks = content.match(/```mermaid\n[\s\S]*?```/g) ?? [];
  assert.ok(mermaidBlocks.length >= 4, 'ARCHITECTURE.md should include package DAG, boundary dataflow and sequence/cache Mermaid diagrams');
  assert.match(content, /flowchart/);
  assert.match(content, /sequenceDiagram/);
  for (const topic of ['离线优先', 'CAS', '绝不冒认已核', 'plannerProjection', 'publicTripDocument', 'projectForActor', '画质降档', 'morrow-runtime-assets-v1', '/morrow-web/', 'SKIP_WAITING']) {
    assert.ok(topic && content.includes(topic), `ARCHITECTURE.md missing topic: ${topic}`);
  }
  // Doc/code consistency guards (prevent regressing to previously reviewed inaccuracies).
  assert.ok(!content.includes('DOMAIN -.-> ZOD'), 'domain has zero dependencies and must not link to zod');
  assert.ok(!content.includes('packages/.../island3d'), 'city kits live under apps/web/src/island3d/kits, not packages/...');
  assert.ok(content.includes('apps/web/src/island3d/kits'), 'ARCHITECTURE.md must use correct city kit path');
  assert.ok(!content.includes('pool-checklist-notes.test.ts') && !content.includes('projection.test.ts)'), 'do not cite non-DAG tests as dependency DAG proof');
});

test('M5-2: README.md offers bilingual overview, four scenario guides and quick-start paths', () => {
  const { content } = listMarkdownLinkTargets('README.md');
  assert.match(content, /本地优先.*规划 Agent/);
  assert.match(content, /A local-first itinerary planning agent/);
  assert.match(content, /^## English/m);
  for (const scenario of ['### 冲突修复', '### 3D 浮岛', '### 当日随行', '### 离线分享卡']) {
    assert.ok(content.includes(scenario), `README.md missing scenario section: ${scenario}`);
  }
  assert.ok(content.includes('ARCHITECTURE.md'), 'README.md must link ARCHITECTURE.md');
  assert.ok(content.includes('docker compose up --build'), 'README.md must include Docker quick start');
  assert.ok(content.includes('pnpm web:build:demo'), 'README.md must include key-free demo command');
  assert.ok(content.includes('MORROW_MODEL_BASE_URL') && content.includes('AMAP_WEB_KEY'), 'README.md must include BYOK env names');
});

test('M5-2: every repository Markdown relative link and anchor resolves in repo AND inside public-files.txt archive', () => {
  const publicList = new Set(readFileSync(resolve(root, 'scripts/public-files.txt'), 'utf8')
    .split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#')));
  const docs = listRepoMarkdown();
  for (const required of [
    'README.md', 'ARCHITECTURE.md', 'CONTRIBUTING.md', 'SECURITY.md', 'THIRD_PARTY_NOTICES.md',
    'apps/web/PRODUCT.md', 'packages/web-core/README.md', 'docs/alpha/release.md',
    'docs/alpha/self-host.md', 'docs/alpha/walkthrough.md', 'docs/alpha/cases.md',
    'docs/family-pilot/亲自试用.md', 'docs/family-pilot/六题与评分.md', 'scripts/island/README.md',
  ]) {
    assert.ok(docs.includes(required), `repository Markdown scan must include ${required}`);
  }
  for (const docRel of docs) {
    const { targets } = listMarkdownLinkTargets(docRel);
    for (const target of targets) {
      if (target === resolve(root)) continue;
      if (!existsSync(target) || !statSync(target).isFile()) continue;
      const relToRoot = toPublicRel(relative(root, target));
      assert.ok(publicList.has(relToRoot), `link target ${relToRoot} in ${docRel} is not included in scripts/public-files.txt (would break public source bundle links)`);
    }
  }
  // release-source.py maps README.md from README.web.md only if README.web.md exists; keep them aligned or absent.
  if (existsSync(resolve(root, 'README.web.md'))) {
    const { targets } = listMarkdownLinkTargets('README.web.md');
    for (const target of targets) {
      if (!statSync(target).isFile()) continue;
      assert.ok(publicList.has(toPublicRel(relative(root, target))), `README.web.md link target missing from public-files.txt: ${target}`);
    }
  }
});

test('M5-2: every documented `pnpm web:*` command exists in package.json and survives public packaging', () => {
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  const scripts = pkg.scripts ?? {};
  for (const docRel of ['README.md', 'ARCHITECTURE.md']) {
    const content = readFileSync(resolve(root, docRel), 'utf8');
    const matches = [...content.matchAll(/\bpnpm\s+(web:[a-z0-9:-]+)\b/g)].map(m => m[1]);
    assert.ok(matches.length > 0, `${docRel} should document runnable pnpm web:* commands`);
    for (const name of new Set(matches)) {
      assert.ok(Object.prototype.hasOwnProperty.call(scripts, name), `${docRel} references nonexistent script "pnpm ${name}"`);
      assert.ok(name.startsWith('web:'), `${name} must start with web: so release-source.py keeps it in public package.json`);
    }
  }
});

test('itinerary-import domain node:test suite is wired into pnpm web:test and CI invokes it', () => {
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  const webTest = pkg.scripts?.['web:test'] ?? '';
  assert.ok(webTest.includes('packages/domain/test/itinerary-import.test.mjs'), 'web:test must execute packages/domain/test/itinerary-import.test.mjs');
  assert.ok(webTest.includes('--experimental-strip-types') && webTest.includes('--test'), 'web:test node --test must strip types for domain TS sources');
  const source = readFileSync(resolve(root, 'packages/domain/test/itinerary-import.test.mjs'), 'utf8');
  assert.ok(source.includes("from 'node:test'") && (source.match(/^test\(/gm) ?? []).length === 7, 'expected 7 node:test cases in itinerary-import.test.mjs');
  const workflow = readFileSync(resolve(root, '.github/workflows/check.yml'), 'utf8');
  assert.ok(workflow.includes('pnpm web:test'), 'CI must run pnpm web:test');
});

test('M5-1: mobile 390x844 E2E suite is wired into both playwright projects and CI browser gate', () => {
  const playwrightConfig = readFileSync(resolve(root, 'playwright.config.ts'), 'utf8');
  const mobileProject = playwrightConfig.match(/\{name:'Mobile viewport'[^\n]+\}/)?.[0] ?? '';
  assert.ok(mobileProject, 'Mobile viewport project must exist in playwright.config.ts');
  assert.match(mobileProject, /width:390,height:844/);
  assert.ok(mobileProject.includes('m5-release-gate.spec.ts'), 'Mobile viewport testMatch must include m5-release-gate.spec.ts');
  assert.ok(existsSync(resolve(root, 'test/web-e2e/m5-release-gate.spec.ts')));
  assert.ok(publicListHas('test/web-e2e/m5-release-gate.spec.ts'), 'm5-release-gate.spec.ts must be listed in public-files.txt');

  const checkWorkflow = readFileSync(resolve(root, '.github/workflows/check.yml'), 'utf8');
  const webE2eLines = checkWorkflow.split(/\r?\n/).filter(line => line.includes('pnpm web:e2e '));
  assert.ok(webE2eLines.some(line => line.includes('Chrome desktop') && line.includes('Mobile viewport')),
    'CI browser job must run both Chrome desktop and Mobile viewport E2E projects');
  assert.ok(checkWorkflow.includes('pnpm web:e2e:demo'), 'CI browser job must still run static demo E2E');

  function publicListHas(file) {
    return readFileSync(resolve(root, 'scripts/public-files.txt'), 'utf8').split(/\r?\n/).includes(file);
  }
});

test('path normalization toPublicRel handles Windows backslashes and POSIX slashes identically', () => {
  assert.equal(toPublicRel('docs\\alpha\\self-host.md'), 'docs/alpha/self-host.md');
  assert.equal(toPublicRel('packages\\web-core\\src\\index.ts'), 'packages/web-core/src/index.ts');
  assert.equal(toPublicRel('docs/alpha/self-host.md'), 'docs/alpha/self-host.md');
  assert.equal(toPublicRel('README.md'), 'README.md');
});

test('workspace @morrow/* dependency DAG matches exact whitelist, stays unidirectional and acyclic', () => {
  const expectedByDir = {
    'packages/domain': [],
    'packages/protocol': [],
    'packages/web-core': ['@morrow/domain'],
    'packages/amap': ['@morrow/web-core'],
    'packages/web-store': ['@morrow/web-core'],
    'packages/planner-engine': ['@morrow/amap', '@morrow/web-core'],
    'services/planner-api': ['@morrow/amap', '@morrow/domain', '@morrow/planner-engine', '@morrow/protocol', '@morrow/web-core'],
    'apps/web': ['@morrow/amap', '@morrow/domain', '@morrow/planner-engine', '@morrow/protocol', '@morrow/web-core', '@morrow/web-store'],
  };

  const nameByDir = {};
  const depsByName = {};
  for (const [dir, expected] of Object.entries(expectedByDir)) {
    const pkg = JSON.parse(readFileSync(resolve(root, dir, 'package.json'), 'utf8'));
    assert.ok(pkg.name?.startsWith('@morrow/'), `${dir} must be a @morrow/* workspace package`);
    nameByDir[dir] = pkg.name;
    depsByName[pkg.name] = [...expected];
    const declared = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies })
      .filter(name => name.startsWith('@morrow/')).sort();
    assert.deepEqual(declared, [...expected].sort(), `${dir} package.json @morrow/* dependencies differ from layered DAG`);
  }
  const knownNames = new Set(Object.keys(depsByName));
  for (const deps of Object.values(depsByName)) {
    for (const dep of deps) assert.ok(knownNames.has(dep), `unknown internal dependency ${dep}`);
  }

  // Source-level imports must never reference undeclared or out-of-layer @morrow/* packages.
  const importRe = /(?:\bfrom\s*|\bimport\s*\(|\brequire\s*\(|\bimport\s+)['"](@morrow\/[a-z0-9-]+)(?:\/[^'"]*)?['"]/g;
  for (const dir of Object.keys(expectedByDir)) {
    const selfName = nameByDir[dir];
    const allowed = new Set(depsByName[selfName]);
    const stack = [resolve(root, dir, 'src')];
    while (stack.length) {
      const current = stack.pop();
      if (!existsSync(current)) continue;
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const full = resolve(current, entry.name);
        if (entry.isDirectory()) { stack.push(full); continue; }
        if (!/\.(?:ts|tsx|mjs)$/.test(entry.name)) continue;
        const text = readFileSync(full, 'utf8');
        for (const match of text.matchAll(importRe)) {
          assert.ok(knownNames.has(match[1]), `${dir} src imports unknown internal package ${match[1]}`);
          assert.ok(allowed.has(match[1]), `${selfName} (${dir}) src imports ${match[1]} which is outside its allowed DAG dependencies`);
        }
      }
    }
  }

  // DFS cycle check across all workspace edges (guarantees unidirectionality / no back-edges via cycles).
  const visiting = new Set();
  const done = new Set();
  function visit(name) {
    if (visiting.has(name)) throw new Error(`circular @morrow/* dependency involving ${name}`);
    if (done.has(name)) return;
    visiting.add(name);
    for (const dep of depsByName[name] ?? []) visit(dep);
    visiting.delete(name);
    done.add(name);
  }
  for (const name of Object.keys(depsByName)) visit(name);
});
