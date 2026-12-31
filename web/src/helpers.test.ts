import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildWindowUrlSearch,
  computeNextPinchZoom,
  consumeSseReadable,
  filterEnabledOverlayAnnotations,
  isEditableTarget,
  isMarkdownBlockCode,
  loadWindowSessionState,
  matchMermaidNodeLink,
  parseWindowUrlSearch,
  saveWindowSessionState,
} from './helpers';
import type { Annotation, DiagramNodeLink, OverlayLayer } from './types';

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
  });
});
