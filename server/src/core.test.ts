import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { hashSnippet, ReaderDatabase } from './db.js';
import { listAllFiles, reanchorSnippet, resolveSafePath, validateRange } from './fsReader.js';
import type { LspManager } from './lspManager.js';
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
      fs.symlinkSync(secretFile, symlinkPath);

      assert.equal(resolveSafePath(tmpRoot, 'main.py'), okFile);
      assert.throws(() => resolveSafePath(tmpRoot, '../outside.txt'), /escapes project root/);
      assert.throws(() => resolveSafePath(tmpRoot, 'escape.txt'), /Symlink escapes project root/);

      const good = validateRange(tmpRoot, 'main.py', 1, 3);
      assert.equal(good.ok, true);
      const oob = validateRange(tmpRoot, 'main.py', 1, 99);
      assert.equal(oob.ok, false);
      const missing = validateRange(tmpRoot, 'nope.py', 1, 1);
      assert.equal(missing.ok, false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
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
      fs.rmSync(tmpRoot, { recursive: true, force: true });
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
    try {
      const dbPath = path.join(tmpDir, 'study.db');
      const db = new ReaderDatabase(dbPath);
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
      fs.rmSync(tmpDir, { recursive: true, force: true });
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
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
