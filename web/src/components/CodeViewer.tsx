import Editor, { loader, type OnMount } from '@monaco-editor/react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChevronRight,
  Clock,
  Crosshair,
  Eye,
  EyeOff,
  FileCode2,
  FoldVertical,
  GitFork,
  GitCommitHorizontal,
  LayoutDashboard,
  MessageSquarePlus,
  PencilLine,
  Sparkles,
  UnfoldVertical,
  X,
} from 'lucide-react';
import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { isEditableTarget } from '../helpers';
import { tr, useI18n } from '../i18n';
import {
  ensureMonacoShiki,
  ensureShikiLanguage,
  THEME_PARCHMENT_LIGHT,
  THEME_TOKYO_SLATE,
} from '../highlighter';
import {
  collectSemanticTokens,
  encodeSemanticTokens,
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
} from '../semanticTokens';
import type { Annotation, LspLocation, LspSymbolNode, ReadingTrailEntry } from '../types';
import { ExplainPopover } from './ExplainPopover';
import { GlossLogo } from './GlossLogo';
import { TrailPopover } from './TrailPopover';

(self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
  getWorker(_: unknown, label: string) {
    if (label === 'json') return new jsonWorker();
    if (label === 'typescript' || label === 'javascript') return new tsWorker();
    return new editorWorker();
  },
};

loader.config({ monaco });

const SEMANTIC_LANGUAGES = [
  'python',
  'rust',
  'typescript',
  'tsx',
  'javascript',
  'jsx',
  'cpp',
  'c',
  'go',
  'java',
  'swift',
  'zig',
  'ruby',
  'php',
  'scala',
  'kotlin',
  'dart',
  'solidity',
];

const semanticSymbolsByUri = new Map<string, LspSymbolNode[]>();
const semanticRefreshEmitter = new monaco.Emitter<void>();
let semanticProviderRegistered = false;

function ensureSemanticProviderRegistered() {
  if (semanticProviderRegistered) return;
  semanticProviderRegistered = true;

  for (const langId of SEMANTIC_LANGUAGES) {
    if (!monaco.languages.getLanguages().some((l) => l.id === langId)) {
      monaco.languages.register({ id: langId });
    }
  }

  monaco.languages.registerDocumentSemanticTokensProvider(SEMANTIC_LANGUAGES, {
    onDidChange: semanticRefreshEmitter.event,
    getLegend() {
      return {
        tokenTypes: [...SEMANTIC_TOKEN_TYPES],
        tokenModifiers: [...SEMANTIC_TOKEN_MODIFIERS],
      };
    },
    provideDocumentSemanticTokens(model) {
      const text = model.getValue();
      const langId = model.getLanguageId();
      const lspSymbols = semanticSymbolsByUri.get(model.uri.toString());
      const raw = collectSemanticTokens(text, langId, lspSymbols);
      return {
        data: encodeSemanticTokens(raw),
      };
    },
    releaseDocumentSemanticTokens() {},
  });
}

monaco.editor.defineTheme('gloss-tokyo-slate', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '8493b8', fontStyle: 'italic' },
    { token: 'keyword', foreground: 'cca6ff' },
    { token: 'keyword.control', foreground: 'cca6ff' },
    { token: 'storage', foreground: 'cca6ff' },
    { token: 'string', foreground: 'a3e675' },
    { token: 'string.escape', foreground: '7be8d6' },
    { token: 'number', foreground: 'ff9e64' },
    { token: 'constant', foreground: 'ff9e64' },
    { token: 'type', foreground: '2dd4bf' },
    { token: 'type.identifier', foreground: '2dd4bf' },
    { token: 'support.class', foreground: '2dd4bf' },
    { token: 'function', foreground: '7eb6ff' },
    { token: 'entity.name.function', foreground: '7eb6ff' },
    { token: 'support.function', foreground: '7eb6ff' },
    { token: 'attribute', foreground: 'f2c478' },
    { token: 'annotation', foreground: 'f2c478' },
    { token: 'variable', foreground: 'f2f6ff' },
    { token: 'identifier', foreground: 'f2f6ff' },
    { token: 'operator', foreground: '89ddff' },
    { token: 'delimiter', foreground: '89ddff' },
  ],
  colors: {
    'editor.background': '#0f111a',
    'editor.foreground': '#f2f6ff',
    'editorGutter.background': '#111420',
    'editorLineNumber.foreground': '#7382a8',
    'editorLineNumber.activeForeground': '#99bfff',
    'editor.lineHighlightBackground': '#171b29',
    'editor.lineHighlightBorder': '#2a3149',
    'editor.selectionBackground': '#7aa2f744',
    'editor.inactiveSelectionBackground': '#7aa2f728',
    'editorCursor.foreground': '#8ab4ff',
    'editorIndentGuide.background1': '#22283d',
    'editorIndentGuide.activeBackground1': '#8ab4ff88',
    'editorWidget.background': '#151824',
    'editorWidget.border': '#3a4466',
    'editorHoverWidget.background': '#151824',
    'editorHoverWidget.border': '#8ab4ff77',
    'minimap.background': '#0f111a',
  },
});

monaco.editor.defineTheme('gloss-parchment-light', {
  base: 'vs',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '4c566a', fontStyle: 'italic' },
    { token: 'keyword', foreground: '7218cf' },
    { token: 'keyword.control', foreground: '7218cf' },
    { token: 'storage', foreground: '7218cf' },
    { token: 'string', foreground: '0d6b30' },
    { token: 'string.escape', foreground: '0e7490' },
    { token: 'number', foreground: 'b45309' },
    { token: 'constant', foreground: 'b45309' },
    { token: 'type', foreground: '0e7490' },
    { token: 'type.identifier', foreground: '0e7490' },
    { token: 'support.class', foreground: '0e7490' },
    { token: 'function', foreground: '184dc4' },
    { token: 'entity.name.function', foreground: '184dc4' },
    { token: 'support.function', foreground: '184dc4' },
    { token: 'attribute', foreground: '9a3412' },
    { token: 'annotation', foreground: '9a3412' },
    { token: 'variable', foreground: '0f1219' },
    { token: 'identifier', foreground: '0f1219' },
    { token: 'operator', foreground: '334155' },
    { token: 'delimiter', foreground: '334155' },
  ],
  colors: {
    'editor.background': '#f4f1ea',
    'editor.foreground': '#0f1219',
    'editorGutter.background': '#efeae0',
    'editorLineNumber.foreground': '#647084',
    'editorLineNumber.activeForeground': '#1854cc',
    'editor.lineHighlightBackground': '#eae4d7',
    'editor.lineHighlightBorder': '#d4cbb8',
    'editor.selectionBackground': '#1854cc33',
    'editor.inactiveSelectionBackground': '#1854cc1c',
    'editorCursor.foreground': '#1854cc',
    'editorIndentGuide.background1': '#dcd5c5',
    'editorIndentGuide.activeBackground1': '#1854cc77',
    'editorWidget.background': '#fbf9f4',
    'editorWidget.border': '#c2baa8',
    'editorHoverWidget.background': '#fbf9f4',
    'editorHoverWidget.border': '#1854cc66',
    'minimap.background': '#f4f1ea',
  },
});

export interface CodeSelection {
  filePath: string;
  startLine: number;
  endLine: number;
  selectedText: string;
}

export interface FocusTarget {
  line: number;
  column?: number;
  seq: number;
}

interface CodeViewerProps {
  projectId: string;
  filePath: string | null;
  openFiles: string[];
  content: string;
  annotations: Annotation[];
  focusTarget: FocusTarget | null;
  annotating: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  trail: ReadingTrailEntry[];
  fastModel: string;
  onFastModelChange: (model: string) => void;
  customModels: string[];
  onAddCustomModel: (model: string) => void;
  showOverview?: boolean;
  theme?: 'dark' | 'light';
  harnessName?: string;
  outlineSymbols?: LspSymbolNode[];
  overviewSlot?: ReactNode;
  onOpenOverview?: () => void;
  viewCommit?: string | null;
  onClearViewCommit?: () => void;
  onSelectTab: (filePath: string) => void;
  onCloseTab: (filePath: string) => void;
  onGoBack: () => void;
  onGoForward: () => void;
  onJumpTrail: (entry: ReadingTrailEntry) => void;
  onClearTrail: () => void;
  onNavigateLocation: (loc: LspLocation, fromFile: string, fromLine: number) => void;
  onFindReferences: (filePath: string, line: number, column: number, symbolLabel: string) => void;
  onNotify: (msg: string) => void;
  onSelectionChange: (sel: CodeSelection | null) => void;
  onAnnotateSelection: (sel: CodeSelection) => void;
  onAskSelection: (sel: CodeSelection) => void;
  onDeleteAnnotation: (id: string) => void;
  onUpdateAnnotation: (id: string, patch: { title: string; contentMd: string }) => Promise<void>;
  onPinAnnotation: (payload: {
    filePath: string;
    startLine: number;
    endLine: number;
    codeSnippet: string;
    title: string;
    contentMd: string;
    sourceType?: Annotation['sourceType'];
  }) => Promise<void>;
}

function detectLanguage(filePath: string | null): string {
  if (!filePath) return 'plaintext';
  const base = filePath.split('/').pop()?.toLowerCase() ?? '';
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) return 'dockerfile';
  if (base === 'makefile' || base === 'gnumakefile') return 'makefile';
  if (base === 'cmakelists.txt') return 'cmake';
  const ext = base.split('.').pop() ?? '';
  const map: Record<string, string> = {
    py: 'python',
    pyi: 'python',
    ts: 'typescript',
    tsx: 'tsx',
    js: 'javascript',
    jsx: 'jsx',
    mjs: 'javascript',
    cjs: 'javascript',
    json: 'json',
    md: 'markdown',
    mdx: 'markdown',
    yaml: 'yaml',
    yml: 'yaml',
    sh: 'shell',
    bash: 'shell',
    zsh: 'shell',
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
    toml: 'toml',
    ini: 'ini',
    css: 'css',
    html: 'html',
    swift: 'swift',
    zig: 'zig',
    proto: 'proto',
    cmake: 'cmake',
    java: 'java',
    rb: 'ruby',
    kt: 'kotlin',
    diff: 'diff',
    patch: 'diff',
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
  openFiles,
  content,
  annotations,
  focusTarget,
  annotating,
  canGoBack,
  canGoForward,
  trail,
  fastModel,
  onFastModelChange,
  customModels,
  onAddCustomModel,
  showOverview = false,
  theme = 'dark',
  harnessName = 'agy',
  outlineSymbols,
  overviewSlot,
  onOpenOverview,
  viewCommit,
  onClearViewCommit,
  onSelectTab,
  onCloseTab,
  onGoBack,
  onGoForward,
  onJumpTrail,
  onClearTrail,
  onNavigateLocation,
  onFindReferences,
  onNotify,
  onSelectionChange,
  onAnnotateSelection,
  onAskSelection,
  onDeleteAnnotation,
  onUpdateAnnotation,
  onPinAnnotation,
}: CodeViewerProps) {
  const { locale, tx } = useI18n();
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const editorBodyRef = useRef<HTMLDivElement | null>(null);
  const decorationsRef = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const viewZoneIdsRef = useRef<string[]>([]);
  const [editorReadySeq, setEditorReadySeq] = useState(0);
  const [showAnnotations, setShowAnnotations] = useState(true);
  const [showTrail, setShowTrail] = useState(false);
  const [collapsedIds, setCollapsedIds] = useState<Record<string, boolean>>({});
  const [expandedLongIds, setExpandedLongIds] = useState<Record<string, boolean>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const editDraftRef = useRef<{ id: string; title: string; contentMd: string } | null>(null);
  const [noteTriggerSeq, setNoteTriggerSeq] = useState(0);
  const [askTriggerSeq, setAskTriggerSeq] = useState(0);
  const [selection, setSelection] = useState<CodeSelection | null>(null);
  const selectionRef = useRef<CodeSelection | null>(null);
  selectionRef.current = selection;
  const onAskSelectionRef = useRef(onAskSelection);
  onAskSelectionRef.current = onAskSelection;
  const [pillVisible, setPillVisible] = useState(false);
  const [popoverAnchor, setPopoverAnchor] = useState<{ top: number; left: number } | null>(null);
  const [popoverDismissed, setPopoverDismissed] = useState(false);
  const [explainExpanded, setExplainExpanded] = useState(false);
  const [lockedSelection, setLockedSelection] = useState<CodeSelection | null>(null);
  const explainExpandedRef = useRef(false);
  explainExpandedRef.current = explainExpanded;
  const isMouseDownRef = useRef(false);
  const settleTimerRef = useRef<number | null>(null);

  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const filePathRef = useRef(filePath);
  filePathRef.current = filePath;
  const onNavigateRef = useRef(onNavigateLocation);
  onNavigateRef.current = onNavigateLocation;
  const onFindRefsRef = useRef(onFindReferences);
  onFindRefsRef.current = onFindReferences;
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;
  const onUpdateAnnotationRef = useRef(onUpdateAnnotation);
  onUpdateAnnotationRef.current = onUpdateAnnotation;
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;
  const onDeleteAnnotationRef = useRef(onDeleteAnnotation);
  onDeleteAnnotationRef.current = onDeleteAnnotation;
  const viewCommitRef = useRef(viewCommit);
  viewCommitRef.current = viewCommit;

  const openNoteComposer = (sel: CodeSelection, anchorOverride?: { top: number; left: number }) => {
    setSelection(sel);
    setLockedSelection(sel);
    if (anchorOverride) {
      setPopoverAnchor(anchorOverride);
    } else if (!popoverAnchor) {
      setPopoverAnchor({ top: 16, left: 24 });
    }
    setPopoverDismissed(false);
    setExplainExpanded(true);
    setNoteTriggerSeq((n) => n + 1);
  };
  const openNoteComposerRef = useRef(openNoteComposer);
  openNoteComposerRef.current = openNoteComposer;

  const openAskPopover = (sel: CodeSelection, anchorOverride?: { top: number; left: number }) => {
    setSelection(sel);
    setLockedSelection(sel);
    if (anchorOverride) {
      setPopoverAnchor(anchorOverride);
    } else if (!popoverAnchor) {
      setPopoverAnchor({ top: 16, left: 24 });
    }
    setPopoverDismissed(false);
    setExplainExpanded(true);
    setAskTriggerSeq((n) => n + 1);
  };
  const openAskPopoverRef = useRef(openAskPopover);
  openAskPopoverRef.current = openAskPopover;

  useEffect(() => {
    if (!filePath) return;
    const uri = `codereader:///${projectId}/${filePath}`;
    if (outlineSymbols && outlineSymbols.length > 0) {
      semanticSymbolsByUri.set(uri, outlineSymbols);
    } else {
      semanticSymbolsByUri.delete(uri);
    }
    semanticRefreshEmitter.fire();

    const lang = detectLanguage(filePath);
    const activeTheme = theme === 'light' ? THEME_PARCHMENT_LIGHT : THEME_TOKYO_SLATE;
    void ensureMonacoShiki(monaco, activeTheme).then(async (justInitialized) => {
      const justLoadedLang = await ensureShikiLanguage(monaco, lang);
      const editor = editorRef.current;
      const m = editor?.getModel();
      if ((justInitialized || justLoadedLang) && m && m.uri.toString() === uri) {
        monaco.editor.setModelLanguage(m, 'plaintext');
        monaco.editor.setModelLanguage(m, lang);
      }
      monaco.editor.setTheme(theme === 'light' ? THEME_PARCHMENT_LIGHT : THEME_TOKYO_SLATE);
      semanticRefreshEmitter.fire();
    });
  }, [projectId, filePath, outlineSymbols, theme]);

  // Editor-scoped shortcuts: Option+A (toggle annotations), Cmd+K (explain/ask), Cmd+Shift+M (note)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const inEditable = isEditableTarget(e.target);
      if (e.altKey && !e.metaKey && !e.ctrlKey && e.code === 'KeyA' && !inEditable) {
        e.preventDefault();
        setShowAnnotations((prev) => {
          const next = !prev;
          onNotifyRef.current(
            next
              ? tr(localeRef.current, '已显示行内注释', 'Inline annotations shown')
              : tr(localeRef.current, '已隐藏行内注释', 'Inline annotations hidden')
          );
          return next;
        });
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k' && !inEditable) {
        const sel = selectionRef.current;
        e.preventDefault();
        if (sel) {
          openAskPopoverRef.current(sel);
        } else if (filePathRef.current) {
          onAskSelectionRef.current({
            filePath: filePathRef.current,
            startLine: 1,
            endLine: 1,
            selectedText: '',
          });
        }
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'm' && !inEditable) {
        const sel = selectionRef.current;
        if (sel) {
          e.preventDefault();
          openNoteComposerRef.current(sel);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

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
      onSelectionChangeRef.current(null);
      return;
    }
    const text = model.getValueInRange(sel);
    if (!text.trim()) {
      setSelection(null);
      setPillVisible(false);
      onSelectionChangeRef.current(null);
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
    onSelectionChangeRef.current(next);
  };

  const triggerGoToDefinition = async (editor: monaco.editor.IStandaloneCodeEditor) => {
    const currentPath = filePathRef.current;
    const pos = editor.getPosition();
    if (!currentPath || !pos) return;
    if (viewCommitRef.current) {
      onNotifyRef.current(
        tr(
          localeRef.current,
          '历史只读版本暂不支持 Pyright 跳转，请切回工作区代码',
          'Pyright jump is unavailable on historical commits; switch back to workspace'
        )
      );
      return;
    }
    if (!currentPath.endsWith('.py') && !currentPath.endsWith('.pyi')) {
      onNotifyRef.current(
        tr(
          localeRef.current,
          '当前仅支持 Python 文件的定义跳转',
          'Go to Definition currently supports Python files only'
        )
      );
      return;
    }
    try {
      const { locations } = await api.lspDefinition(
        projectIdRef.current,
        currentPath,
        pos.lineNumber,
        pos.column
      );
      if (locations.length === 0) {
        onNotifyRef.current(tr(localeRef.current, '未找到该符号的定义', 'Definition not found for this symbol'));
        return;
      }
      const first = locations[0];
      if (first.isExternal) {
        onNotifyRef.current(
          tr(
            localeRef.current,
            `外部库定义: ${first.filePath}:${first.startLine}`,
            `External definition: ${first.filePath}:${first.startLine}`
          )
        );
        return;
      }
      onNavigateRef.current(first, currentPath, pos.lineNumber);
    } catch (err) {
      onNotifyRef.current((err as Error).message);
    }
  };

  const triggerFindReferences = (editor: monaco.editor.IStandaloneCodeEditor) => {
    const currentPath = filePathRef.current;
    const pos = editor.getPosition();
    const model = editor.getModel();
    if (!currentPath || !pos || !model) return;
    if (viewCommitRef.current) {
      onNotifyRef.current(
        tr(
          localeRef.current,
          '历史只读版本暂不支持 Pyright 引用查找，请切回工作区代码',
          'Pyright references are unavailable on historical commits; switch back to workspace'
        )
      );
      return;
    }
    if (!currentPath.endsWith('.py') && !currentPath.endsWith('.pyi')) {
      onNotifyRef.current(
        tr(
          localeRef.current,
          '当前仅支持 Python 文件的引用查找',
          'Find References currently supports Python files only'
        )
      );
      return;
    }
    const word = model.getWordAtPosition(pos)?.word ?? `L${pos.lineNumber}`;
    onFindRefsRef.current(currentPath, pos.lineNumber, pos.column, word);
  };

  const handleMount: OnMount = (editor) => {
    editorRef.current = editor;
    decorationsRef.current = editor.createDecorationsCollection();
    viewZoneIdsRef.current = [];
    ensureSemanticProviderRegistered();
    setEditorReadySeq((n) => n + 1);

    const activeTheme = theme === 'light' ? THEME_PARCHMENT_LIGHT : THEME_TOKYO_SLATE;
    void ensureMonacoShiki(monaco, activeTheme).then(async (justInitialized) => {
      const m = editor.getModel();
      if (m) {
        const lang = m.getLanguageId();
        const justLoadedLang = await ensureShikiLanguage(monaco, lang);
        if (justInitialized || justLoadedLang) {
          monaco.editor.setModelLanguage(m, 'plaintext');
          monaco.editor.setModelLanguage(m, lang);
        }
        monaco.editor.setTheme(theme === 'light' ? THEME_PARCHMENT_LIGHT : THEME_TOKYO_SLATE);
        semanticRefreshEmitter.fire();
      }
    });

    editor.addAction({
      id: 'codereader.gotoDefinition',
      label: tr(localeRef.current, '转到定义 (Pyright)', 'Go to Definition (Pyright)'),
      keybindings: [monaco.KeyCode.F12],
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 1,
      run: () => void triggerGoToDefinition(editor),
    });

    editor.addAction({
      id: 'codereader.findReferences',
      label: tr(localeRef.current, '查找所有引用 (Pyright)', 'Find All References (Pyright)'),
      keybindings: [monaco.KeyMod.Shift | monaco.KeyCode.F12],
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 2,
      run: () => triggerFindReferences(editor),
    });

    editor.addAction({
      id: 'codereader.addNote',
      label: tr(localeRef.current, 'Gloss: 添加行内笔记', 'Gloss: Add Inline Note'),
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 1.4,
      run: () => {
        const currentPath = filePathRef.current;
        const model = editor.getModel();
        const sel = editor.getSelection();
        if (!currentPath || !model || !sel || sel.isEmpty()) {
          onNotifyRef.current(
            tr(localeRef.current, '请先框选需要记笔记的代码行', 'Select code lines first to add a note')
          );
          return;
        }
        const text = model.getValueInRange(sel);
        if (!text.trim()) return;
        const next: CodeSelection = {
          filePath: currentPath,
          startLine: sel.startLineNumber,
          endLine: sel.endLineNumber,
          selectedText: text,
        };
        openNoteComposerRef.current(next, computeAnchor(editor, sel));
      },
    });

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
      if (editorRef.current === editor) {
        editorRef.current = null;
        decorationsRef.current = null;
        viewZoneIdsRef.current = [];
      }
    });

    editor.onDidChangeCursorSelection(() => {
      // Never churn state or show floating UI while user is actively dragging
      if (isMouseDownRef.current) return;

      const sel = editor.getSelection();
      if (!sel || sel.isEmpty()) {
        if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
        setSelection(null);
        setPillVisible(false);
        onSelectionChangeRef.current(null);
        return;
      }

      // Keyboard selection (e.g. Shift+Arrow): wait briefly until user stops moving
      if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = window.setTimeout(() => {
        commitSelection(editor);
      }, 180);
    });
  };

  // Clear local popover/edit state when switching projects or files (do not wipe parent selection on programmatic jumps)
  useEffect(() => {
    setSelection(null);
    setPillVisible(false);
    setLockedSelection(null);
    setExplainExpanded(false);
    setPopoverAnchor(null);
    setPopoverDismissed(false);
    setEditingId(null);
    editDraftRef.current = null;
  }, [projectId, filePath]);

  useEffect(() => {
    if (showOverview) {
      setPillVisible(false);
      setExplainExpanded(false);
    }
  }, [showOverview]);

  // Register Pyright DefinitionProvider, HoverProvider, and cross-file EditorOpener
  useEffect(() => {
    const prefix = `/${projectId}/`;

    const extractRel = (uri: monaco.Uri): string | null => {
      if (uri.scheme !== 'codereader') return null;
      const p = uri.path.startsWith(prefix) ? uri.path.slice(prefix.length) : uri.path.replace(/^\/+/, '');
      return decodeURIComponent(p);
    };

    const defDisposable = monaco.languages.registerDefinitionProvider('python', {
      async provideDefinition(model, position) {
        if (viewCommitRef.current) return [];
        const relPath = extractRel(model.uri);
        if (!relPath) return [];
        try {
          const { locations } = await api.lspDefinition(
            projectId,
            relPath,
            position.lineNumber,
            position.column
          );
          const links: monaco.languages.LocationLink[] = [];
          for (const loc of locations) {
            if (loc.isExternal) {
              onNotifyRef.current(
                tr(
                  localeRef.current,
                  `外部库定义: ${loc.filePath}:${loc.startLine}`,
                  `External definition: ${loc.filePath}:${loc.startLine}`
                )
              );
              continue;
            }
            const targetUri = monaco.Uri.parse(`codereader:///${projectId}/${loc.filePath}`);
            links.push({
              uri: targetUri,
              range: new monaco.Range(
                loc.startLine,
                loc.startColumn,
                loc.endLine,
                loc.endColumn
              ),
            });
          }
          return links;
        } catch {
          return [];
        }
      },
    });

    const hoverDisposable = monaco.languages.registerHoverProvider('python', {
      async provideHover(model, position) {
        if (viewCommitRef.current) return null;
        const relPath = extractRel(model.uri);
        if (!relPath) return null;
        try {
          const { contents } = await api.lspHover(
            projectId,
            relPath,
            position.lineNumber,
            position.column
          );
          if (!contents) return null;
          return { contents: [{ value: contents }] };
        } catch {
          return null;
        }
      },
    });

    const openerDisposable = monaco.editor.registerEditorOpener({
      openCodeEditor(source, resource, selectionOrPosition) {
        const targetRel = extractRel(resource);
        if (!targetRel) return false;

        let line = 1;
        let column = 1;
        if (selectionOrPosition) {
          if ('startLineNumber' in selectionOrPosition) {
            line = selectionOrPosition.startLineNumber;
            column = selectionOrPosition.startColumn;
          } else if ('lineNumber' in selectionOrPosition) {
            line = selectionOrPosition.lineNumber;
            column = selectionOrPosition.column;
          }
        }

        const fromRel = extractRel(source.getModel()?.uri ?? resource) ?? filePathRef.current ?? targetRel;
        const fromLine = source.getPosition()?.lineNumber ?? 1;
        onNavigateRef.current(
          {
            filePath: targetRel,
            isExternal: false,
            startLine: line,
            startColumn: column,
            endLine: line,
            endColumn: column,
          },
          fromRel,
          fromLine
        );
        return true;
      },
    });

    return () => {
      defDisposable.dispose();
      hoverDisposable.dispose();
      openerDisposable.dispose();
    };
  }, [projectId]);

  // Reveal target line & column
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !focusTarget || showOverview || !filePath) return;
    editor.revealLineInCenter(focusTarget.line);
    editor.setPosition({
      lineNumber: focusTarget.line,
      column: focusTarget.column ?? 1,
    });
  }, [focusTarget, filePath, content, showOverview, editorReadySeq]);

  // Render decorations & ViewZones for virtual annotations
  useEffect(() => {
    const editor = editorRef.current;
    const decCollection = decorationsRef.current;
    if (!editor || !decCollection || showOverview) return;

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
        const isEditing = editingId === ann.id;
        const isCollapsed = !isEditing && !!collapsedIds[ann.id];
        const wrapper = document.createElement('div');
        wrapper.className = 'codereader-viewzone';

        const card = document.createElement('div');
        card.className = 'codereader-note-card';
        if (ann.readonly || ann.layerId) {
          card.style.borderLeftColor = 'var(--accent-indigo)';
          card.style.borderColor = 'var(--border-strong)';
        } else if (ann.sourceType === 'user_note') {
          card.style.borderLeftColor = 'var(--green)';
          card.style.borderColor = 'var(--green-soft)';
        }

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
        badge.textContent = ann.layerId
          ? tr(localeRef.current, `层: ${ann.layerName ?? 'Overlay'}`, `Layer: ${ann.layerName ?? 'Overlay'}`)
          : ann.sourceType === 'from_qa'
          ? 'Q&A'
          : ann.sourceType === 'user_note'
          ? tr(localeRef.current, '笔记', 'Note')
          : 'AI';
        badge.style.fontSize = '10px';
        badge.style.padding = '1px 5px';
        badge.style.borderRadius = '4px';
        if (ann.layerId) {
          badge.style.background = 'var(--accent-soft)';
          badge.style.color = 'var(--accent-indigo)';
        } else if (ann.sourceType === 'user_note') {
          badge.style.background = 'var(--green-soft)';
          badge.style.color = 'var(--green)';
        } else {
          badge.style.background = 'var(--accent-soft)';
          badge.style.color = 'var(--accent)';
        }
        badge.style.fontWeight = '600';

        const titleEl = document.createElement('strong');
        titleEl.textContent = `${ann.title} (L${ann.startLine}-${ann.endLine})`;
        titleEl.style.color = 'var(--text)';
        titleEl.style.fontSize = '12px';

        left.appendChild(badge);
        left.appendChild(titleEl);

        if (ann.anchorStatus === 'relocated') {
          const movedBadge = document.createElement('span');
          movedBadge.textContent = tr(localeRef.current, '已自动重定位', 'Relocated');
          movedBadge.style.fontSize = '10px';
          movedBadge.style.padding = '1px 5px';
          movedBadge.style.borderRadius = '4px';
          movedBadge.style.background = 'rgba(63, 185, 80, 0.18)';
          movedBadge.style.color = '#3fb950';
          left.appendChild(movedBadge);
        } else if (ann.anchorStatus === 'stale') {
          const staleBadge = document.createElement('span');
          staleBadge.textContent = tr(localeRef.current, '代码已变更', 'Code changed');
          staleBadge.style.fontSize = '10px';
          staleBadge.style.padding = '1px 5px';
          staleBadge.style.borderRadius = '4px';
          staleBadge.style.background = 'rgba(210, 153, 34, 0.2)';
          staleBadge.style.color = '#d29922';
          left.appendChild(staleBadge);
        }

        const actions = document.createElement('div');
        actions.style.display = 'flex';
        actions.style.alignItems = 'center';
        actions.style.gap = '6px';

        if (!isEditing) {
          const toggleBtn = document.createElement('button');
          toggleBtn.type = 'button';
          toggleBtn.textContent = isCollapsed
            ? tr(localeRef.current, '展开', 'Expand')
            : tr(localeRef.current, '收起', 'Collapse');
          toggleBtn.style.background = 'transparent';
          toggleBtn.style.border = '1px solid var(--border-strong)';
          toggleBtn.style.borderRadius = '4px';
          toggleBtn.style.color = 'var(--text-muted)';
          toggleBtn.style.fontSize = '11px';
          toggleBtn.style.padding = '1px 6px';
          toggleBtn.style.cursor = 'pointer';
          toggleBtn.addEventListener('mousedown', (e) => e.stopPropagation());
          toggleBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            setCollapsedIds((prev) => ({ ...prev, [ann.id]: !prev[ann.id] }));
          });

          const editBtn = document.createElement('button');
          editBtn.type = 'button';
          editBtn.textContent = tr(localeRef.current, '编辑', 'Edit');
          editBtn.style.background = 'transparent';
          editBtn.style.border = '1px solid var(--border-strong)';
          editBtn.style.borderRadius = '4px';
          editBtn.style.color = 'var(--accent)';
          editBtn.style.fontSize = '11px';
          editBtn.style.padding = '1px 6px';
          editBtn.style.cursor = 'pointer';
          editBtn.addEventListener('mousedown', (e) => e.stopPropagation());
          editBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            editDraftRef.current = { id: ann.id, title: ann.title, contentMd: ann.contentMd };
            setCollapsedIds((prev) => ({ ...prev, [ann.id]: false }));
            setEditingId(ann.id);
          });

          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.textContent = tr(localeRef.current, '删除', 'Delete');
          delBtn.style.background = 'transparent';
          delBtn.style.border = '1px solid var(--border-strong)';
          delBtn.style.borderRadius = '4px';
          delBtn.style.color = 'var(--red)';
          delBtn.style.fontSize = '11px';
          delBtn.style.padding = '1px 6px';
          delBtn.style.cursor = 'pointer';
          delBtn.addEventListener('mousedown', (e) => e.stopPropagation());
          delBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            onDeleteAnnotationRef.current(ann.id);
          });

          actions.appendChild(toggleBtn);
          if (!ann.readonly) {
            actions.appendChild(editBtn);
            actions.appendChild(delBtn);
          }
        }
        header.appendChild(left);
        header.appendChild(actions);
        card.appendChild(header);

        let estimatedHeight = isCollapsed ? 44 : 100;

        if (isEditing) {
          const draft =
            editDraftRef.current && editDraftRef.current.id === ann.id
              ? editDraftRef.current
              : { id: ann.id, title: ann.title, contentMd: ann.contentMd };
          editDraftRef.current = draft;

          const formWrap = document.createElement('div');
          formWrap.style.marginTop = '7px';
          formWrap.style.display = 'flex';
          formWrap.style.flexDirection = 'column';
          formWrap.style.gap = '6px';

          const stopAll = (el: HTMLElement) => {
            for (const evName of ['mousedown', 'click', 'keydown', 'keyup', 'keypress', 'paste', 'cut', 'copy']) {
              el.addEventListener(evName, (ev) => ev.stopPropagation());
            }
          };

          const titleInput = document.createElement('input');
          titleInput.type = 'text';
          titleInput.className = 'input';
          titleInput.value = draft.title;
          titleInput.placeholder = tr(localeRef.current, '标题', 'Title');
          titleInput.style.width = '100%';
          titleInput.style.fontSize = '12px';
          stopAll(titleInput);

          const bodyTextarea = document.createElement('textarea');
          bodyTextarea.className = 'textarea';
          bodyTextarea.value = draft.contentMd;
          bodyTextarea.placeholder = tr(
            localeRef.current,
            '注释正文（支持 Markdown，Cmd/Ctrl + Enter 保存）',
            'Annotation body (Markdown supported, Cmd/Ctrl + Enter to save)'
          );
          bodyTextarea.style.width = '100%';
          bodyTextarea.style.minHeight = '76px';
          bodyTextarea.style.fontSize = '12px';
          bodyTextarea.style.boxSizing = 'border-box';
          stopAll(bodyTextarea);

          const doCancel = () => {
            editDraftRef.current = null;
            setEditingId(null);
          };

          const doSave = async () => {
            const nextBody = bodyTextarea.value.trim();
            if (!nextBody) return;
            const nextTitle = titleInput.value.trim() || ann.title;
            try {
              await onUpdateAnnotationRef.current(ann.id, { title: nextTitle, contentMd: nextBody });
              editDraftRef.current = null;
              setEditingId(null);
            } catch {
              // Error banner is handled by parent
            }
          };

          titleInput.addEventListener('input', () => {
            if (editDraftRef.current && editDraftRef.current.id === ann.id) {
              editDraftRef.current.title = titleInput.value;
            }
          });
          bodyTextarea.addEventListener('input', () => {
            if (editDraftRef.current && editDraftRef.current.id === ann.id) {
              editDraftRef.current.contentMd = bodyTextarea.value;
            }
          });

          const onKey = (ev: KeyboardEvent) => {
            if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
              ev.preventDefault();
              void doSave();
            } else if (ev.key === 'Escape') {
              ev.preventDefault();
              doCancel();
            }
          };
          titleInput.addEventListener('keydown', onKey);
          bodyTextarea.addEventListener('keydown', onKey);

          const btnRow = document.createElement('div');
          btnRow.style.display = 'flex';
          btnRow.style.justifyContent = 'flex-end';
          btnRow.style.gap = '6px';

          const cancelBtn = document.createElement('button');
          cancelBtn.type = 'button';
          cancelBtn.className = 'btn';
          cancelBtn.textContent = tr(localeRef.current, '取消', 'Cancel');
          cancelBtn.style.fontSize = '11px';
          cancelBtn.style.padding = '3px 9px';
          cancelBtn.addEventListener('mousedown', (e) => e.stopPropagation());
          cancelBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            doCancel();
          });

          const saveBtn = document.createElement('button');
          saveBtn.type = 'button';
          saveBtn.className = 'btn btn-primary';
          saveBtn.textContent = tr(localeRef.current, '保存', 'Save');
          saveBtn.style.fontSize = '11px';
          saveBtn.style.padding = '3px 9px';
          saveBtn.addEventListener('mousedown', (e) => e.stopPropagation());
          saveBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            void doSave();
          });

          btnRow.appendChild(cancelBtn);
          btnRow.appendChild(saveBtn);
          formWrap.appendChild(titleInput);
          formWrap.appendChild(bodyTextarea);
          formWrap.appendChild(btnRow);
          card.appendChild(formWrap);

          estimatedHeight = 196;
        } else if (!isCollapsed) {
          const isLong = ann.contentMd.length > 260 || ann.contentMd.split('\n').length > 6;
          const isLongExpanded = !!expandedLongIds[ann.id];

          const body = document.createElement('div');
          body.style.marginTop = '5px';
          body.style.color = 'var(--text-secondary)';
          body.innerHTML = renderSimpleMdHtml(ann.contentMd);

          if (isLong && !isLongExpanded) {
            body.className = 'codereader-note-body-compact';
            const fade = document.createElement('div');
            fade.className = 'codereader-note-fade';
            body.appendChild(fade);
            card.appendChild(body);

            const expandRow = document.createElement('div');
            expandRow.style.marginTop = '4px';
            const expandBtn = document.createElement('button');
            expandBtn.type = 'button';
            expandBtn.className = 'codereader-note-more-btn';
            expandBtn.textContent = tr(localeRef.current, '展开全文', 'Show more');
            expandBtn.addEventListener('mousedown', (e) => e.stopPropagation());
            expandBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              setExpandedLongIds((prev) => ({ ...prev, [ann.id]: true }));
            });
            expandRow.appendChild(expandBtn);
            card.appendChild(expandRow);

            estimatedHeight = 152;
          } else {
            card.appendChild(body);
            if (isLong && isLongExpanded) {
              const shrinkRow = document.createElement('div');
              shrinkRow.style.marginTop = '4px';
              const shrinkBtn = document.createElement('button');
              shrinkBtn.type = 'button';
              shrinkBtn.className = 'codereader-note-more-btn';
              shrinkBtn.textContent = tr(localeRef.current, '收起全文', 'Show less');
              shrinkBtn.addEventListener('mousedown', (e) => e.stopPropagation());
              shrinkBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                setExpandedLongIds((prev) => ({ ...prev, [ann.id]: false }));
              });
              shrinkRow.appendChild(shrinkBtn);
              card.appendChild(shrinkRow);
            }
            const lineCountEstimate = Math.max(
              2,
              Math.ceil(ann.contentMd.length / 58) + ann.contentMd.split('\n').length
            );
            estimatedHeight = Math.min(360, 56 + lineCountEstimate * 18);
          }
        }

        wrapper.appendChild(card);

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
      if (editorRef.current !== editor || createdZoneNodes.length === 0) return;
      editor.changeViewZones((accessor) => {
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
  }, [filePath, content, annotations, showAnnotations, collapsedIds, expandedLongIds, editingId, showOverview, editorReadySeq, locale]);

  // Close trail popover on Esc or outside click
  useEffect(() => {
    if (!showTrail) return;
    const onDown = () => setShowTrail(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowTrail(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [showTrail]);

  const pathSegments = filePath ? filePath.split('/') : [];
  const allCollapsed = annotations.length > 0 && annotations.every((a) => !!collapsedIds[a.id]);
  const showingOverview = showOverview || !filePath;

  const handleToggleCollapseAll = () => {
    if (allCollapsed) {
      setCollapsedIds((prev) => {
        const next = { ...prev };
        for (const a of annotations) delete next[a.id];
        return next;
      });
    } else {
      setCollapsedIds((prev) => {
        const next = { ...prev };
        for (const a of annotations) next[a.id] = true;
        return next;
      });
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', position: 'relative' }}>
      <div className="open-tabs-bar">
        {overviewSlot && onOpenOverview && (
          <div
            className={`file-tab ${showingOverview ? 'active' : ''}`}
            onClick={onOpenOverview}
            title={tx('项目阅读概览', 'Project Reading Overview')}
            style={{ flexShrink: 0 }}
          >
            <LayoutDashboard size={12} color={showingOverview ? '#60a5fa' : '#94a3b8'} style={{ flexShrink: 0 }} />
            <span>{tx('概览', 'Overview')}</span>
          </div>
        )}
        {openFiles.map((fp) => {
          const active = !showingOverview && fp === filePath;
          const base = fp.split('/').pop() ?? fp;
          return (
            <div
              key={fp}
              className={`file-tab ${active ? 'active' : ''}`}
              onClick={() => onSelectTab(fp)}
              title={fp}
            >
              <FileCode2 size={12} color={active ? '#60a5fa' : '#64748b'} style={{ flexShrink: 0 }} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{base}</span>
              <button
                type="button"
                className="file-tab-close"
                title={tx('关闭标签', 'Close tab')}
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(fp);
                }}
              >
                <X size={11} />
              </button>
            </div>
          );
        })}
      </div>

      <div className="editor-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0, flex: 1 }}>
          <button
            type="button"
            className="btn-ghost"
            disabled={!canGoBack}
            onClick={onGoBack}
            title={tx('后退到上一位置 (Alt + ←)', 'Go back (Alt + ←)')}
          >
            <ArrowLeft size={14} />
          </button>
          <button
            type="button"
            className="btn-ghost"
            disabled={!canGoForward}
            onClick={onGoForward}
            title={tx('前进到下一位置 (Alt + →)', 'Go forward (Alt + →)')}
          >
            <ArrowRight size={14} />
          </button>
          <button
            type="button"
            className={`btn-ghost ${showTrail ? 'btn-icon-active' : ''}`}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => setShowTrail((v) => !v)}
            title={tx('查看持久化阅读轨迹', 'View persistent reading trail')}
          >
            <Clock size={14} />
          </button>
          <div className="divider-v" style={{ margin: '0 4px' }} />
          <div className="breadcrumb" title={filePath ?? undefined}>
            {pathSegments.length > 0 ? (
              pathSegments.map((seg, idx) => (
                <span key={`${seg}-${idx}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  {idx > 0 && <ChevronRight size={11} style={{ opacity: 0.45 }} />}
                  <span className={idx === pathSegments.length - 1 ? 'breadcrumb-file' : undefined}>
                    {seg}
                  </span>
                </span>
              ))
            ) : (
              <span>{tx('请从左侧文件树、文件路线或阅读序列中选择文件', 'Select a file from the left tree, guide, or reading plan')}</span>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {!showingOverview && filePath && (filePath.endsWith('.py') || filePath.endsWith('.pyi')) && (
            <>
              <button
                type="button"
                className="btn"
                style={{ padding: '3px 7px', fontSize: 12 }}
                onClick={() => editorRef.current && void triggerGoToDefinition(editorRef.current)}
                title={tx('转到光标处符号定义 (F12 / Cmd+点击)', 'Go to symbol definition (F12 / Cmd+Click)')}
              >
                <Crosshair size={13} />
                {tx('定义', 'Def')}
              </button>
              <button
                type="button"
                className="btn"
                style={{ padding: '3px 7px', fontSize: 12 }}
                onClick={() => editorRef.current && triggerFindReferences(editorRef.current)}
                title={tx('查找光标处符号的所有引用 (Shift+F12)', 'Find all symbol references (Shift+F12)')}
              >
                <GitFork size={13} />
                {tx('引用', 'Refs')}
              </button>
            </>
          )}
          {!showingOverview && selection && (
            <>
              <span className="badge" style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent)' }}>
                L{selection.startLine}-{selection.endLine}
              </span>
              <button
                type="button"
                className="btn"
                style={{ padding: '3px 8px', fontSize: 12 }}
                onClick={() => openNoteComposer(selection)}
              >
                <PencilLine size={13} />
                {tx('写笔记', 'Note')}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                style={{ padding: '3px 8px', fontSize: 12 }}
                disabled={annotating}
                onClick={() => onAnnotateSelection(selection)}
              >
                <Sparkles size={13} />
                {annotating ? tx('生成中...', 'Generating...') : tx('生成行内注释', 'Inline Note')}
              </button>
              <button
                type="button"
                className="btn"
                style={{ padding: '3px 8px', fontSize: 12 }}
                onClick={() => onAskSelection(selection)}
              >
                <MessageSquarePlus size={13} />
                {tx('右侧提问', 'Ask AI')}
              </button>
            </>
          )}
          <span className="badge">
            {tx(`${annotations.length} 条注释`, `${annotations.length} ${annotations.length === 1 ? 'note' : 'notes'}`)}
          </span>
          {annotations.length > 0 && showAnnotations && !showingOverview && (
            <button
              type="button"
              className="btn"
              style={{ padding: '3px 7px', fontSize: 11.5 }}
              onClick={handleToggleCollapseAll}
              title={allCollapsed ? tx('展开当前文件全部注释', 'Expand all annotations') : tx('收起当前文件全部注释', 'Collapse all annotations')}
            >
              {allCollapsed ? <UnfoldVertical size={13} /> : <FoldVertical size={13} />}
              {allCollapsed ? tx('全部展开', 'Expand All') : tx('全部收起', 'Collapse All')}
            </button>
          )}
          <button
            type="button"
            className="btn"
            onClick={() => setShowAnnotations((v) => !v)}
            title={tx('显示或隐藏行内虚拟注释 (Option+A)', 'Show or hide inline virtual annotations (Option+A)')}
          >
            {showAnnotations ? <Eye size={14} /> : <EyeOff size={14} />}
            {showAnnotations ? tx('隐藏注释', 'Hide Notes') : tx('显示注释', 'Show Notes')}
          </button>
        </div>
      </div>

      {viewCommit && !showingOverview && (
        <div className="commit-view-banner">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <GitCommitHorizontal size={13} />
            {tx('正在只读查看 Git 基线版本', 'Viewing read-only Git baseline')}{' '}
            <code>@{viewCommit}</code>
            {tx('（未修改本地工作区）', ' (workspace untouched)')}
          </span>
          {onClearViewCommit && (
            <button
              type="button"
              className="btn"
              style={{ fontSize: 11, padding: '2px 8px' }}
              onClick={onClearViewCommit}
            >
              {tx('切回当前工作区', 'Back to Workspace')}
            </button>
          )}
        </div>
      )}

      {showTrail && (
        <TrailPopover
          entries={trail}
          onJump={onJumpTrail}
          onClear={onClearTrail}
          onClose={() => setShowTrail(false)}
        />
      )}

      <div ref={editorBodyRef} className="editor-body">
        {showingOverview && overviewSlot ? (
          overviewSlot
        ) : filePath ? (
          <>
            <Editor
              height="100%"
              theme={theme === 'light' ? 'gloss-parchment-light' : 'gloss-tokyo-slate'}
              path={`codereader:///${projectId}/${filePath}`}
              language={detectLanguage(filePath)}
              value={content}
              onMount={handleMount}
              options={{
                readOnly: true,
                minimap: { enabled: true },
                fontSize: 13,
                fontFamily: "'JetBrains Mono', 'SF Mono', 'Fira Code', Menlo, Monaco, monospace",
                fontLigatures: true,
                lineHeight: 21,
                padding: { top: 10, bottom: 24 },
                scrollBeyondLastLine: false,
                smoothScrolling: true,
                automaticLayout: true,
                wordWrap: 'off',
                renderLineHighlight: 'all',
                'semanticHighlighting.enabled': true,
              }}
            />
            {((explainExpanded && lockedSelection) || (pillVisible && selection)) && popoverAnchor && !popoverDismissed && (
              <ExplainPopover
                projectId={projectId}
                selection={(explainExpanded && lockedSelection) ? lockedSelection : selection!}
                anchor={popoverAnchor}
                annotating={annotating}
                harnessName={harnessName}
                model={fastModel}
                onModelChange={onFastModelChange}
                customModels={customModels}
                onAddCustomModel={onAddCustomModel}
                noteTriggerSeq={noteTriggerSeq}
                askTriggerSeq={askTriggerSeq}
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
          <div className="empty-state">
            <GlossLogo size={46} />
            <div>
              <div style={{ fontSize: 16, fontWeight: 650, color: 'var(--text)', marginBottom: 6 }}>
                {tx('Gloss · 只读源码伴读视图', 'Gloss · Read-only Source Reader')}
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)', maxWidth: 420 }}>
                {tx(
                  '在左侧打开任意源码文件，框选代码即可弹出伴读解释或行内虚拟注释，绝不修改目标仓库文件。',
                  'Open any source file on the left and select code to explain or add virtual inline annotations without modifying the repo.'
                )}
              </div>
            </div>
            <div className="shortcut-grid">
              <span className="kbd-pill"><kbd>⌘</kbd> + {tx('点击 跳转定义', 'Click Definition')}</span>
              <span className="kbd-pill"><kbd>F12</kbd> {tx('转到定义', 'Go to Definition')}</span>
              <span className="kbd-pill"><kbd>⇧ F12</kbd> {tx('查找引用', 'Find References')}</span>
              <span className="kbd-pill"><kbd>⌥ ←/→</kbd> {tx('前进后退', 'Back / Forward')}</span>
              <span className="kbd-pill"><kbd>⌘ B</kbd> {tx('切换左侧栏', 'Toggle Left Pane')}</span>
              <span className="kbd-pill"><kbd>⌘ J</kbd> {tx('切换右侧栏', 'Toggle Right Pane')}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
