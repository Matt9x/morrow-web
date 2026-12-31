import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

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

test('M5-2: ARCHITECTURE.md covers required layers, Mermaid diagrams and core boundaries', () => {
  const { content } = listMarkdownLinkTargets('ARCHITECTURE.md');
  for (const pkg of ['@morrow/domain', '@morrow/protocol', '@morrow/amap', '@morrow/web-core', '@morrow/web-store', '@morrow/planner-engine', 'services/planner-api', 'apps/web']) {
    assert.ok(content.includes(pkg), `ARCHITECTURE.md must mention ${pkg}`);
  }
  const mermaidBlocks = content.match(/```mermaid\n[\s\S]*?```/g) ?? [];
  assert.ok(mermaidBlocks.length >= 4, 'ARCHITECTURE.md should include package DAG, boundary dataflow and sequence/cache Mermaid diagrams');
  assert.match(content, /flowchart/);
  assert.match(content, /sequenceDiagram/);
  for (const topic of ['离线优先', 'CAS', '绝不冒认已核', 'plannerProjection', 'publicTripDocument', 'projectForActor', '画质降级', 'morrow-runtime-assets-v1', '/morrow-web/', 'SKIP_WAITING']) {
    assert.ok(topic && content.includes(topic), `ARCHITECTURE.md missing topic: ${topic}`);
  }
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

test('M5-2: every README.md / ARCHITECTURE.md relative link resolves in repo AND inside public-files.txt archive', () => {
  const publicList = new Set(readFileSync(resolve(root, 'scripts/public-files.txt'), 'utf8')
    .split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#')));
  for (const docRel of ['README.md', 'ARCHITECTURE.md']) {
    const { targets } = listMarkdownLinkTargets(docRel);
    for (const target of targets) {
      const relToRoot = relative(root, target).split(sep).join('/');
      if (target === resolve(root)) continue;
      if (!statSync(target).isFile()) continue;
      assert.ok(publicList.has(relToRoot), `link target ${relToRoot} in ${docRel} is not included in scripts/public-files.txt (would break public source bundle links)`);
    }
  }
  // release-source.py maps README.md from README.web.md only if README.web.md exists; keep them aligned or absent.
  if (existsSync(resolve(root, 'README.web.md'))) {
    const { targets } = listMarkdownLinkTargets('README.web.md');
    for (const target of targets) {
      if (!statSync(target).isFile()) continue;
      assert.ok(publicList.has(relative(root, target).split(sep).join('')), `README.web.md link target missing from public-files.txt: ${target}`);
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
