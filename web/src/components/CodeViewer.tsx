import Editor, { loader, type OnMount } from '@monaco-editor/react';
import { Eye, EyeOff, MessageSquarePlus, Sparkles } from 'lucide-react';
import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import { useEffect, useRef, useState } from 'react';
import type { Annotation } from '../types';
import { ExplainPopover } from './ExplainPopover';

(self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
  getWorker(_: unknown, label: string) {
    if (label === 'json') return new jsonWorker();
    if (label === 'typescript' || label === 'javascript') return new tsWorker();
    return new editorWorker();
  },
};

loader.config({ monaco });

export interface CodeSelection {
  filePath: string;
  startLine: number;
  endLine: number;
  selectedText: string;
}

interface CodeViewerProps {
  projectId: string;
  filePath: string | null;
  content: string;
  annotations: Annotation[];
  focusLine: number | null;
  annotating: boolean;
  onSelectionChange: (sel: CodeSelection | null) => void;
  onAnnotateSelection: (sel: CodeSelection) => void;
  onAskSelection: (sel: CodeSelection) => void;
  onDeleteAnnotation: (id: string) => void;
  onPinAnnotation: (payload: {
    filePath: string;
    startLine: number;
    endLine: number;
    codeSnippet: string;
    title: string;
    contentMd: string;
  }) => Promise<void>;
}

function detectLanguage(filePath: string | null): string {
  if (!filePath) return 'plaintext';
  const ext = filePath.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    py: 'python',
    ts: 'typescript',
    tsx: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    json: 'json',
    md: 'markdown',
    yaml: 'yaml',
    yml: 'yaml',
    sh: 'shell',
    bash: 'shell',
    rs: 'rust',
    go: 'go',
    cpp: 'cpp',
    cc: 'cpp',
    cxx: 'cpp',
    cu: 'cpp',
    cuh: 'cpp',
    c: 'c',
    h: 'cpp',
    hpp: 'cpp',
    sql: 'sql',
    toml: 'ini',
    css: 'css',
    html: 'html',
  };
  return map[ext] ?? 'plaintext';
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderSimpleMdHtml(md: string): string {
  const escaped = escapeHtml(md);
  return escaped
    .replace(/`([^`]+)`/g, '<code style="background:rgba(110,118,129,0.25);padding:1px 4px;border-radius:3px;font-family:var(--font-mono);font-size:11px;">$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br/>');
}

export function CodeViewer({
  projectId,
  filePath,
  content,
  annotations,
  focusLine,
  annotating,
  onSelectionChange,
  onAnnotateSelection,
  onAskSelection,
  onDeleteAnnotation,
  onPinAnnotation,
}: CodeViewerProps) {
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const editorBodyRef = useRef<HTMLDivElement | null>(null);
  const decorationsRef = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const viewZoneIdsRef = useRef<string[]>([]);
  const [showAnnotations, setShowAnnotations] = useState(true);
  const [collapsedIds, setCollapsedIds] = useState<Record<string, boolean>>({});
  const [selection, setSelection] = useState<CodeSelection | null>(null);
  const [pillVisible, setPillVisible] = useState(false);
  const [popoverAnchor, setPopoverAnchor] = useState<{ top: number; left: number } | null>(null);
  const [popoverDismissed, setPopoverDismissed] = useState(false);
  const [explainExpanded, setExplainExpanded] = useState(false);
  const [lockedSelection, setLockedSelection] = useState<CodeSelection | null>(null);
  const explainExpandedRef = useRef(false);
  explainExpandedRef.current = explainExpanded;
  const isMouseDownRef = useRef(false);
  const settleTimerRef = useRef<number | null>(null);

  const filePathRef = useRef(filePath);
  filePathRef.current = filePath;

  const computeAnchor = (editor: monaco.editor.IStandaloneCodeEditor, sel: monaco.Selection) => {
    const startPos = editor.getScrolledVisiblePosition({
      lineNumber: sel.startLineNumber,
      column: sel.startColumn,
    });
    const endPos = editor.getScrolledVisiblePosition({
      lineNumber: sel.endLineNumber,
      column: sel.endColumn,
    });
    const box = editorBodyRef.current?.getBoundingClientRect();
    const maxLeft = box ? Math.max(12, box.width - 540) : 400;
    const maxTop = box ? Math.max(8, box.height - 64) : 400;

    // Prefer placing the bar cleanly above selection start so it never sits under the dragging cursor
    if (startPos && startPos.top >= 46) {
      return {
        top: Math.min(Math.max(8, startPos.top - 40), maxTop),
        left: Math.min(Math.max(12, startPos.left), maxLeft),
      };
    }
    if (endPos) {
      return {
        top: Math.min(Math.max(8, endPos.top + endPos.height + 8), maxTop),
        left: Math.min(Math.max(12, endPos.left), maxLeft),
      };
    }
    return { top: 12, left: 24 };
  };

  const commitSelection = (editor: monaco.editor.IStandaloneCodeEditor) => {
    const currentPath = filePathRef.current;
    const model = editor.getModel();
    const sel = editor.getSelection();
    if (!currentPath || !model || !sel || sel.isEmpty()) {
      setSelection(null);
      setPillVisible(false);
      onSelectionChange(null);
      return;
    }
    const text = model.getValueInRange(sel);
    if (!text.trim()) {
      setSelection(null);
      setPillVisible(false);
      onSelectionChange(null);
      return;
    }
    const next: CodeSelection = {
      filePath: currentPath,
      startLine: sel.startLineNumber,
      endLine: sel.endLineNumber,
      selectedText: text,
    };
    setSelection(next);
    if (!explainExpandedRef.current) {
      setPopoverDismissed(false);
      setLockedSelection(next);
      setPopoverAnchor(computeAnchor(editor, sel));
      setPillVisible(true);
    }
    onSelectionChange(next);
  };

  const handleMount: OnMount = (editor) => {
    editorRef.current = editor;
    decorationsRef.current = editor.createDecorationsCollection();

    editor.onMouseDown(() => {
      isMouseDownRef.current = true;
      if (settleTimerRef.current) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
      // Hide unexpanded pill immediately when user starts a new drag/click
      if (!explainExpandedRef.current) {
        setPillVisible(false);
      }
    });

    const onWindowMouseUp = () => {
      if (!isMouseDownRef.current) return;
      isMouseDownRef.current = false;
      if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = window.setTimeout(() => {
        commitSelection(editor);
      }, 40);
    };
    window.addEventListener('mouseup', onWindowMouseUp);
    editor.onDidDispose(() => {
      window.removeEventListener('mouseup', onWindowMouseUp);
      if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
    });

    editor.onDidChangeCursorSelection(() => {
      // Never churn state or show floating UI while user is actively dragging
      if (isMouseDownRef.current) return;

      const sel = editor.getSelection();
      if (!sel || sel.isEmpty()) {
        if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
        setSelection(null);
        setPillVisible(false);
        onSelectionChange(null);
        return;
      }

      // Keyboard selection (e.g. Shift+Arrow): wait briefly until user stops moving
      if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = window.setTimeout(() => {
        commitSelection(editor);
      }, 180);
    });
  };

  // Clear selection when file changes
  useEffect(() => {
    setSelection(null);
    setPillVisible(false);
    setLockedSelection(null);
    setExplainExpanded(false);
    setPopoverAnchor(null);
    setPopoverDismissed(false);
    onSelectionChange(null);
  }, [filePath]);

  // Reveal target line
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !focusLine) return;
    editor.revealLineInCenter(focusLine);
    editor.setPosition({ lineNumber: focusLine, column: 1 });
  }, [focusLine, filePath, content]);

  // Render decorations & ViewZones for virtual annotations
  useEffect(() => {
    const editor = editorRef.current;
    const decCollection = decorationsRef.current;
    if (!editor || !decCollection) return;

    if (!filePath || !showAnnotations) {
      decCollection.clear();
      editor.changeViewZones((accessor) => {
        for (const id of viewZoneIdsRef.current) accessor.removeZone(id);
        viewZoneIdsRef.current = [];
      });
      return;
    }

    const decs: monaco.editor.IModelDeltaDecoration[] = annotations.map((ann) => ({
      range: new monaco.Range(ann.startLine, 1, ann.endLine, 1),
      options: {
        isWholeLine: true,
        className: 'codereader-line-highlight',
        linesDecorationsClassName: 'codereader-gutter-dot',
      },
    }));
    decCollection.set(decs);

    const createdZoneNodes: Array<{ id: string; card: HTMLElement; ann: Annotation }> = [];

    editor.changeViewZones((accessor) => {
      for (const id of viewZoneIdsRef.current) {
        accessor.removeZone(id);
      }
      viewZoneIdsRef.current = [];

      for (const ann of annotations) {
        const isCollapsed = !!collapsedIds[ann.id];
        const wrapper = document.createElement('div');
        wrapper.className = 'codereader-viewzone';

        const card = document.createElement('div');
        card.className = 'codereader-note-card';

        const header = document.createElement('div');
        header.style.display = 'flex';
        header.style.alignItems = 'center';
        header.style.justifyContent = 'space-between';
        header.style.gap = '8px';

        const left = document.createElement('div');
        left.style.display = 'flex';
        left.style.alignItems = 'center';
        left.style.gap = '6px';
        left.style.minWidth = '0';

        const badge = document.createElement('span');
        badge.textContent =
          ann.sourceType === 'from_qa' ? 'Q&A' : ann.sourceType === 'user_note' ? '笔记' : 'AI';
        badge.style.fontSize = '10px';
        badge.style.padding = '1px 5px';
        badge.style.borderRadius = '4px';
        badge.style.background = 'rgba(88, 166, 255, 0.2)';
        badge.style.color = '#79c0ff';
        badge.style.fontWeight = '600';

        const titleEl = document.createElement('strong');
        titleEl.textContent = `${ann.title} (L${ann.startLine}-${ann.endLine})`;
        titleEl.style.color = '#e6edf3';
        titleEl.style.fontSize = '12px';

        left.appendChild(badge);
        left.appendChild(titleEl);

        const actions = document.createElement('div');
        actions.style.display = 'flex';
        actions.style.alignItems = 'center';
        actions.style.gap = '6px';

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.textContent = isCollapsed ? '展开' : '收起';
        toggleBtn.style.background = 'transparent';
        toggleBtn.style.border = '1px solid #30363d';
        toggleBtn.style.borderRadius = '4px';
        toggleBtn.style.color = '#8b949e';
        toggleBtn.style.fontSize = '11px';
        toggleBtn.style.padding = '1px 6px';
        toggleBtn.style.cursor = 'pointer';
        toggleBtn.addEventListener('mousedown', (e) => e.stopPropagation());
        toggleBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          setCollapsedIds((prev) => ({ ...prev, [ann.id]: !prev[ann.id] }));
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.textContent = '删除';
        delBtn.style.background = 'transparent';
        delBtn.style.border = '1px solid #30363d';
        delBtn.style.borderRadius = '4px';
        delBtn.style.color = '#f85149';
        delBtn.style.fontSize = '11px';
        delBtn.style.padding = '1px 6px';
        delBtn.style.cursor = 'pointer';
        delBtn.addEventListener('mousedown', (e) => e.stopPropagation());
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          onDeleteAnnotation(ann.id);
        });

        actions.appendChild(toggleBtn);
        actions.appendChild(delBtn);
        header.appendChild(left);
        header.appendChild(actions);
        card.appendChild(header);

        if (!isCollapsed) {
          const body = document.createElement('div');
          body.style.marginTop = '5px';
          body.style.color = '#c9d1d9';
          body.innerHTML = renderSimpleMdHtml(ann.contentMd);
          card.appendChild(body);
        }

        wrapper.appendChild(card);

        const lineCountEstimate = isCollapsed
          ? 1
          : Math.max(2, Math.ceil(ann.contentMd.length / 58) + ann.contentMd.split('\n').length);
        const estimatedHeight = isCollapsed ? 44 : Math.min(260, 48 + lineCountEstimate * 18);

        const zoneId = accessor.addZone({
          afterLineNumber: ann.endLine,
          heightInPx: estimatedHeight,
          domNode: wrapper,
          suppressMouseDown: false,
        });
        viewZoneIdsRef.current.push(zoneId);
        createdZoneNodes.push({ id: zoneId, card: wrapper, ann });
      }
    });

    // Refine ViewZone height to actual rendered DOM height
    const rafId = requestAnimationFrame(() => {
      if (!editorRef.current || createdZoneNodes.length === 0) return;
      editorRef.current.changeViewZones((accessor) => {
        for (const item of createdZoneNodes) {
          const actualH = item.card.scrollHeight;
          if (actualH > 0) {
            accessor.removeZone(item.id);
            const newId = accessor.addZone({
              afterLineNumber: item.ann.endLine,
              heightInPx: actualH + 4,
              domNode: item.card,
              suppressMouseDown: false,
            });
            const idx = viewZoneIdsRef.current.indexOf(item.id);
            if (idx >= 0) viewZoneIdsRef.current[idx] = newId;
          }
        }
      });
    });

    return () => cancelAnimationFrame(rafId);
  }, [filePath, content, annotations, showAnnotations, collapsedIds, onDeleteAnnotation]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="editor-header">
        <div
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: 12,
            color: filePath ? 'var(--text)' : 'var(--text-muted)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {filePath ?? '请从左侧文件树或阅读序列中选择一个文件'}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {selection && (
            <>
              <span className="badge" style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent)' }}>
                L{selection.startLine}-{selection.endLine}
              </span>
              <button
                type="button"
                className="btn btn-primary"
                style={{ padding: '3px 8px', fontSize: 12 }}
                disabled={annotating}
                onClick={() => onAnnotateSelection(selection)}
              >
                <Sparkles size={13} />
                {annotating ? '生成中...' : '生成行内注释'}
              </button>
              <button
                type="button"
                className="btn"
                style={{ padding: '3px 8px', fontSize: 12 }}
                onClick={() => onAskSelection(selection)}
              >
                <MessageSquarePlus size={13} />
                右侧提问
              </button>
            </>
          )}
          <span className="badge">{annotations.length} 条注释</span>
          <button
            type="button"
            className="btn"
            onClick={() => setShowAnnotations((v) => !v)}
            title="显示或隐藏行内虚拟注释"
          >
            {showAnnotations ? <Eye size={14} /> : <EyeOff size={14} />}
            {showAnnotations ? '隐藏注释' : '显示注释'}
          </button>
        </div>
      </div>

      <div ref={editorBodyRef} className="editor-body">
        {filePath ? (
          <>
            <Editor
              height="100%"
              theme="vs-dark"
              language={detectLanguage(filePath)}
              value={content}
              onMount={handleMount}
              options={{
                readOnly: true,
                minimap: { enabled: true },
                fontSize: 13,
                lineHeight: 20,
                scrollBeyondLastLine: false,
                automaticLayout: true,
                wordWrap: 'off',
                renderLineHighlight: 'all',
              }}
            />
            {((explainExpanded && lockedSelection) || (pillVisible && selection)) && popoverAnchor && !popoverDismissed && (
              <ExplainPopover
                projectId={projectId}
                selection={(explainExpanded && lockedSelection) ? lockedSelection : selection!}
                anchor={popoverAnchor}
                annotating={annotating}
                onAnnotateSelection={onAnnotateSelection}
                onExpandChange={(exp) => {
                  setExplainExpanded(exp);
                  if (exp && selection) setLockedSelection(selection);
                }}
                onPinAnnotation={onPinAnnotation}
                onClose={() => {
                  setExplainExpanded(false);
                  setLockedSelection(null);
                  setPillVisible(false);
                  setPopoverDismissed(true);
                }}
              />
            )}
          </>
        ) : (
          <div
            style={{
              height: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--text-muted)',
              padding: 24,
              textAlign: 'center',
            }}
          >
            <div>
              <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text)', marginBottom: 6 }}>
                只读源码伴读视图
              </div>
              <div>打开文件后，用鼠标框选任意代码段即可一键生成行内虚拟注释或针对选区提问。</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
