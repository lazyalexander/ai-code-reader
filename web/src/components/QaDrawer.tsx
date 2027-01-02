import { BookmarkPlus, CheckCircle2, ChevronDown, ChevronRight, Cpu, Download, GitCommitHorizontal, HelpCircle, Layers, Loader2, Pencil, Send, Square, Trash2, Upload } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { CommitBadge, isStale } from './CommitBadge';
import Markdown from 'react-markdown';
import { summarizeQaPreview, syncExpandedQaIds } from '../helpers';
import {
  allowFileUrlTransform,
  extractFileAnchorsFromMd,
  MarkdownJumpContext,
  type MarkdownJumpContextValue,
  STABLE_MD_COMPONENTS,
  type SymbolAnchor,
} from '../markdownLinks';
import { useI18n } from '../i18n';
import type { Annotation, OverlayLayer, QaMessage } from '../types';
import type { CodeSelection } from './CodeViewer';
import { ModelSelect } from './ModelSelect';

export type RightPaneTab = 'qa' | 'notes' | 'diagrams';

interface QaDrawerProps {
  activeTab: RightPaneTab;
  onTabChange: (tab: RightPaneTab) => void;
  diagramCount: number;
  diagramSlot: ReactNode;
  activeFile: string | null;
  projectRootPath?: string | null;
  selection: CodeSelection | null;
  harnessName?: string;
  onOpenHarnessModal?: () => void;
  model: string;
  onModelChange: (model: string) => void;
  customModels: string[];
  onAddCustomModel: (model: string) => void;
  qaMessages: QaMessage[];
  fileAnnotations: Annotation[];
  overlays: OverlayLayer[];
  viewCommit: string | null;
  upstreamCommit?: string | null;
  exportWarning?: string | null;
  onExportOverlay: (opts?: { commit?: string; force?: boolean }) => void;
  onDismissExportWarning?: () => void;
  onImportOverlayFile: (file: File) => void;
  onToggleOverlay: (layerId: string, enabled: boolean) => void;
  onDeleteOverlay: (layerId: string) => void;
  onViewAtCommit: (commit: string | null) => void;
  streamingText: string;
  streamingStatus: string | null;
  asking: boolean;
  draftPrompt?: { text: string; seq: number } | null;
  activeFileQuestionCount?: number;
  onResolveActiveFileQuestions?: () => void;
  onAsk: (question: string) => void;
  onCancelAsk: () => void;
  onPromoteQaToAnnotation: (qa: QaMessage) => void;
  onJumpToLine: (line: number) => void;
  onJumpToFileLine: (filePath: string, line?: number) => void;
  /** Opens a file at a historical commit (used for links inside stale QA answers). */
  onJumpToFileLineAtCommit?: (filePath: string, line: number | undefined, commit: string) => void;
  onJumpToSymbol?: (symbol: string, anchors: SymbolAnchor[]) => void;
  onUpdateAnnotation: (id: string, patch: { title: string; contentMd: string }) => Promise<void>;
  onDeleteAnnotation: (id: string) => void;
}

export function QaDrawer({
  activeTab,
  onTabChange,
  diagramCount,
  diagramSlot,
  activeFile,
  projectRootPath,
  selection,
  harnessName = 'agy',
  onOpenHarnessModal,
  model,
  onModelChange,
  customModels,
  onAddCustomModel,
  qaMessages,
  fileAnnotations,
  overlays,
  viewCommit,
  upstreamCommit,
  exportWarning,
  onExportOverlay,
  onDismissExportWarning,
  onImportOverlayFile,
  onToggleOverlay,
  onDeleteOverlay,
  onViewAtCommit,
  streamingText,
  streamingStatus,
  asking,
  draftPrompt,
  activeFileQuestionCount = 0,
  onResolveActiveFileQuestions,
  onAsk,
  onCancelAsk,
  onPromoteQaToAnnotation,
  onJumpToLine,
  onJumpToFileLine,
  onJumpToFileLineAtCommit,
  onJumpToSymbol,
  onUpdateAnnotation,
  onDeleteAnnotation,
}: QaDrawerProps) {
  const { tx } = useI18n();
  const [question, setQuestion] = useState('');
  const [qaScope, setQaScope] = useState<'file' | 'all'>('all');
  const [pinnedQaId, setPinnedQaId] = useState<string | null>(null);
  const [qaExpansion, setQaExpansion] = useState(() =>
    syncExpandedQaIds(new Set(), new Set(), qaMessages)
  );
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editBody, setEditBody] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const overlayFileInputRef = useRef<HTMLInputElement | null>(null);
  const qaScrollRef = useRef<HTMLDivElement | null>(null);
  const onJumpToFileLineRef = useRef(onJumpToFileLine);
  onJumpToFileLineRef.current = onJumpToFileLine;
  const onJumpAtCommitRef = useRef(onJumpToFileLineAtCommit);
  onJumpAtCommitRef.current = onJumpToFileLineAtCommit;
  const qaMessagesRef = useRef(qaMessages);
  qaMessagesRef.current = qaMessages;
  const onJumpToSymbolRef = useRef(onJumpToSymbol);
  onJumpToSymbolRef.current = onJumpToSymbol;

  const preserveScrollJump = (sourceQaId: string | undefined, fn: () => void) => {
    const savedTop = qaScrollRef.current?.scrollTop ?? null;
    if (sourceQaId) setPinnedQaId(sourceQaId);
    fn();
    if (savedTop !== null) {
      requestAnimationFrame(() => {
        if (qaScrollRef.current) {
          qaScrollRef.current.scrollTop = savedTop;
        }
      });
    }
  };

  const triggerFileJump = useMemo(
    () => (filePath: string, line?: number, sourceQaId?: string) => {
      // Links inside stale answers open the code as it was when the answer was generated
      const qa = sourceQaId ? qaMessagesRef.current.find((m) => m.id === sourceQaId) : undefined;
      const atCommit = qa && isStale(qa) && qa.baseCommit && onJumpAtCommitRef.current ? qa.baseCommit : null;
      preserveScrollJump(sourceQaId, () =>
        atCommit
          ? onJumpAtCommitRef.current!(filePath, line, atCommit)
          : onJumpToFileLineRef.current(filePath, line)
      );
    },
    []
  );

  const triggerSymbolJump = useMemo(
    () => (symbol: string, anchors: SymbolAnchor[], sourceQaId?: string) => {
      preserveScrollJump(sourceQaId, () => onJumpToSymbolRef.current?.(symbol, anchors));
    },
    []
  );

  useEffect(() => {
    setQaExpansion((prev) => {
      const next = syncExpandedQaIds(prev.expandedIds, prev.seenIds, qaMessages);
      if (
        next.expandedIds.size === prev.expandedIds.size &&
        next.seenIds.size === prev.seenIds.size &&
        [...next.expandedIds].every((id) => prev.expandedIds.has(id)) &&
        [...next.seenIds].every((id) => prev.seenIds.has(id))
      ) {
        return prev;
      }
      return next;
    });
  }, [qaMessages]);

  useEffect(() => {
    if (draftPrompt && draftPrompt.seq > 0) {
      setQuestion(draftPrompt.text);
      window.setTimeout(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      }, 40);
    }
  }, [draftPrompt]);

  const fileQaMessages = useMemo(
    () => (activeFile ? qaMessages.filter((qa) => qa.filePath === activeFile) : []),
    [qaMessages, activeFile]
  );

  const visibleQaMessages = useMemo(() => {
    if (qaScope === 'file' && activeFile) {
      return qaMessages.filter((qa) => qa.filePath === activeFile || qa.id === pinnedQaId);
    }
    return qaMessages;
  }, [qaScope, activeFile, qaMessages, pinnedQaId]);

  const streamingCtx = useMemo<MarkdownJumpContextValue>(
    () => ({
      rootPath: projectRootPath ?? undefined,
      anchors: extractFileAnchorsFromMd(
        streamingText,
        projectRootPath ?? undefined,
        activeFile ? [{ filePath: activeFile }] : []
      ),
      onJumpFile: triggerFileJump,
      onJumpSymbol: onJumpToSymbol ? triggerSymbolJump : undefined,
    }),
    [projectRootPath, streamingText, activeFile, triggerFileJump, triggerSymbolJump, onJumpToSymbol]
  );

  const startEdit = (ann: Annotation) => {
    setEditingId(ann.id);
    setEditTitle(ann.title);
    setEditBody(ann.contentMd);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditTitle('');
    setEditBody('');
  };

  const saveEdit = async (ann: Annotation) => {
    const trimmedBody = editBody.trim();
    if (!trimmedBody || savingEdit) return;
    setSavingEdit(true);
    try {
      await onUpdateAnnotation(ann.id, {
        title: editTitle.trim() || ann.title,
        contentMd: trimmedBody,
      });
      cancelEdit();
    } finally {
      setSavingEdit(false);
    }
  };

  const expandedVisibleCount = useMemo(
    () => visibleQaMessages.filter((qa) => qaExpansion.expandedIds.has(qa.id)).length,
    [visibleQaMessages, qaExpansion.expandedIds]
  );

  const toggleQaCard = (id: string) => {
    setQaExpansion((prev) => {
      const nextExpanded = new Set(prev.expandedIds);
      if (nextExpanded.has(id)) nextExpanded.delete(id);
      else nextExpanded.add(id);
      return { ...prev, expandedIds: nextExpanded };
    });
  };

  const setVisibleQaExpanded = (expand: boolean) => {
    setQaExpansion((prev) => {
      const nextExpanded = new Set(prev.expandedIds);
      for (const qa of visibleQaMessages) {
        if (expand) nextExpanded.add(qa.id);
        else nextExpanded.delete(qa.id);
      }
      return { ...prev, expandedIds: nextExpanded };
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (!q || asking) return;
    setQuestion('');
    onAsk(q);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="pane-tabs">
        <button
          type="button"
          className={`tab-btn ${activeTab === 'qa' ? 'active' : ''}`}
          onClick={() => onTabChange('qa')}
        >
          {tx(`问答 (${qaMessages.length})`, `Q&A (${qaMessages.length})`)}
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === 'notes' ? 'active' : ''}`}
          onClick={() => onTabChange('notes')}
        >
          {tx(`注释 (${fileAnnotations.length})`, `Notes (${fileAnnotations.length})`)}
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === 'diagrams' ? 'active' : ''}`}
          onClick={() => onTabChange('diagrams')}
        >
          {tx(`图表 (${diagramCount})`, `Diagrams (${diagramCount})`)}
        </button>
      </div>

      {activeTab === 'diagrams' ? (
        <div style={{ flex: 1, minHeight: 0 }}>{diagramSlot}</div>
      ) : activeTab === 'qa' ? (
        <>
          {qaMessages.length > 0 && (
            <div className="qa-filter-bar">
              <button
                type="button"
                className={`qa-scope-btn ${qaScope === 'all' ? 'active' : ''}`}
                onClick={() => {
                  setPinnedQaId(null);
                  setQaScope('all');
                }}
              >
                {tx(`全部 (${qaMessages.length})`, `All (${qaMessages.length})`)}
              </button>
              <button
                type="button"
                className={`qa-scope-btn ${qaScope === 'file' ? 'active' : ''}`}
                disabled={!activeFile}
                onClick={() => {
                  setPinnedQaId(null);
                  setQaScope('file');
                }}
              >
                {tx(`当前文件 (${activeFile ? fileQaMessages.length : 0})`, `This file (${activeFile ? fileQaMessages.length : 0})`)}
              </button>
              {visibleQaMessages.length > 1 && (
                <div className="qa-bulk-actions">
                  {expandedVisibleCount < visibleQaMessages.length && (
                    <button
                      type="button"
                      className="qa-bulk-btn"
                      onClick={() => setVisibleQaExpanded(true)}
                    >
                      {tx('全部展开', 'Expand all')}
                    </button>
                  )}
                  {expandedVisibleCount > 0 && (
                    <button
                      type="button"
                      className="qa-bulk-btn"
                      onClick={() => setVisibleQaExpanded(false)}
                    >
                      {tx('全部收起', 'Collapse all')}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {activeFile && activeFileQuestionCount > 0 && onResolveActiveFileQuestions && (
            <div className="question-resolve-bar">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                <HelpCircle size={13} style={{ flexShrink: 0 }} />
                <span>
                  {tx(
                    `当前文件有 ${activeFileQuestionCount} 个步骤标为「疑问」`,
                    `${activeFileQuestionCount} steps marked as question in this file`
                  )}
                </span>
              </span>
              <button
                type="button"
                className="btn"
                style={{ fontSize: 11, padding: '2px 7px', flexShrink: 0 }}
                onClick={onResolveActiveFileQuestions}
              >
                <CheckCircle2 size={11} />
                {tx('标为已读', 'Mark done')}
              </button>
            </div>
          )}

          <div ref={qaScrollRef} className="qa-scroll">
            {(asking || streamingText) && (
              <div className="qa-card" style={{ borderColor: 'var(--accent)' }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 12,
                    color: 'var(--accent)',
                    marginBottom: 6,
                  }}
                >
                  <Loader2 size={13} className="spin" />
                  <span>{streamingStatus || tx(`${harnessName} 思考中...`, `${harnessName} thinking...`)}</span>
                </div>
                {streamingText && (
                  <div className="markdown-body">
                    <MarkdownJumpContext.Provider value={streamingCtx}>
                      <Markdown urlTransform={allowFileUrlTransform} components={STABLE_MD_COMPONENTS}>
                        {streamingText}
                      </Markdown>
                    </MarkdownJumpContext.Provider>
                  </div>
                )}
              </div>
            )}

            {qaMessages.length === 0 && !asking && (
              <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: 6 }}>
                {tx('选中一段代码或直接提问，', 'Select code or ask a question below. ')}
                <code>{harnessName}</code>
                {tx(
                  ' 会带着当前文件与选区上下文回答，并可一键沉淀为行内虚拟注释。',
                  ' answers with active file & selection context and lets you pin answers inline.'
                )}
              </div>
            )}

            {qaMessages.length > 0 && visibleQaMessages.length === 0 && !asking && (
              <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: 8, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 6 }}>
                <span>{tx('当前文件暂无问答记录。', 'No Q&A records for the current file.')}</span>
                <button
                  type="button"
                  className="btn"
                  style={{ fontSize: 11.5, padding: '3px 9px' }}
                  onClick={() => {
                    setPinnedQaId(null);
                    setQaScope('all');
                  }}
                >
                  {tx(`查看全部 (${qaMessages.length})`, `Show all (${qaMessages.length})`)}
                </button>
              </div>
            )}

            {visibleQaMessages.map((qa) => {
              const isExpanded = qaExpansion.expandedIds.has(qa.id);
              const isPinned = pinnedQaId === qa.id;
              const previewText = !isExpanded ? summarizeQaPreview(qa.answerMd) : '';
              const shortFile = qa.filePath
                ? `${qa.filePath.split('/').pop() ?? qa.filePath}${qa.startLine ? `:${qa.startLine}` : ''}`
                : null;
              return (
                <div
                  key={qa.id}
                  className={`qa-card${isExpanded ? '' : ' qa-card-collapsed'}${isPinned ? ' qa-card-pinned' : ''}`}
                >
                  <button
                    type="button"
                    className="qa-card-toggle"
                    aria-expanded={isExpanded}
                    onClick={() => toggleQaCard(qa.id)}
                  >
                    <div className="qa-card-header-row">
                      {isExpanded ? (
                        <ChevronDown size={13} className="qa-card-chevron" />
                      ) : (
                        <ChevronRight size={13} className="qa-card-chevron" />
                      )}
                      <span className={`qa-card-title${isExpanded ? '' : ' qa-card-title-clamped'}`}>
                        {qa.question}
                      </span>
                      <CommitBadge item={qa} />
                    </div>
                    {!isExpanded && (shortFile || previewText) && (
                      <div className="qa-card-summary-row">
                        {shortFile && <span className="qa-card-loc">{shortFile}</span>}
                        {previewText && <span className="qa-card-preview">{previewText}</span>}
                      </div>
                    )}
                  </button>

                  {isExpanded && (
                    <div className="qa-card-body">
                      {isStale(qa) && qa.baseCommit && (
                        <div className="qa-stale-note">
                          {tx(
                            `当前版本相关代码已改动，点击文件链接将打开 @${qa.baseCommit.slice(0, 7)} 时的代码`,
                            `Related code changed; file links will open snapshot @${qa.baseCommit.slice(0, 7)}`
                          )}
                        </div>
                      )}
                      {qa.filePath && (
                        <button
                          type="button"
                          className="md-file-link"
                          style={{ marginBottom: 6, display: 'inline-block' }}
                          title={tx('点击跳转到该代码位置', 'Jump to this code location')}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => triggerFileJump(qa.filePath!, qa.startLine ?? 1, qa.id)}
                        >
                          {tx('上下文：', 'Context: ')}
                          {qa.filePath}
                          {qa.startLine ? `:${qa.startLine}-${qa.endLine ?? qa.startLine}` : ''}
                        </button>
                      )}
                      <div className="markdown-body" style={{ color: 'var(--text-secondary)' }}>
                        <MarkdownJumpContext.Provider
                          value={{
                            qaId: qa.id,
                            rootPath: projectRootPath ?? undefined,
                            anchors: extractFileAnchorsFromMd(qa.answerMd, projectRootPath ?? undefined, [
                              ...(qa.filePath ? [{ filePath: qa.filePath, line: qa.startLine ?? undefined }] : []),
                              ...(activeFile ? [{ filePath: activeFile }] : []),
                            ]),
                            onJumpFile: triggerFileJump,
                            onJumpSymbol: onJumpToSymbol ? triggerSymbolJump : undefined,
                          }}
                        >
                          <Markdown urlTransform={allowFileUrlTransform} components={STABLE_MD_COMPONENTS}>
                            {qa.answerMd}
                          </Markdown>
                        </MarkdownJumpContext.Provider>
                      </div>
                      {qa.filePath && qa.startLine && (
                        <div style={{ marginTop: 8, display: 'flex', justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            className="btn"
                            style={{ fontSize: 11, padding: '3px 8px' }}
                            onClick={() => onPromoteQaToAnnotation(qa)}
                          >
                            <BookmarkPlus size={12} />
                            {tx('转为行内注释', 'Pin as Annotation')}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <form className="qa-composer" onSubmit={handleSubmit}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11,
                  color: selection ? 'var(--accent)' : 'var(--text-muted)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {selection
                  ? tx(
                      `绑定选区：${selection.filePath}:${selection.startLine}-${selection.endLine}`,
                      `Selection: ${selection.filePath}:${selection.startLine}-${selection.endLine}`
                    )
                  : activeFile
                  ? tx(`当前文件：${activeFile}`, `File: ${activeFile}`)
                  : tx('未绑定文件', 'No file selected')}
              </span>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                {onOpenHarnessModal && (
                  <button
                    type="button"
                    className="btn"
                    style={{ fontSize: 11, padding: '3px 7px' }}
                    onClick={onOpenHarnessModal}
                    title={tx('切换或配置接手当前项目的 AI Harness', 'Switch or configure AI Harness')}
                  >
                    <Cpu size={11} />
                    {harnessName}
                  </button>
                )}
                <ModelSelect
                  style={{ fontSize: 11, padding: '3px 6px' }}
                  value={model}
                  onChange={onModelChange}
                  customModels={customModels}
                  onAddCustomModel={onAddCustomModel}
                />
              </div>
            </div>

            <textarea
              ref={textareaRef}
              className="textarea"
              placeholder={tx('针对当前代码提问... (Cmd/Ctrl + Enter 发送)', 'Ask about this code... (Cmd/Ctrl + Enter to send)')}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  handleSubmit(e);
                }
              }}
            />

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              {asking ? (
                <button type="button" className="btn" onClick={onCancelAsk}>
                  <Square size={13} />
                  {tx('停止', 'Stop')}
                </button>
              ) : (
                <button type="submit" className="btn btn-primary" disabled={!question.trim()}>
                  <Send size={13} />
                  {tx(`提问 (${harnessName})`, `Ask (${harnessName})`)}
                </button>
              )}
            </div>
          </form>
        </>
      ) : (
        <div className="pane-body">
          <div className="overlay-box">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 600 }}>
                <Layers size={13} color="var(--accent-indigo)" />
                {tx(
                  `只读伴读叠加层 (${overlays.filter((o) => o.enabled).length}/${overlays.length})`,
                  `Read-only Overlays (${overlays.filter((o) => o.enabled).length}/${overlays.length})`
                )}
              </span>
              <div style={{ display: 'flex', gap: 4 }}>
                <button
                  type="button"
                  className="btn"
                  style={{ fontSize: 11, padding: '2px 7px' }}
                  title={tx('把当前笔记导出为绑定 Git commit 的 .overlay.json 伴读包', 'Export current notes as a commit-scoped .overlay.json bundle')}
                  onClick={() => onExportOverlay()}
                >
                  <Download size={11} />
                  {tx('导出包', 'Export')}
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ fontSize: 11, padding: '2px 7px' }}
                  title={tx('导入 .overlay.json 只读伴读层，叠在当前源码上', 'Import a read-only .overlay.json annotation layer')}
                  onClick={() => overlayFileInputRef.current?.click()}
                >
                  <Upload size={11} />
                  {tx('导入层', 'Import')}
                </button>
                <input
                  ref={overlayFileInputRef}
                  type="file"
                  accept=".json,application/json"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) onImportOverlayFile(file);
                    e.target.value = '';
                  }}
                />
              </div>
            </div>

            {exportWarning && (
              <div
                style={{
                  padding: '7px 8px',
                  borderRadius: 7,
                  border: '1px solid rgba(251, 191, 36, 0.45)',
                  background: 'var(--amber-soft)',
                  color: 'var(--amber)',
                  fontSize: 11.5,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <span>{exportWarning}</span>
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  {upstreamCommit && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ fontSize: 11, padding: '2px 8px' }}
                      onClick={() => onExportOverlay({ commit: upstreamCommit })}
                    >
                      {tx(`改用远端基线 @${upstreamCommit} 导出`, `Export using upstream @${upstreamCommit}`)}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn"
                    style={{ fontSize: 11, padding: '2px 8px' }}
                    onClick={() => onExportOverlay({ force: true })}
                  >
                    {tx('仍按本地导出', 'Export local anyway')}
                  </button>
                  {onDismissExportWarning && (
                    <button
                      type="button"
                      className="btn-ghost"
                      style={{ fontSize: 11, padding: '2px 6px' }}
                      onClick={onDismissExportWarning}
                    >
                      {tx('取消', 'Cancel')}
                    </button>
                  )}
                </div>
              </div>
            )}

            {overlays.length === 0 ? (
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {tx(
                  '可将笔记导出为绑定 Git 版本的 .overlay.json，或导入他人的伴读包叠在当前代码上查看。',
                  'Export notes to a Git-pinned .overlay.json file or import shared overlays to view non-destructively.'
                )}
              </div>
            ) : (
              overlays.map((layer) => {
                const viewingThisCommit = !!layer.baseCommit && viewCommit === layer.baseCommit;
                return (
                  <div key={layer.id} className="overlay-layer-row">
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, cursor: 'pointer', flex: 1 }}>
                      <input
                        type="checkbox"
                        checked={layer.enabled}
                        onChange={(e) => onToggleOverlay(layer.id, e.target.checked)}
                      />
                      <span
                        style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500 }}
                        title={layer.remoteUrl ? tx(`来源: ${layer.remoteUrl}`, `Remote: ${layer.remoteUrl}`) : undefined}
                      >
                        {layer.name}
                      </span>
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, color: 'var(--text-muted)', flexShrink: 0 }}>
                        ({layer.annotationCount})
                      </span>
                    </label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                      {layer.baseCommit && (
                        <button
                          type="button"
                          className={`btn ${viewingThisCommit ? 'btn-icon-active' : ''}`}
                          style={{ fontSize: 10.5, padding: '1px 6px', fontFamily: 'var(--font-mono)' }}
                          title={
                            viewingThisCommit
                              ? tx('点击切回当前工作区', 'Switch back to working tree')
                              : tx(`以只读 Git 版本 @${layer.baseCommit} 查看当前文件`, `Inspect file at @${layer.baseCommit}`)
                          }
                          onClick={() => onViewAtCommit(viewingThisCommit ? null : layer.baseCommit)}
                        >
                          <GitCommitHorizontal size={11} />
                          @{layer.baseCommit}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-ghost"
                        title={tx('移除此叠加层', 'Remove overlay')}
                        onClick={() => onDeleteOverlay(layer.id)}
                      >
                        <Trash2 size={12} color="var(--red)" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {fileAnnotations.length === 0 ? (
            <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: 8 }}>
              {tx(
                '当前文件暂无虚拟注释。框选代码 → 写笔记，或生成行内注释即可添加。',
                'No virtual annotations on this file yet. Select code to add a note or generate inline AI notes.'
              )}
            </div>
          ) : (
            fileAnnotations.map((ann) => {
              const isEditing = editingId === ann.id;
              const isOverlay = !!ann.readonly || !!ann.layerId;
              const badgeLabel = isOverlay
                ? `${tx('层:', 'Layer:')} ${ann.layerName ?? 'Overlay'}`
                : ann.sourceType === 'from_qa'
                ? 'Q&A'
                : ann.sourceType === 'user_note'
                ? tx('笔记', 'Note')
                : 'AI';
              const badgeStyle = isOverlay
                ? { background: 'var(--accent-soft)', color: 'var(--accent-indigo)' }
                : ann.sourceType === 'user_note'
                ? { background: 'var(--green-soft)', color: 'var(--green)' }
                : { background: 'var(--accent-soft)', color: 'var(--accent)' };

              return (
                <div
                  key={ann.id}
                  className="step-card"
                  onClick={() => {
                    if (!isEditing) onJumpToLine(ann.startLine);
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      marginBottom: 4,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                      <span
                        style={{
                          ...badgeStyle,
                          fontSize: 10,
                          padding: '1px 5px',
                          borderRadius: 4,
                          fontWeight: 600,
                          flexShrink: 0,
                        }}
                      >
                        {badgeLabel}
                      </span>
                      <span
                        style={{
                          fontWeight: 600,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {ann.title}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--accent)' }}>
                        L{ann.startLine}-{ann.endLine}
                      </span>
                      {!isEditing && !isOverlay && (
                        <button
                          type="button"
                          className="btn-ghost"
                          title={tx('编辑注释', 'Edit annotation')}
                          onClick={(e) => {
                            e.stopPropagation();
                            startEdit(ann);
                          }}
                        >
                          <Pencil size={13} color="var(--text-secondary)" />
                        </button>
                      )}
                      {!isOverlay && (
                        <button
                          type="button"
                          className="btn-ghost"
                          title={tx('删除注释', 'Delete annotation')}
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteAnnotation(ann.id);
                          }}
                        >
                          <Trash2 size={13} color="var(--red)" />
                        </button>
                      )}
                    </div>
                  </div>
                  {isEditing ? (
                    <div
                      style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        className="input"
                        style={{ width: '100%', fontSize: 12 }}
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                            e.preventDefault();
                            void saveEdit(ann);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            cancelEdit();
                          }
                        }}
                      />
                      <textarea
                        autoFocus
                        className="textarea"
                        style={{ minHeight: 84, fontSize: 12 }}
                        value={editBody}
                        onChange={(e) => setEditBody(e.target.value)}
                        onKeyDown={(e) => {
                          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                            e.preventDefault();
                            void saveEdit(ann);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            cancelEdit();
                          }
                        }}
                      />
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                        <button
                          type="button"
                          className="btn"
                          style={{ fontSize: 11, padding: '2px 8px' }}
                          onClick={cancelEdit}
                          disabled={savingEdit}
                        >
                          {tx('取消', 'Cancel')}
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary"
                          style={{ fontSize: 11, padding: '2px 8px' }}
                          onClick={() => void saveEdit(ann)}
                          disabled={savingEdit || !editBody.trim()}
                        >
                          {savingEdit ? tx('保存中...', 'Saving...') : tx('保存', 'Save')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="markdown-body" style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                      <Markdown>{ann.contentMd}</Markdown>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
