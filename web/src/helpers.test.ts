import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildWindowUrlSearch,
  computeNextPinchZoom,
  consumeSseReadable,
  filterEnabledOverlayAnnotations,
  formatStreamStepStatus,
  isEditableTarget,
  isMarkdownBlockCode,
  loadWindowSessionState,
  matchMermaidNodeLink,
  parseWindowUrlSearch,
  resolveInitialProjectId,
  saveWindowSessionState,
  summarizeQaPreview,
  syncExpandedQaIds,
} from './helpers';
import type { Annotation, DiagramNodeLink, LspSymbolNode, OverlayLayer } from './types';
import { loadSavedLocale, saveLocale, tr } from './i18n';
import { mergeModelOptions } from './models';
import { collectSemanticTokens, encodeSemanticTokens } from './semanticTokens';

describe('web pure helpers', () => {
  it('isEditableTarget blocks INPUT/SELECT/TEXTAREA/contentEditable while allowing Monaco inputarea', () => {
    assert.equal(isEditableTarget({ tagName: 'INPUT' } as unknown as EventTarget), true);
    assert.equal(isEditableTarget({ tagName: 'SELECT' } as unknown as EventTarget), true);
    assert.equal(isEditableTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget), true);
    assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget), true);
    assert.equal(
      isEditableTarget({
        tagName: 'TEXTAREA',
        classList: { contains: (c: string) => c === 'inputarea' },
      } as unknown as EventTarget),
      false
    );
  });

  it('consumeSseReadable flushes split UTF-8 and trailing EOF event without \\n\\n', async () => {
    const enc = new TextEncoder();
    const part1 = enc.encode('data: {"text":"中');
    const full = enc.encode('data: {"text":"中文"}\n\ndata: {"done":true}');
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(part1);
        controller.enqueue(full.subarray(part1.length));
        controller.close();
      },
    });
    const events: Array<Record<string, unknown>> = [];
    await consumeSseReadable<Record<string, unknown>>(stream, (ev) => events.push(ev));
    assert.deepEqual(events, [{ text: '中文' }, { done: true }]);
  });

  it('isMarkdownBlockCode distinguishes language-less fenced blocks from inline spans', () => {
    assert.equal(isMarkdownBlockCode('language-python', 'print(1)'), true);
    assert.equal(isMarkdownBlockCode(undefined, 'foo.py:10\n'), true);
    assert.equal(
      isMarkdownBlockCode(undefined, 'foo.py:10', { position: { start: { line: 3 }, end: { line: 5 } } }),
      true
    );
    assert.equal(
      isMarkdownBlockCode(undefined, 'foo.py:10', { position: { start: { line: 3 }, end: { line: 3 } } }),
      false
    );
  });

  it('matchMermaidNodeLink prefers exact/longest match so A does not shadow API', () => {
    const entries: Array<[string, DiagramNodeLink]> = [
      ['A', { filePath: 'a.py', line: 1 }],
      ['API', { filePath: 'api.py', line: 10 }],
    ];
    assert.equal(matchMermaidNodeLink('flowchart-API-1', 'API Gateway', entries)?.[0], 'API');
    assert.equal(matchMermaidNodeLink('', 'API', entries)?.[0], 'API');
    assert.equal(matchMermaidNodeLink('', 'A', entries)?.[0], 'A');
  });

  it('computeNextPinchZoom escapes MIN_ZOOM on tiny zoom-in wheel deltas', () => {
    const next = computeNextPinchZoom(0.2, -3, 0.2, 5.0);
    assert.ok(next > 0.2, `Expected > 0.2, got ${next}`);
  });

  it('filterEnabledOverlayAnnotations strips disabled or deleted layer entries across all files', () => {
    const overlays: OverlayLayer[] = [
      {
        id: 'l1',
        projectId: 'p',
        name: 'Keep',
        remoteUrl: null,
        baseCommit: 'abc',
        baseBranch: 'main',
        sourcePath: null,
        enabled: true,
        annotations: [],
        annotationCount: 0,
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'l2',
        projectId: 'p',
        name: 'Off',
        remoteUrl: null,
        baseCommit: 'abc',
        baseBranch: 'main',
        sourcePath: null,
        enabled: false,
        annotations: [],
        annotationCount: 0,
        createdAt: '',
        updatedAt: '',
      },
    ];
    const anns = [
      { id: 'local', filePath: 'a.py' },
      { id: 'ov1', filePath: 'a.py', layerId: 'l1' },
      { id: 'ov2', filePath: 'b.py', layerId: 'l2' },
      { id: 'ov3', filePath: 'c.py', layerId: 'deleted-layer' },
    ] as Annotation[];
    const filtered = filterEnabledOverlayAnnotations(anns, overlays);
    assert.deepEqual(
      filtered.map((a) => a.id),
      ['local', 'ov1']
    );
  });

  it('window URL & sessionStorage helpers preserve independent multi-window project/file state', () => {
    const qs = buildWindowUrlSearch({
      projectId: 'proj-codex',
      filePath: 'codex-rs/core/src/lib.rs',
      line: 42,
      commit: 'cfbdbdc',
    });
    assert.deepEqual(parseWindowUrlSearch(qs), {
      projectId: 'proj-codex',
      filePath: 'codex-rs/core/src/lib.rs',
      line: 42,
      commit: 'cfbdbdc',
      overview: undefined,
    });
    assert.deepEqual(
      parseWindowUrlSearch(buildWindowUrlSearch({ projectId: 'proj-vllm', overview: true })),
      {
        projectId: 'proj-vllm',
        filePath: undefined,
        line: undefined,
        commit: undefined,
        overview: true,
      }
    );

    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    saveWindowSessionState(fakeStorage, {
      activeProjectId: 'proj-vllm',
      byProject: {
        'proj-vllm': {
          openFiles: ['vllm/v1/engine/async_llm.py'],
          activeFile: 'vllm/v1/engine/async_llm.py',
          showOverview: false,
          viewCommit: null,
          focusLine: 18,
        },
      },
    });
    const loaded = loadWindowSessionState(fakeStorage);
    assert.equal(loaded.activeProjectId, 'proj-vllm');
    assert.equal(loaded.byProject['proj-vllm']?.activeFile, 'vllm/v1/engine/async_llm.py');
    assert.equal(loaded.byProject['proj-vllm']?.focusLine, 18);

    // Clean launch (no URL query, empty sessionStorage) must NOT auto-open last project
    assert.equal(
      resolveInitialProjectId(['proj-a', 'proj-b'], {}, { byProject: {} }),
      undefined
    );
    assert.equal(
      resolveInitialProjectId(['proj-a', 'proj-b'], { projectId: 'proj-b' }, { byProject: {} }),
      'proj-b'
    );
    assert.equal(
      resolveInitialProjectId(['proj-a', 'proj-b'], {}, { activeProjectId: 'proj-a', byProject: {} }),
      'proj-a'
    );
  });

  it('extracts cross-language semantic tokens for Rust, Python, and LSP symbols while masking comments/strings', () => {
    const rustCode = [
      '/// Doc comment mentioning AgentStatus',
      'use crate::agent::types::AgentExecutionGuard;',
      'const MAX_LEN: usize = 64;',
      'fn spawn_agent(ctx: Context, label: &str) {',
      '    println!("AgentExecutionGuard {}", ctx.id);',
      '}',
    ].join('\n');

    const rustToks = collectSemanticTokens(rustCode, 'rust');
    const rustSummary = rustToks.map((t) => {
      const slice = rustCode.split('\n')[t.line].slice(t.startChar, t.startChar + t.length);
      return `${slice}:${t.tokenType}`;
    });
    assert.ok(rustSummary.includes('crate:parameter'));
    assert.ok(rustSummary.includes('agent:namespace'));
    assert.ok(rustSummary.includes('types:namespace'));
    assert.ok(rustSummary.includes('AgentExecutionGuard:type'));
    assert.ok(rustSummary.includes('MAX_LEN:enumMember'));
    assert.ok(rustSummary.includes('spawn_agent:function'));
    assert.ok(rustSummary.includes('Context:type'));
    assert.ok(rustSummary.includes('println!:macro'));
    assert.ok(rustSummary.includes('ctx:parameter'));
    assert.ok(rustSummary.includes('id:property'));
    // Must not tokenize identifiers inside doc comment or string literal
    assert.ok(!rustSummary.includes('AgentStatus:type'));
    assert.equal(
      rustSummary.filter((s) => s === 'AgentExecutionGuard:type').length,
      1
    );

    const pyCode = [
      'from vllm.v1.core import Scheduled',
      'TYPE_CHECKING = False',
      'def step(self, model_cfg):',
      '    return model_cfg.run()',
    ].join('\n');
    const pyLsp: LspSymbolNode[] = [
      { name: 'step', kind: 'function', line: 3, endLine: 4, column: 1, children: [] },
    ];
    const pyToks = collectSemanticTokens(pyCode, 'python', pyLsp);
    const pySummary = pyToks.map((t) => {
      const slice = pyCode.split('\n')[t.line].slice(t.startChar, t.startChar + t.length);
      return `${slice}:${t.tokenType}`;
    });
    assert.ok(pySummary.includes('vllm:namespace'));
    assert.ok(pySummary.includes('Scheduled:type'));
    assert.ok(pySummary.includes('TYPE_CHECKING:enumMember'));
    assert.ok(pySummary.includes('self:parameter'));
    assert.ok(pySummary.includes('model_cfg:parameter'));
    assert.ok(pySummary.includes('run:method'));

    const encoded = encodeSemanticTokens(pyToks);
    assert.equal(encoded.length % 5, 0);
    assert.ok(encoded.length > 0);
  });

  it('bilingual locale helpers resolve zh/en labels and persist preferences safely', () => {
    assert.equal(tr('zh', '打开仓库', 'Open Repo'), '打开仓库');
    assert.equal(tr('en', '打开仓库', 'Open Repo'), 'Open Repo');

    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    assert.equal(loadSavedLocale(fakeStorage), 'zh');
    saveLocale('en', fakeStorage);
    assert.equal(loadSavedLocale(fakeStorage), 'en');
    saveLocale('zh', fakeStorage);
    assert.equal(loadSavedLocale(fakeStorage), 'zh');

    const enModels = mergeModelOptions(['custom-llm'], 'en');
    assert.ok(enModels.some((m) => m.label.includes('Fast')));
    assert.ok(enModels.some((m) => m.label === 'custom-llm (custom)'));

    assert.equal(
      formatStreamStepStatus({ stepType: 'network_retry', state: '1/2' }, 'agy', 'zh', 'qa'),
      '网络波动，正在自动重试 (1/2)...'
    );
    assert.equal(
      formatStreamStepStatus({ stepType: 'network_retry', state: '2/2' }, 'agy', 'en', 'explain'),
      'Network hiccup, retrying (2/2)...'
    );
    assert.equal(
      formatStreamStepStatus({ stepType: 'ast_scan' }, 'agy', 'en', 'diagram'),
      'Scanning AST dependency graph...'
    );
  });

  it('manages collapsible Q&A card state (newest expanded on load, multi-open preserved on new message, preview summary)', () => {
    const initial = syncExpandedQaIds(new Set(), new Set(), [
      { id: 'q-new' },
      { id: 'q-old-1' },
      { id: 'q-old-2' },
    ]);
    assert.deepEqual([...initial.expandedIds], ['q-new']);
    assert.equal(initial.seenIds.size, 3);

    // User manually opens an older card alongside newest for side-by-side comparison
    const userOpened = new Set(initial.expandedIds);
    userOpened.add('q-old-2');

    // A fresh Q&A arrives at the top -> opens automatically without collapsing user-opened cards
    const afterAsk = syncExpandedQaIds(userOpened, initial.seenIds, [
      { id: 'q-brand-new' },
      { id: 'q-new' },
      { id: 'q-old-1' },
      { id: 'q-old-2' },
    ]);
    assert.deepEqual([...afterAsk.expandedIds].sort(), ['q-brand-new', 'q-new', 'q-old-2'].sort());

    // Filtering/re-passing the same messages preserves manual collapse-all state
    const afterCollapse = syncExpandedQaIds(new Set(), afterAsk.seenIds, [
      { id: 'q-brand-new' },
      { id: 'q-new' },
      { id: 'q-old-1' },
      { id: 'q-old-2' },
    ]);
    assert.equal(afterCollapse.expandedIds.size, 0);

    // Strips markdown links/formatting into a clean single-line summary
    const md = '### Entry\nLook at [Engine](file:///repo/engine.py#L10) and `add_request()`\n```py\nx = 1\n```';
    assert.equal(summarizeQaPreview(md), 'Entry Look at Engine and add_request() [code]');
  });
});
