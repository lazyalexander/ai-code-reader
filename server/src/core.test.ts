import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildTreeEntriesFromPaths, parseGitHubOwnerRepo } from './githubReader.js';
import { DatabaseSync } from 'node:sqlite';
import { runAgyStream } from './agyRunner.js';
import { computeVersionInfo, currentCommit, explainCacheKey, hashSnippet, ReaderDatabase, sameCommit } from './db.js';
import { commitExists, ensureGitInfoExclude, getGitHeadInfo, gitChangedFiles, listAllFiles, listAttachmentFiles, normalizeRelPath, normalizeRemoteUrl, parseRgLineMatch, readFileAtCommit, readFileSlice, reanchorSnippet, resolveProjectAttachmentDir, resolveSafePath, scanWorkspaceRepos, searchRepo, validateRange } from './fsReader.js';
import { LspManager } from './lspManager.js';
import {
  buildDeterministicDepDiagram,
  computeFileReadingOrder,
  type PyDepGraph,
} from './pyAnalyzer.js';
import {
  findSymbolUsageInText,
  parseSymbolQuery,
  resolveSymbolWithContext,
} from './symbolResolver.js';
import {
  isJsEntrypoint,
  isPidAlive,
  parsePortEnv,
  readRuntimeDescriptor,
  removeRuntimeDescriptorIfOwned,
  resolveBundledResource,
  writeRuntimeDescriptor,
} from './runtime.js';
import { discoverLiveMcpTarget } from './mcpBridge.js';
import {
  expandArgsTemplate,
  isTransientNetworkError,
  listAllHarnesses,
  parseCmdShimScript,
  parseStructuredEventLine,
  resolveCommandBinary,
  runHarnessStream,
  shouldUseCommandShell,
} from './harnessRunner.js';

function writeNodeMockBinary(dir: string, nameBase: string, jsFilePath: string): string {
  if (process.platform === 'win32') {
    const cmdPath = path.join(dir, `${nameBase}.cmd`);
    fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${jsFilePath}" %*\r\n`, 'utf8');
    return cmdPath;
  }
  const shPath = path.join(dir, `${nameBase}.sh`);
  fs.writeFileSync(shPath, `#!/bin/sh\nexec "${process.execPath}" "${jsFilePath}" "$@"\n`, {
    mode: 0o755,
  });
  return shPath;
}

function removeTempDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 80 });
}

describe('fsReader security & validation', () => {
  it('blocks path traversal and symlink escape outside project root', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codereader-root-'));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codereader-out-'));
    try {
      const secretFile = path.join(outsideDir, 'secret.txt');
      fs.writeFileSync(secretFile, 'top-secret', 'utf8');
      const okFile = path.join(tmpRoot, 'main.py');
      fs.writeFileSync(okFile, 'line1\nline2\nline3\n', 'utf8');
      const symlinkPath = path.join(tmpRoot, 'escape.txt');
      let symlinkTested = false;
      try {
        fs.symlinkSync(secretFile, symlinkPath);
        symlinkTested = true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EPERM' || process.platform !== 'win32') {
          throw err;
        }
        const linkDir = path.join(tmpRoot, 'escape-dir');
        fs.symlinkSync(outsideDir, linkDir, 'junction');
        assert.throws(() => resolveSafePath(tmpRoot, 'escape-dir/secret.txt'), /Symlink escapes project root/);
      }

      assert.equal(resolveSafePath(tmpRoot, 'main.py'), okFile);
      assert.throws(() => resolveSafePath(tmpRoot, '../outside.txt'), /escapes project root/);
      if (symlinkTested) {
        assert.throws(() => resolveSafePath(tmpRoot, 'escape.txt'), /Symlink escapes project root/);
      }

      const good = validateRange(tmpRoot, 'main.py', 1, 3);
      assert.equal(good.ok, true);
      const oob = validateRange(tmpRoot, 'main.py', 1, 99);
      assert.equal(oob.ok, false);
      const missing = validateRange(tmpRoot, 'nope.py', 1, 1);
      assert.equal(missing.ok, false);
    } finally {
      removeTempDir(tmpRoot);
      removeTempDir(outsideDir);
    }
  });

  it('listAllFiles returns project files and skips ignored directories', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codereader-files-'));
    try {
      fs.mkdirSync(path.join(tmpRoot, 'src'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'node_modules/pkg'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, '.git'), { recursive: true });
      fs.writeFileSync(path.join(tmpRoot, 'README.md'), '# hi', 'utf8');
      fs.writeFileSync(path.join(tmpRoot, 'src/app.py'), 'print(1)', 'utf8');
      fs.writeFileSync(path.join(tmpRoot, 'node_modules/pkg/index.js'), '', 'utf8');
      fs.writeFileSync(path.join(tmpRoot, '.git/config'), '', 'utf8');

      const files = listAllFiles(tmpRoot);
      assert.ok(files.includes('README.md'));
      assert.ok(files.includes('src/app.py'));
      assert.ok(!files.some((f) => f.includes('node_modules')));
      assert.ok(!files.some((f) => f.includes('.git')));
    } finally {
      removeTempDir(tmpRoot);
    }
  });
});

describe('reanchorSnippet', () => {
  const snippet = 'def schedule(self):\n    ready = self.queue\n    return ready';
  const hash = hashSnippet(snippet);

  it('returns exact when lines match unchanged', () => {
    const content = `# header\n# two\n${snippet}\n# tail`;
    const res = reanchorSnippet(content, 3, 5, snippet, hash, hashSnippet);
    assert.deepEqual(res, { status: 'exact', startLine: 3, endLine: 5 });
  });

  it('relocates exact snippet after line insertion', () => {
    const pad = Array(12).fill('# pad').join('\n');
    const content = `${pad}\n${snippet}\n# end`;
    const res = reanchorSnippet(content, 3, 5, snippet, hash, hashSnippet);
    assert.deepEqual(res, { status: 'relocated', startLine: 13, endLine: 15 });
  });

  it('relocates fuzzy snippet after minor in-block edit', () => {
    const pad = Array(8).fill('# pad').join('\n');
    const edited = 'def schedule(self):\n    ready = self.active_queue\n    return ready';
    const content = `${pad}\n${edited}\n# end`;
    const res = reanchorSnippet(content, 3, 5, snippet, hash, hashSnippet);
    assert.deepEqual(res, { status: 'relocated', startLine: 9, endLine: 11 });
  });

  it('marks stale when block was removed', () => {
    const content = 'alpha\nbeta\ngamma';
    const res = reanchorSnippet(content, 10, 12, snippet, hash, hashSnippet);
    assert.equal(res.status, 'stale');
    assert.equal(res.startLine, 3);
    assert.equal(res.endLine, 3);
  });
});

describe('pyAnalyzer ordering & Mermaid dep graph', () => {
  const graph: PyDepGraph = {
    totalPyFiles: 5,
    files: {
      'pkg/entry.py': {
        lineCount: 100,
        imports: ['pkg/core.py', 'pkg/logger.py'],
        symbols: [{ name: 'App', kind: 'class', line: 10 }],
      },
      'pkg/core.py': {
        lineCount: 300,
        imports: ['pkg/pool.py', 'pkg/logger.py'],
        symbols: [{ name: 'EngineCore', kind: 'class', line: 20 }],
      },
      'pkg/pool.py': {
        lineCount: 150,
        imports: ['pkg/types.py'],
        symbols: [{ name: 'BlockPool', kind: 'class', line: 5 }],
      },
      'pkg/types.py': {
        lineCount: 50,
        imports: [],
        symbols: [{ name: 'Block', kind: 'class', line: 1 }],
      },
      'pkg/logger.py': {
        lineCount: 40,
        imports: [],
        symbols: [{ name: 'init_logger', kind: 'def', line: 1 }],
      },
    },
  };

  it('prioritizes orchestrator over logger in top_down and leaves first in bottom_up', () => {
    const td = computeFileReadingOrder(graph, { mode: 'top_down', entryFile: 'pkg/entry.py' });
    assert.equal(td.items[0].filePath, 'pkg/entry.py');
    assert.equal(td.items[1].filePath, 'pkg/core.py');

    const bu = computeFileReadingOrder(graph, { mode: 'bottom_up' });
    assert.equal(bu.items[0].layer, 0);
    assert.equal(bu.items[bu.items.length - 1].filePath, 'pkg/entry.py');

    const diagram = buildDeterministicDepDiagram(graph, td.items);
    assert.ok(diagram.mermaidCode.startsWith('flowchart TD'));
    assert.ok(diagram.edgeCount >= 4);
    assert.equal(diagram.nodeLinks.N1.filePath, 'pkg/entry.py');
  });
});

describe('ReaderDatabase.updateAnnotationContent', () => {
  it('updates title and content while preserving anchor hash and snippet', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codereader-db-'));
    let db: ReaderDatabase | null = null;
    try {
      const dbPath = path.join(tmpDir, 'study.db');
      db = new ReaderDatabase(dbPath);
      const project = db.upsertProject(tmpDir, 'demo');
      const ann = db.upsertAnnotation({
        projectId: project.id,
        filePath: 'a.py',
        startLine: 2,
        endLine: 4,
        codeSnippet: 'x = 1\ny = 2',
        title: 'Old',
        contentMd: 'Old body',
        sourceType: 'user_note',
      });

      const updated = db.updateAnnotationContent(ann.id, {
        title: 'New',
        contentMd: 'New body',
      });
      assert.ok(updated);
      assert.equal(updated.title, 'New');
      assert.equal(updated.contentMd, 'New body');
      assert.equal(updated.codeHash, ann.codeHash);
      assert.equal(updated.codeSnippet, ann.codeSnippet);
      assert.equal(updated.sourceType, 'user_note');
      assert.equal(db.updateAnnotationContent('non-existent', { title: 'X' }), null);
    } finally {
      db?.close();
      removeTempDir(tmpDir);
    }
  });
});

describe('symbolResolver', () => {
  it('parses dotted calls and locates exact leaf column near anchor line', () => {
    const parsed = parseSymbolQuery('self.engine_core.add_request_async(child_request)');
    assert.ok(parsed);
    assert.equal(parsed.leaf, 'add_request_async');
    assert.equal(parsed.receiver, 'engine_core');

    const content = [
      'class AsyncLLM:',
      '    async def add_request(self):',
      '        await self.engine_core.add_request_async(req)',
      '        return True',
    ].join('\n');
    const usage = findSymbolUsageInText(content, parsed, 3);
    assert.ok(usage);
    assert.equal(usage.line, 3);
    assert.equal(content.split('\n')[2].slice(usage.column - 1, usage.column - 1 + 17), 'add_request_async');
  });

  it('falls back to rg definition search when LSP has no hit', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codereader-sym-'));
    try {
      fs.mkdirSync(path.join(tmpDir, 'pkg'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, 'pkg/caller.py'),
        'def run(client):\n    return client.add_request_async()\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'pkg/core_client.py'),
        'class EngineCoreClient:\n    async def add_request_async(self):\n        pass\n',
        'utf8'
      );
      const fakeLsp = {
        definition: async () => [],
      } as unknown as LspManager;

      const res = await resolveSymbolWithContext(tmpDir, fakeLsp, 'self.engine_core.add_request_async()', [
        { filePath: 'pkg/caller.py', line: 2 },
      ]);
      assert.equal(res.resolvedBy, 'rg');
      assert.equal(res.locations.length, 1);
      assert.equal(res.locations[0].filePath, 'pkg/core_client.py');
      assert.equal(res.locations[0].startLine, 2);
    } finally {
      removeTempDir(tmpDir);
    }
  });
});

describe('readFileAtCommit & overlayLayers', () => {
  it('reads historical file content at pinned git commit without touching working tree', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codereader-git-'));
    try {
      execFileSync('git', ['init'], { cwd: tmpDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: tmpDir });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmpDir });

      const f = path.join(tmpDir, 'demo.py');
      fs.writeFileSync(f, 'def v1():\n    return 1\n', 'utf8');
      execFileSync('git', ['add', 'demo.py'], { cwd: tmpDir });
      execFileSync('git', ['commit', '-m', 'v1'], { cwd: tmpDir });
      const c1 = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: tmpDir, encoding: 'utf8' }).trim();

      fs.writeFileSync(f, '# shifted\ndef v2():\n    return 2\n', 'utf8');
      execFileSync('git', ['add', 'demo.py'], { cwd: tmpDir });
      execFileSync('git', ['commit', '-m', 'v2'], { cwd: tmpDir });

      const hist = readFileAtCommit(tmpDir, c1, 'demo.py');
      assert.equal(hist.commit, c1);
      assert.match(hist.content, /def v1\(\):/);
      assert.doesNotMatch(hist.content, /def v2\(\):/);
      assert.equal(commitExists(tmpDir, c1), true);
      assert.equal(commitExists(tmpDir, 'deadbeef'), false);
      assert.equal(normalizeRemoteUrl('git@github.com:vllm-project/vllm.git'), 'https://github.com/vllm-project/vllm');
      const gitInfo = getGitHeadInfo(tmpDir);
      assert.equal(gitInfo.dirty, false);
      assert.equal(gitInfo.headPublished, false);
      assert.throws(() => readFileAtCommit(tmpDir, 'HEAD;rm', 'demo.py'), /Invalid git commit/);
    } finally {
      removeTempDir(tmpDir);
    }
  });

  it('persists, toggles, and deletes read-only overlay layers', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codereader-ov-'));
    let db: ReaderDatabase | null = null;
    try {
      db = new ReaderDatabase(path.join(tmpDir, 'study.db'));
      const project = db.upsertProject(tmpDir, 'demo');
      const layer = db.upsertOverlayLayer({
        projectId: project.id,
        name: 'Team Guide',
        baseCommit: 'abc1234',
        baseBranch: 'main',
        annotations: [
          {
            id: 'a1',
            filePath: 'demo.py',
            symbolName: null,
            startLine: 1,
            endLine: 2,
            codeSnippet: 'def v1():\n    return 1',
            codeHash: hashSnippet('def v1():\n    return 1'),
            title: 'Entry',
            contentMd: 'Read this first',
            sourceType: 'user_note',
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        ],
      });
      assert.equal(layer.enabled, true);
      assert.equal(layer.annotationCount, 1);

      const toggled = db.updateOverlayLayer(layer.id, { enabled: false });
      assert.equal(toggled?.enabled, false);

      const del = db.deleteOverlayLayer(layer.id);
      assert.equal(del.deleted, true);
      assert.equal(db.listOverlayLayers(project.id).length, 0);
    } finally {
      db?.close();
      removeTempDir(tmpDir);
    }
  });
});

describe('githubReader & cache', () => {
  it('parses GitHub URLs and builds tree entries from flat paths', () => {
    assert.deepEqual(parseGitHubOwnerRepo('https://github.com/vllm-project/vllm'), {
      owner: 'vllm-project',
      repo: 'vllm',
    });
    assert.deepEqual(parseGitHubOwnerRepo('vllm-project/vllm'), {
      owner: 'vllm-project',
      repo: 'vllm',
    });
    assert.equal(parseGitHubOwnerRepo('/Users/demo/Projects/sample-repo'), null);

    const entries = buildTreeEntriesFromPaths(
      ['README.md', 'vllm/v1/core.py', 'vllm/v1/sched.py', 'vllm/__init__.py'],
      'vllm'
    );
    assert.deepEqual(
      entries.map((e) => `${e.type}:${e.name}`),
      ['dir:v1', 'file:__init__.py']
    );
  });

  it('caches GitHub file and tree payloads in SQLite', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codereader-gh-'));
    let db: ReaderDatabase | null = null;
    try {
      db = new ReaderDatabase(path.join(tmpDir, 'study.db'));
      db.setCachedGitHubFile('o/r@abc:a.py', 'print(1)');
      assert.equal(db.getCachedGitHubFile('o/r@abc:a.py'), 'print(1)');
      db.setCachedGitHubTree('o/r@abc', ['a.py', 'b.py']);
      assert.deepEqual(db.getCachedGitHubTree('o/r@abc'), ['a.py', 'b.py']);
    } finally {
      db?.close();
      removeTempDir(tmpDir);
    }
  });
});

describe('commit scoping & staleness', () => {
  it('migrates legacy tables idempotently (base_commit columns, per-commit dep graph cache)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codereader-mig-'));
    try {
      const dbPath = path.join(tmpDir, 'study.db');
      const legacy = new DatabaseSync(dbPath);
      legacy.exec(`
        CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, root_path TEXT NOT NULL UNIQUE,
          agy_conversation_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE qa_messages (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, file_path TEXT, start_line INTEGER,
          end_line INTEGER, question TEXT NOT NULL, answer_md TEXT NOT NULL, promoted_annotation_id TEXT, created_at TEXT NOT NULL);
        CREATE TABLE dep_graph_cache (project_id TEXT PRIMARY KEY, graph_json TEXT NOT NULL, updated_at TEXT NOT NULL);
        INSERT INTO projects VALUES ('p1', 'demo', '/tmp/demo-legacy', NULL, '2026-01-01', '2026-01-01');
        INSERT INTO qa_messages VALUES ('q1', 'p1', 'a.py', 1, 2, 'old?', 'old answer', NULL, '2026-01-01');
        INSERT INTO dep_graph_cache VALUES ('p1', '{"legacy":true}', '2026-01-01');
      `);
      legacy.close();

      const db1 = new ReaderDatabase(dbPath);
      db1.close();
      const db = new ReaderDatabase(dbPath); // second open must be a no-op
      const qa = db.listQaMessages('p1');
      assert.equal(qa.length, 1);
      assert.equal(qa[0].baseCommit, null);
      assert.equal(db.getDepGraphCache('p1', null)?.graphJson, '{"legacy":true}');

      db.setProjectPinnedCommit('p1', 'aaaa111');
      db.putDepGraphCache('p1', 'aaaa111', '{"v":1}');
      db.putDepGraphCache('p1', 'bbbb222', '{"v":2}');
      assert.equal(db.getDepGraphCache('p1', 'aaaa111')?.graphJson, '{"v":1}');
      assert.equal(db.getDepGraphCache('p1', 'bbbb222')?.graphJson, '{"v":2}');

      const added = db.addQaMessage({ projectId: 'p1', question: 'q', answerMd: 'a' });
      assert.equal(added.baseCommit, 'aaaa111', 'defaults to pinned commit');
      const plan = db.saveReadingPlan({
        projectId: 'p1', title: 't', topic: 't', goal: 'g', baseCommit: 'bbbb222',
        steps: [{ filePath: 'a.py', reason: 'r' }],
      });
      assert.equal(plan.baseCommit, 'bbbb222');
      const diagram = db.saveDiagram({
        projectId: 'p1', title: 'd', kind: 'flowchart', sourceType: 'ai_generated',
        mermaidCode: 'graph TD', nodeLinks: {},
      });
      assert.equal(diagram.baseCommit, 'aaaa111');
      db.close();
    } finally {
      removeTempDir(tmpDir);
    }
  });

  it('scopes explain cache keys by commit', () => {
    const base = { projectId: 'p', filePath: 'a.py', startLine: 1, endLine: 3, snippet: 'x = 1', extra: ['explain'] };
    const k1 = explainCacheKey({ ...base, commit: 'abc1234' });
    const k2 = explainCacheKey({ ...base, commit: 'def5678' });
    assert.notEqual(k1, k2);
    assert.equal(k1, explainCacheKey({ ...base, commit: 'abc1234' }));
    assert.equal(sameCommit('abc1234', 'abc1234ffff'), true);
    assert.equal(sameCommit('abc1234', null), false);
  });

  it('marks content stale only when related files changed between commits', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codereader-stale-'));
    try {
      execFileSync('git', ['init'], { cwd: tmpDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: tmpDir });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmpDir });
      fs.writeFileSync(path.join(tmpDir, 'a.py'), 'a = 1\n');
      fs.writeFileSync(path.join(tmpDir, 'b.py'), 'b = 1\n');
      execFileSync('git', ['add', '.'], { cwd: tmpDir });
      execFileSync('git', ['commit', '-m', 'c1'], { cwd: tmpDir });
      const c1 = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: tmpDir, encoding: 'utf8' }).trim();
      fs.writeFileSync(path.join(tmpDir, 'b.py'), 'b = 2\n');
      execFileSync('git', ['commit', '-am', 'c2'], { cwd: tmpDir });
      const c2 = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: tmpDir, encoding: 'utf8' }).trim();

      const diff = (b: string, c: string) => gitChangedFiles(tmpDir, b, c);
      assert.deepEqual(diff(c1, c2), ['b.py']);

      const untouched = computeVersionInfo(c1, c2, ['a.py'], diff);
      assert.equal(untouched.status, 'unchanged');
      assert.equal(untouched.stale, false);

      const touched = computeVersionInfo(c1, c2, ['a.py', 'b.py'], diff);
      assert.equal(touched.status, 'stale');
      assert.deepEqual(touched.changedFiles, ['b.py']);

      assert.equal(computeVersionInfo(c2, c2, ['b.py'], diff).status, 'current');
      assert.equal(computeVersionInfo(null, c2, ['b.py'], diff).status, 'unknown');
      // Diff unavailable (e.g. commit missing locally, compare API down) => commit-differs means stale
      assert.equal(computeVersionInfo('deadbee', c2, ['a.py'], () => null).status, 'stale');
      assert.equal(gitChangedFiles(tmpDir, 'deadbee', c2), null);
    } finally {
      removeTempDir(tmpDir);
    }
  });
});

describe('bug reproduction suite (server)', () => {
  it('blocks cross-project overwrites in upsertAnnotation & saveReadingPlan and clears orphan active_step_id', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codereader-iso-'));
    try {
      const db = new ReaderDatabase(path.join(tmpDir, 'study.db'));
      const dirA = path.join(tmpDir, 'projA');
      const dirB = path.join(tmpDir, 'projB');
      fs.mkdirSync(dirA, { recursive: true });
      fs.mkdirSync(dirB, { recursive: true });
      const projA = db.upsertProject(dirA, 'A');
      const projB = db.upsertProject(dirB, 'B');

      const annA = db.upsertAnnotation({
        projectId: projA.id,
        filePath: 'a.py',
        startLine: 1,
        endLine: 2,
        title: 'Original A',
        contentMd: 'Body A',
      });
      assert.throws(() =>
        db.upsertAnnotation({
          id: annA.id,
          projectId: projB.id,
          filePath: 'b.py',
          startLine: 1,
          endLine: 1,
          title: 'Hijack',
          contentMd: 'Evil',
        })
      );
      assert.equal(db.getAnnotation(annA.id)?.title, 'Original A');

      const planA = db.saveReadingPlan({
        projectId: projA.id,
        title: 'Plan A',
        topic: 'topic',
        goal: 'goal',
        steps: [{ filePath: 'a.py', reason: 'r1' }],
      });
      assert.throws(() =>
        db.saveReadingPlan({
          projectId: projB.id,
          planId: planA.id,
          title: 'Hijack Plan',
          topic: 't',
          goal: 'g',
          steps: [{ filePath: 'b.py', reason: 'r2' }],
        })
      );
      assert.equal(db.getReadingPlan(planA.id)?.title, 'Plan A');

      db.updateReaderContext(projA.id, { activeStepId: planA.steps[0].id });
      db.saveReadingPlan({
        projectId: projA.id,
        planId: planA.id,
        title: 'Plan A v2',
        topic: 'topic',
        goal: 'goal',
        steps: [{ filePath: 'a.py', reason: 'new step' }],
      });
      assert.equal(db.getReaderContext(projA.id)?.activeStepId, null);
      db.close();
    } finally {
      removeTempDir(tmpDir);
    }
  });

  it('migrates legacy dep_graph_cache containing orphan project_id without FK failure', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codereader-fk-'));
    try {
      const dbPath = path.join(tmpDir, 'study.db');
      const legacy = new DatabaseSync(dbPath);
      legacy.exec(`
        CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, root_path TEXT NOT NULL UNIQUE,
          agy_conversation_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE dep_graph_cache (project_id TEXT PRIMARY KEY, graph_json TEXT NOT NULL, updated_at TEXT NOT NULL);
        INSERT INTO dep_graph_cache VALUES ('deleted-project', '{}', '2026-01-01');
      `);
      legacy.close();
      const db = new ReaderDatabase(dbPath);
      assert.equal(db.getDepGraphCache('deleted-project', null), null);
      db.close();
    } finally {
      removeTempDir(tmpDir);
    }
  });

  it('handles searchRepo hyphen queries (--), normalizes paths, and reads history cleanly', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codereader-fsbug-'));
    try {
      fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, 'src/app.py'), 'flag = "-v"\n', 'utf8');

      assert.equal(normalizeRelPath(tmpDir, './src/../src/app.py'), 'src/app.py');
      const slice = readFileSlice(tmpDir, './src/app.py');
      assert.equal(slice.path, 'src/app.py');

      const matches = searchRepo(tmpDir, '-v');
      assert.equal(matches.length, 1);
      assert.equal(matches[0].filePath, 'src/app.py');
    } finally {
      removeTempDir(tmpDir);
    }
  });

  it('deduplicates overlay layers on re-import with same name and baseCommit', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codereader-ovdup-'));
    try {
      const db = new ReaderDatabase(path.join(tmpDir, 'study.db'));
      const project = db.upsertProject(tmpDir, 'demo');
      db.upsertOverlayLayer({
        projectId: project.id,
        name: 'Team Guide',
        baseCommit: 'abc1234',
        baseBranch: 'main',
        annotations: [],
      });
      db.upsertOverlayLayer({
        projectId: project.id,
        name: 'Team Guide',
        baseCommit: 'abc1234',
        baseBranch: 'main',
        annotations: [
          {
            id: 'x1',
            filePath: 'a.py',
            symbolName: null,
            startLine: 1,
            endLine: 1,
            codeSnippet: 'x = 1',
            codeHash: hashSnippet('x = 1'),
            title: 'Note',
            contentMd: 'Updated',
            sourceType: 'user_note',
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        ],
      });
      const layers = db.listOverlayLayers(project.id);
      assert.equal(layers.length, 1);
      assert.equal(layers[0].annotationCount, 1);
      db.close();
    } finally {
      removeTempDir(tmpDir);
    }
  });

  it('currentCommit prefers live HEAD over stale pinnedCommit for local repos', () => {
    assert.equal(currentCommit({ pinnedCommit: 'c111111' }, 'c222222'), 'c222222');
    assert.equal(currentCommit({ pinnedCommit: 'c111111' }, null), 'c111111');
  });

  it('agyRunner decodes split UTF-8 chunks, flushes trailing JSON, and rejects on cancel/SIGTERM', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codereader-agy-'));
    const prevBin = process.env.AGY_BIN;
    try {
      const db = new ReaderDatabase(path.join(tmpDir, 'study.db'));
      const project = db.upsertProject(tmpDir, 'agy-test');

      const okJs = path.join(tmpDir, 'mock-agy-ok.mjs');
      fs.writeFileSync(
        okJs,
        `const prefix = Buffer.from('{"event":"step_update","step_update":{"text_delta":"');
const cjk = Buffer.from('中文测试', 'utf8');
const suffix = Buffer.from('"}}\\n');
process.stdout.write(Buffer.concat([prefix, cjk.subarray(0, 2)]));
setTimeout(() => {
  process.stdout.write(Buffer.concat([cjk.subarray(2), suffix]));
  // Write final result WITHOUT trailing newline
  process.stdout.write('{"event":"result","result":{"response":"中文测试"}}');
}, 15);
`,
        'utf8'
      );
      process.env.AGY_BIN = writeNodeMockBinary(tmpDir, 'mock-agy-ok', okJs);
      const events: string[] = [];
      const res1 = await runAgyStream(
        db,
        { project, context: null, action: 'qa', prompt: 'hi', isolated: true },
        (ev) => events.push(ev.type)
      ).done;
      assert.equal(res1.fullText, '中文测试');
      assert.ok(events.includes('result'));

      const hangJs = path.join(tmpDir, 'mock-agy-hang.mjs');
      fs.writeFileSync(
        hangJs,
        `process.stdout.write('{"event":"step_update","step_update":{"text_delta":"partial"}}\\n');
setInterval(() => {}, 1000);
`,
        'utf8'
      );
      process.env.AGY_BIN = writeNodeMockBinary(tmpDir, 'mock-agy-hang', hangJs);
      const runner = runAgyStream(
        db,
        { project, context: null, action: 'qa', prompt: 'hi', isolated: true },
        () => {}
      );
      setTimeout(() => runner.cancel(), 40);
      await assert.rejects(runner.done);
      db.close();
    } finally {
      if (prevBin === undefined) delete process.env.AGY_BIN;
      else process.env.AGY_BIN = prevBin;
      removeTempDir(tmpDir);
    }
  });

  it('LspManager treats files inside symlinked rootPath as internal and handles missing binary without crashing', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codereader-lsp-'));
    const realRoot = path.join(tmpDir, 'real');
    const linkRoot = path.join(tmpDir, 'link');
    fs.mkdirSync(realRoot, { recursive: true });
    fs.symlinkSync(realRoot, linkRoot, process.platform === 'win32' ? 'junction' : 'dir');
    const lsp = new LspManager();
    const prevPyright = process.env.PYRIGHT_BIN;
    try {
      fs.writeFileSync(
        path.join(realRoot, 'mod.py'),
        'def target_fn():\n    return 42\n\ndef caller():\n    return target_fn()\n',
        'utf8'
      );
      const locs = await lsp.definition(linkRoot, 'mod.py', 5, 12);
      assert.ok(locs.length >= 1, 'Expected pyright definition');
      assert.equal(locs[0].isExternal, false);
      assert.equal(locs[0].filePath, 'mod.py');

      // Missing pyright binary must reject promise cleanly rather than crashing Node with uncaught error
      process.env.PYRIGHT_BIN = path.join(tmpDir, 'missing-pyright-bin');
      const lspBad = new LspManager();
      await assert.rejects(lspBad.definition(realRoot, 'mod.py', 5, 12));
      lspBad.closeAll();
    } finally {
      if (prevPyright === undefined) delete process.env.PYRIGHT_BIN;
      else process.env.PYRIGHT_BIN = prevPyright;
      lsp.closeAll();
      removeTempDir(tmpDir);
    }
  });
});

describe('workspace roots & project attachment directories', () => {
  it('scans workspace roots for git repos up to depth 2 and skips hidden/ignored dirs', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codereader-ws-'));
    try {
      const wsRoot = path.join(tmpDir, 'Projects');
      const repo1 = path.join(wsRoot, 'repo-alpha');
      const repo2 = path.join(wsRoot, 'group', 'repo-beta');
      const hiddenRepo = path.join(wsRoot, '.hidden-repo');
      fs.mkdirSync(repo1, { recursive: true });
      fs.mkdirSync(repo2, { recursive: true });
      fs.mkdirSync(hiddenRepo, { recursive: true });
      execFileSync('git', ['init'], { cwd: repo1 });
      execFileSync('git', ['init'], { cwd: repo2 });
      execFileSync('git', ['init'], { cwd: hiddenRepo });

      const found = scanWorkspaceRepos([wsRoot]);
      assert.deepEqual(
        found.map((r) => r.name),
        ['repo-alpha', 'repo-beta']
      );
      assert.equal(found[0].rootPath, path.resolve(repo1));
    } finally {
      removeTempDir(tmpDir);
    }
  });

  it('persists app settings & switches between external bucket and repo_local .codereader with git exclude', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codereader-att-'));
    try {
      const db = new ReaderDatabase(path.join(tmpDir, 'study.db'));
      const repoDir = path.join(tmpDir, 'my-repo');
      const attachRoot = path.join(tmpDir, 'attachments');
      fs.mkdirSync(repoDir, { recursive: true });
      execFileSync('git', ['init'], { cwd: repoDir });

      const updated = db.updateAppSettings({
        workspaceRoots: [tmpDir, tmpDir],
        attachmentsRoot: attachRoot,
      });
      assert.deepEqual(updated.workspaceRoots, [path.resolve(tmpDir)]);
      assert.equal(updated.attachmentsRoot, path.resolve(attachRoot));

      const project = db.upsertProject(repoDir, 'my-repo');
      assert.equal(project.attachmentMode, 'external');
      const extDir = resolveProjectAttachmentDir(project, updated.attachmentsRoot);
      assert.ok(extDir.startsWith(path.resolve(attachRoot) + path.sep));

      const switched = db.setProjectAttachmentMode(project.id, 'repo_local')!;
      assert.equal(switched.attachmentMode, 'repo_local');
      const localDir = resolveProjectAttachmentDir(switched, updated.attachmentsRoot);
      assert.equal(localDir, path.join(path.resolve(repoDir), '.codereader'));

      assert.equal(ensureGitInfoExclude(repoDir, '.codereader/'), true);
      assert.equal(ensureGitInfoExclude(repoDir, '.codereader/'), false); // idempotent
      const excludeText = fs.readFileSync(path.join(repoDir, '.git/info/exclude'), 'utf8');
      assert.ok(excludeText.includes('.codereader/'));

      fs.mkdirSync(path.join(localDir, 'plans'), { recursive: true });
      fs.writeFileSync(path.join(localDir, 'plans', 'guide.md'), '# hello', 'utf8');
      const files = listAttachmentFiles(localDir);
      assert.equal(files.length, 1);
      assert.equal(files[0].category, 'plans');
      assert.equal(files[0].name, 'guide.md');
      db.close();
    } finally {
      removeTempDir(tmpDir);
    }
  });
});

describe('runtime descriptor, resource resolution & MCP discovery', () => {
  it('parses PORT=0 cleanly and manages owned runtime.json lifecycle', () => {
    assert.equal(parsePortEnv('0', 3456), 0);
    assert.equal(parsePortEnv('', 3456), 3456);
    assert.equal(parsePortEnv(undefined, 3456), 3456);
    assert.equal(parsePortEnv('not-a-port', 3456), 3456);
    assert.equal(parsePortEnv('54321', 3456), 54321);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gloss-runtime-'));
    try {
      const runtimeFile = path.join(tmpDir, 'runtime.json');
      writeRuntimeDescriptor(runtimeFile, {
        app: 'gloss',
        pid: process.pid,
        port: 54321,
        host: '127.0.0.1',
        mcpUrl: 'http://127.0.0.1:54321/mcp',
        ownedBy: 'desktop',
        updatedAt: new Date().toISOString(),
      });
      const loaded = readRuntimeDescriptor(runtimeFile);
      assert.equal(loaded?.port, 54321);
      assert.equal(loaded?.ownedBy, 'desktop');
      assert.equal(isPidAlive(process.pid), true);
      assert.equal(isPidAlive(99999999), false);

      // Should not remove descriptor owned by a different PID
      assert.equal(removeRuntimeDescriptorIfOwned(runtimeFile, process.pid + 1), false);
      assert.equal(fs.existsSync(runtimeFile), true);
      assert.equal(removeRuntimeDescriptorIfOwned(runtimeFile, process.pid), true);
      assert.equal(fs.existsSync(runtimeFile), false);
    } finally {
      removeTempDir(tmpDir);
    }
  });

  it('resolves GLOSS_RESOURCE_DIR resources first and classifies JS entrypoints', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gloss-res-'));
    const prev = process.env.GLOSS_RESOURCE_DIR;
    try {
      const pyScript = path.join(tmpDir, 'scripts', 'py_dep_graph.py');
      fs.mkdirSync(path.dirname(pyScript), { recursive: true });
      fs.writeFileSync(pyScript, 'print(1)\n', 'utf8');
      process.env.GLOSS_RESOURCE_DIR = tmpDir;

      assert.equal(
        resolveBundledResource(['scripts/py_dep_graph.py'], '/nonexistent'),
        pyScript
      );
      assert.equal(isJsEntrypoint('/app/pyright/langserver.index.js'), true);
      assert.equal(isJsEntrypoint('/usr/local/bin/pyright-langserver'), false);
    } finally {
      if (prev === undefined) delete process.env.GLOSS_RESOURCE_DIR;
      else process.env.GLOSS_RESOURCE_DIR = prev;
      removeTempDir(tmpDir);
    }
  });

  it('ignores dead PIDs when discovering live MCP target', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gloss-mcp-'));
    try {
      const runtimeFile = path.join(tmpDir, 'runtime.json');
      writeRuntimeDescriptor(runtimeFile, {
        app: 'gloss',
        pid: 99999999,
        port: 54321,
        host: '127.0.0.1',
        mcpUrl: 'http://127.0.0.1:54321/mcp',
        ownedBy: 'desktop',
        updatedAt: new Date().toISOString(),
      });
      const target = await discoverLiveMcpTarget(runtimeFile, 100);
      assert.equal(target, null);
    } finally {
      removeTempDir(tmpDir);
    }
  });
});

describe('multi-harness pluggable runner & DB persistence', () => {
  it('expands arg templates safely and omits empty optional flags', () => {
    const noModel = expandArgsTemplate(
      ['-p', '{prompt}', '--model', '{model}', '--conversation', '{sessionId}'],
      { prompt: 'hello', model: '', rootPath: '/repo', sessionId: null },
      'arg'
    );
    assert.deepEqual(noModel, ['-p', 'hello']);

    const withBoth = expandArgsTemplate(
      ['-p', '{prompt}', '--model', '{model}', '--conversation', '{sessionId}'],
      { prompt: 'hello', model: 'gpt-5', rootPath: '/repo', sessionId: 'sess-9' },
      'arg'
    );
    assert.deepEqual(withBoth, [
      '-p',
      'hello',
      '--model',
      'gpt-5',
      '--conversation',
      'sess-9',
    ]);

    const stdinNoPrompt = expandArgsTemplate(['--cwd', '{rootPath}'], { prompt: 'hi', rootPath: '/r' }, 'stdin');
    assert.deepEqual(stdinNoPrompt, ['--cwd', '/r']);
  });

  it('parses Codex JSONL and Claude stream-json events without duplicating deltas', () => {
    const events: string[] = [];
    const sessions: string[] = [];
    const state = {
      harnessId: 'codex',
      fullText: '',
      capturedSessionId: null as string | null,
      codexItemText: new Map<string, string>(),
      sawResultEvent: false,
    };
    parseStructuredEventLine(
      JSON.stringify({ type: 'thread.started', thread_id: 'thr_123' }),
      state,
      (ev) => events.push(ev.type),
      (sid) => sessions.push(sid)
    );
    parseStructuredEventLine(
      JSON.stringify({
        type: 'item.updated',
        item: { id: 'msg1', type: 'agent_message', text: 'Hello' },
      }),
      state,
      (ev) => {
        if (ev.type === 'delta') events.push(`d:${ev.text}`);
      },
      () => {}
    );
    parseStructuredEventLine(
      JSON.stringify({
        type: 'item.completed',
        item: { id: 'msg1', type: 'agent_message', text: 'Hello world' },
      }),
      state,
      (ev) => {
        if (ev.type === 'delta') events.push(`d:${ev.text}`);
      },
      () => {}
    );
    parseStructuredEventLine(
      JSON.stringify({ type: 'turn.completed' }),
      state,
      (ev) => events.push(ev.type),
      () => {}
    );
    assert.deepEqual(sessions, ['thr_123']);
    assert.equal(state.fullText, 'Hello world');
    assert.deepEqual(events, ['init', 'd:Hello', 'd: world', 'result']);

    const claudeState = {
      harnessId: 'claude',
      fullText: '',
      capturedSessionId: null as string | null,
      codexItemText: new Map<string, string>(),
      sawResultEvent: false,
    };
    parseStructuredEventLine(
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'cl_abc' }),
      claudeState,
      () => {},
      () => {}
    );
    parseStructuredEventLine(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Claude reply' } },
      }),
      claudeState,
      () => {},
      () => {}
    );
    assert.equal(claudeState.capturedSessionId, 'cl_abc');
    assert.equal(claudeState.fullText, 'Claude reply');
  });

  it('switches project harness cleanly, isolates sessions, and supports custom stdin plain-text CLI', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gloss-harness-'));
    const prevCodex = process.env.CODEX_BIN;
    let db: ReaderDatabase | null = null;
    try {
      db = new ReaderDatabase(path.join(tmpDir, 'study.db'));
      const project = db.upsertProject(tmpDir, 'harness-proj');

      // Seed prior study context (from agy)
      db.setProjectHarnessSession(project.id, 'agy', 'agy-conv-1');
      db.addQaMessage({
        projectId: project.id,
        filePath: 'src/main.rs',
        startLine: 1,
        endLine: 5,
        question: 'How does startup work?',
        answerMd: 'Bootstraps Tokio runtime.',
      });

      // Mock Codex CLI binary
      const codexJs = path.join(tmpDir, 'mock-codex.mjs');
      fs.writeFileSync(
        codexJs,
        `console.log(JSON.stringify({ type: 'thread.started', thread_id: 'codex-thr-99' }));
console.log(JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'Codex took over: ' + process.argv.slice(2).join(' ').includes('Prior Study Context') } }));
console.log(JSON.stringify({ type: 'turn.completed' }));
`,
        'utf8'
      );
      const codexBin = writeNodeMockBinary(tmpDir, 'mock-codex', codexJs);
      process.env.CODEX_BIN = codexBin;

      const updatedProj = db.setProjectHarnessId(project.id, 'codex')!;
      assert.equal(updatedProj.harnessId, 'codex');

      const codexRes = await runHarnessStream(
        db,
        { project: updatedProj, context: null, action: 'qa', prompt: 'explain startup' },
        () => {}
      ).done;
      assert.equal(codexRes.conversationId, 'codex-thr-99');
      assert.equal(codexRes.fullText, 'Codex took over: true');
      // Preserves agy session untouched while storing codex session separately
      assert.equal(db.getProjectHarnessSession(project.id, 'agy'), 'agy-conv-1');
      assert.equal(db.getProjectHarnessSession(project.id, 'codex'), 'codex-thr-99');

      // Custom stdin + plain-text CLI harness
      const customJs = path.join(tmpDir, 'custom-cli.mjs');
      fs.writeFileSync(
        customJs,
        `let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => input += d);
process.stdin.on('end', () => {
  process.stdout.write('custom ok len=' + input.length + '\\n');
});
`,
        'utf8'
      );
      const customBin = writeNodeMockBinary(tmpDir, 'custom-cli', customJs);

      db.updateAppSettings({
        defaultHarnessId: 'agy',
        customHarnesses: [
          {
            id: 'my-agent',
            name: 'My Agent',
            command: customBin,
            argsTemplate: ['--root', '{rootPath}'],
            promptMode: 'stdin',
            outputMode: 'plain-text',
          },
        ],
      });

      const list = listAllHarnesses(db);
      assert.ok(list.harnesses.some((h) => h.id === 'my-agent' && h.installed === true));

      const projCustom = db.setProjectHarnessId(project.id, 'my-agent')!;
      const customRes = await runHarnessStream(
        db,
        { project: projCustom, context: null, action: 'qa', prompt: 'custom question' },
        () => {}
      ).done;
      assert.ok(customRes.fullText.startsWith('custom ok len='));
    } finally {
      db?.close();
      if (prevCodex === undefined) delete process.env.CODEX_BIN;
      else process.env.CODEX_BIN = prevCodex;
      removeTempDir(tmpDir);
    }
  });

  it('cross-platform helpers handle Windows rg drive-colon lines, .cmd shims, and PATHEXT resolution', () => {
    assert.deepEqual(parseRgLineMatch('src\\core\\api.rs:42:pub fn run() {', '/tmp/repo'), {
      filePath: 'src/core/api.rs',
      line: 42,
      text: 'pub fn run() {',
    });
    assert.deepEqual(
      parseRgLineMatch('C:\\Users\\demo\\repo\\src\\main.py:17:def main():', 'C:\\Users\\demo\\repo'),
      {
        filePath: 'src/main.py',
        line: 17,
        text: 'def main():',
      }
    );
    assert.equal(parseRgLineMatch('invalid-line', '/tmp/repo'), null);

    assert.equal(shouldUseCommandShell('C:\\npm\\codex.cmd', 'win32'), true);
    assert.equal(shouldUseCommandShell('C:\\bin\\codex.exe', 'win32'), false);
    assert.equal(shouldUseCommandShell('/usr/local/bin/codex.cmd', 'linux'), false);

    const winDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gloss-win-bin-'));
    try {
      const cmdFile = path.join(winDir, 'fakecli.cmd');
      fs.writeFileSync(cmdFile, '@echo off\r\n', 'utf8');
      const resolved = resolveCommandBinary('fakecli', 'win32', {
        PATH: winDir,
        PATHEXT: '.EXE;.CMD',
      });
      assert.equal(resolved, path.join(winDir, 'fakecli.cmd'));

      const npmShim = '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n';
      assert.equal(
        parseCmdShimScript('C:\\Users\\demo\\AppData\\Roaming\\npm\\codex.cmd', npmShim),
        'C:\\Users\\demo\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js'
      );
      assert.equal(
        parseCmdShimScript('C:\\tmp\\mock.cmd', '@echo off\r\n"C:\\node.exe" "C:\\tmp\\mock.mjs" %*\r\n'),
        'C:\\tmp\\mock.mjs'
      );
    } finally {
      removeTempDir(winDir);
    }
  });

  it('retries pre-output transient network failures with backoff without leaking failed sessions or retrying post-output', async () => {
    assert.equal(
      isTransientNetworkError(
        'error: Eligibility check failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": EOF'
      ),
      true
    );
    assert.equal(
      isTransientNetworkError('Post "https://example.com": net/http: TLS handshake timeout'),
      true
    );
    assert.equal(
      isTransientNetworkError('Get "https://aicode.googleapis.com": context deadline exceeded'),
      true
    );
    assert.equal(isTransientNetworkError('read ECONNRESET'), true);
    assert.equal(isTransientNetworkError('Eligibility check failed: failure_kind=ineligible'), false);
    assert.equal(isTransientNetworkError('You are not logged into Antigravity'), false);
    assert.equal(isTransientNetworkError('HTTP 401 unauthorized'), false);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gloss-retry-'));
    const prevBin = process.env.AGY_BIN;
    let db: ReaderDatabase | null = null;
    try {
      db = new ReaderDatabase(path.join(tmpDir, 'study.db'));
      const project = db.upsertProject(tmpDir, 'retry-proj');
      const countFile = path.join(tmpDir, 'attempts.txt');

      // 1) Fails twice before any text delta with EOF, then succeeds on 3rd attempt
      const flakyJs = path.join(tmpDir, 'flaky-agy.mjs');
      fs.writeFileSync(
        flakyJs,
        `import fs from 'node:fs';
const countFile = ${JSON.stringify(countFile)};
const n = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, 'utf8')) + 1 : 1;
fs.writeFileSync(countFile, String(n), 'utf8');
if (n <= 2) {
  // Emit a failed-attempt init session that must NOT overwrite saved session state
  console.log(JSON.stringify({ event: 'init', conversation_id: 'dead-attempt-' + n }));
  console.error('error: Eligibility check failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": EOF');
  process.exit(1);
}
console.log(JSON.stringify({ event: 'init', conversation_id: 'good-conv-3' }));
console.log(JSON.stringify({ event: 'step_update', step_update: { text_delta: 'Recovered OK' } }));
console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'good-conv-3', response: 'Recovered OK' } }));
`,
        'utf8'
      );
      process.env.AGY_BIN = writeNodeMockBinary(tmpDir, 'flaky-agy', flakyJs);

      const events1: Array<{ type: string; stepType?: string; state?: string }> = [];
      const res1 = await runHarnessStream(
        db,
        {
          project,
          context: null,
          action: 'qa',
          prompt: 'hello',
          retryDelaysMs: [10, 15],
        },
        (ev) => events1.push({ type: ev.type, stepType: ev.stepType, state: ev.state })
      ).done;

      assert.equal(res1.fullText, 'Recovered OK');
      assert.equal(res1.conversationId, 'good-conv-3');
      assert.equal(db.getProjectHarnessSession(project.id, 'agy'), 'good-conv-3');
      assert.equal(fs.readFileSync(countFile, 'utf8'), '3');
      assert.equal(
        events1.some((e) => e.type === 'error'),
        false,
        'Suppressed transient error events must not reach UI before final outcome'
      );
      const retrySteps = events1.filter((e) => e.type === 'step' && e.stepType === 'network_retry');
      assert.deepEqual(
        retrySteps.map((s) => s.state),
        ['1/2', '2/2']
      );

      // 2) Fails AFTER streaming partial output -> must NOT retry
      const postOutputCount = path.join(tmpDir, 'post-attempts.txt');
      const partialFailJs = path.join(tmpDir, 'partial-fail.mjs');
      fs.writeFileSync(
        partialFailJs,
        `import fs from 'node:fs';
const f = ${JSON.stringify(postOutputCount)};
const n = fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) + 1 : 1;
fs.writeFileSync(f, String(n), 'utf8');
console.log(JSON.stringify({ event: 'step_update', step_update: { text_delta: 'partial...' } }));
console.error('Post "https://daily-cloudcode-pa.googleapis.com": EOF');
process.exit(1);
`,
        'utf8'
      );
      process.env.AGY_BIN = writeNodeMockBinary(tmpDir, 'partial-fail', partialFailJs);
      const events2: string[] = [];
      await assert.rejects(
        runHarnessStream(
          db,
          { project, context: null, action: 'qa', prompt: 'hi', isolated: true, retryDelaysMs: [10, 15] },
          (ev) => events2.push(ev.type)
        ).done,
        /EOF/
      );
      assert.equal(fs.readFileSync(postOutputCount, 'utf8'), '1');
      assert.ok(events2.includes('delta'));
      assert.ok(events2.includes('error'));

      // 3) Cancel while sleeping in backoff aborts immediately without running attempt 2
      const cancelCount = path.join(tmpDir, 'cancel-attempts.txt');
      const failOnceJs = path.join(tmpDir, 'fail-cancel.mjs');
      fs.writeFileSync(
        failOnceJs,
        `import fs from 'node:fs';
const f = ${JSON.stringify(cancelCount)};
const n = fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) + 1 : 1;
fs.writeFileSync(f, String(n), 'utf8');
console.error('read ECONNRESET');
process.exit(1);
`,
        'utf8'
      );
      process.env.AGY_BIN = writeNodeMockBinary(tmpDir, 'fail-cancel', failOnceJs);
      const runner3 = runHarnessStream(
        db,
        { project, context: null, action: 'qa', prompt: 'hi', isolated: true, retryDelaysMs: [5000] },
        (ev) => {
          if (ev.type === 'step' && ev.stepType === 'network_retry') {
            setTimeout(() => runner3.cancel(), 5);
          }
        }
      );
      const started = Date.now();
      await assert.rejects(runner3.done, /cancelled/i);
      assert.ok(Date.now() - started < 1500, 'Cancel should abort backoff sleep immediately');
      assert.equal(fs.readFileSync(cancelCount, 'utf8'), '1');
    } finally {
      db?.close();
      if (prevBin === undefined) delete process.env.AGY_BIN;
      else process.env.AGY_BIN = prevBin;
      removeTempDir(tmpDir);
    }
  });
});
