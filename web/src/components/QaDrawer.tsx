import { BookmarkPlus, CheckCircle2, HelpCircle, Loader2, Pencil, Send, Square, Trash2 } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import type { Annotation, QaMessage } from '../types';
import type { CodeSelection } from './CodeViewer';
import { ModelSelect } from './ModelSelect';

export type RightPaneTab = 'qa' | 'notes' | 'diagrams';

interface QaDrawerProps {
  activeTab: RightPaneTab;
  onTabChange: (tab: RightPaneTab) => void;
  diagramCount: number;
  diagramSlot: ReactNode;
  activeFile: string | null;
  selection: CodeSelection | null;
  model: string;
  onModelChange: (model: string) => void;
  customModels: string[];
  onAddCustomModel: (model: string) => void;
  qaMessages: QaMessage[];
  fileAnnotations: Annotation[];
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
  onUpdateAnnotation: (id: string, patch: { title: string; contentMd: string }) => Promise<void>;
  onDeleteAnnotation: (id: string) => void;
}

const FILE_LINE_RE = /^([a-zA-Z0-9_.\-/]+\.(?:pyi?|tsx?|jsx?|rs|go|cpp|cc|cxx|cu|cuh|c|hpp|h|md|json|ya?ml|toml|sql|css|html|sh))(?::L?(\d+)(?:-\d+)?)?$/;

function parseFileRef(text: string): { filePath: string; line?: number } | null {
  const trimmed = text.trim();
  const m = trimmed.match(FILE_LINE_RE);
  if (!m) return null;
  // Require either a directory slash or explicit line number so bare words like "main.py" don't over-match unless clear
  if (!m[1].includes('/') && !m[2]) return null;
  return { filePath: m[1], line: m[2] ? Number(m[2]) : undefined };
}

export function QaDrawer({
  activeTab,
  onTabChange,
  diagramCount,
  diagramSlot,
  activeFile,
  selection,
  model,
  onModelChange,
  customModels,
  onAddCustomModel,
  qaMessages,
  fileAnnotations,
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
  onUpdateAnnotation,
  onDeleteAnnotation,
}: QaDrawerProps) {
  const [question, setQuestion] = useState('');
  const [qaScope, setQaScope] = useState<'file' | 'all'>('file');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editBody, setEditBody] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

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
    () => (activeFile ? qaMessages.filter((qa) => qa.filePath === activeFile) : qaMessages),
    [qaMessages, activeFile]
  );

  const visibleQaMessages = activeFile && qaScope === 'file' ? fileQaMessages : qaMessages;

  const mdComponents = useMemo(
    () => ({
      code({ className, children, ...props }: { className?: string; children?: ReactNode }) {
        const isBlock = !!className?.includes('language-');
        if (!isBlock) {
          const text = String(children ?? '').replace(/\n$/, '');
          const ref = parseFileRef(text);
          if (ref) {
            return (
              <button
                type="button"
                className="md-file-link"
                title={`跳转到 ${ref.filePath}${ref.line ? `:${ref.line}` : ''}`}
                onClick={() => onJumpToFileLine(ref.filePath, ref.line)}
              >
                {text}
              </button>
            );
          }
        }
        return (
          <code className={className} {...props}>
            {children}
          </code>
        );
      },
    }),
    [onJumpToFileLine]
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
          问答 ({qaMessages.length})
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === 'notes' ? 'active' : ''}`}
          onClick={() => onTabChange('notes')}
        >
          注释 ({fileAnnotations.length})
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === 'diagrams' ? 'active' : ''}`}
          onClick={() => onTabChange('diagrams')}
        >
          图表 ({diagramCount})
        </button>
      </div>

      {activeTab === 'diagrams' ? (
        <div style={{ flex: 1, minHeight: 0 }}>{diagramSlot}</div>
      ) : activeTab === 'qa' ? (
        <>
          {activeFile && qaMessages.length > 0 && (
            <div className="qa-filter-bar">
              <button
                type="button"
                className={`qa-scope-btn ${qaScope === 'file' ? 'active' : ''}`}
                onClick={() => setQaScope('file')}
              >
                当前文件 ({fileQaMessages.length})
              </button>
              <button
                type="button"
                className={`qa-scope-btn ${qaScope === 'all' ? 'active' : ''}`}
                onClick={() => setQaScope('all')}
              >
                全部 ({qaMessages.length})
              </button>
            </div>
          )}

          {activeFile && activeFileQuestionCount > 0 && onResolveActiveFileQuestions && (
            <div className="question-resolve-bar">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                <HelpCircle size={13} style={{ flexShrink: 0 }} />
                <span>当前文件有 {activeFileQuestionCount} 个步骤标为「疑问」</span>
              </span>
              <button
                type="button"
                className="btn"
                style={{ fontSize: 11, padding: '2px 7px', flexShrink: 0 }}
                onClick={onResolveActiveFileQuestions}
              >
                <CheckCircle2 size={11} />
                标为已读
              </button>
            </div>
          )}

          <div className="qa-scroll">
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
                  <span>{streamingStatus || 'agy 思考中...'}</span>
                </div>
                {streamingText && (
                  <div className="markdown-body">
                    <Markdown components={mdComponents}>{streamingText}</Markdown>
                  </div>
                )}
              </div>
            )}

            {qaMessages.length === 0 && !asking && (
              <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: 6 }}>
                选中一段代码或直接提问，<code>agy</code> 会带着当前文件与选区上下文回答，并可一键沉淀为行内虚拟注释。
              </div>
            )}

            {qaMessages.length > 0 && visibleQaMessages.length === 0 && !asking && (
              <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: 8, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 6 }}>
                <span>当前文件暂无问答记录。</span>
                <button
                  type="button"
                  className="btn"
                  style={{ fontSize: 11.5, padding: '3px 9px' }}
                  onClick={() => setQaScope('all')}
                >
                  查看全部 ({qaMessages.length})
                </button>
              </div>
            )}

            {visibleQaMessages.map((qa) => (
              <div key={qa.id} className="qa-card">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    marginBottom: 6,
                  }}
                >
                  <span style={{ fontWeight: 600, fontSize: 12.5 }}>{qa.question}</span>
                </div>
                {qa.filePath && (
                  <button
                    type="button"
                    className="md-file-link"
                    style={{ marginBottom: 6, display: 'inline-block' }}
                    title="点击跳转到该代码位置"
                    onClick={() => onJumpToFileLine(qa.filePath!, qa.startLine ?? 1)}
                  >
                    上下文：{qa.filePath}
                    {qa.startLine ? `:${qa.startLine}-${qa.endLine ?? qa.startLine}` : ''}
                  </button>
                )}
                <div className="markdown-body" style={{ color: '#c9d1d9' }}>
                  <Markdown components={mdComponents}>{qa.answerMd}</Markdown>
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
                      转为行内注释
                    </button>
                  </div>
                )}
              </div>
            ))}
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
                  ? `绑定选区：${selection.filePath}:${selection.startLine}-${selection.endLine}`
                  : activeFile
                  ? `当前文件：${activeFile}`
                  : '未绑定文件'}
              </span>
              <ModelSelect
                style={{ fontSize: 11, padding: '3px 6px' }}
                value={model}
                onChange={onModelChange}
                customModels={customModels}
                onAddCustomModel={onAddCustomModel}
              />
            </div>

            <textarea
              ref={textareaRef}
              className="textarea"
              placeholder="针对当前代码提问... (Cmd/Ctrl + Enter 发送)"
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
                  停止
                </button>
              ) : (
                <button type="submit" className="btn btn-primary" disabled={!question.trim()}>
                  <Send size={13} />
                  提问 (agy)
                </button>
              )}
            </div>
          </form>
        </>
      ) : (
        <div className="pane-body">
          {fileAnnotations.length === 0 ? (
            <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: 8 }}>
              当前文件暂无虚拟注释。框选代码 → 写笔记，或生成行内注释即可添加。
            </div>
          ) : (
            fileAnnotations.map((ann) => {
              const isEditing = editingId === ann.id;
              const badgeLabel =
                ann.sourceType === 'from_qa' ? 'Q&A' : ann.sourceType === 'user_note' ? '笔记' : 'AI';
              const badgeStyle =
                ann.sourceType === 'user_note'
                  ? { background: 'rgba(52, 211, 153, 0.2)', color: '#6ee7b7' }
                  : { background: 'rgba(88, 166, 255, 0.2)', color: '#79c0ff' };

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
                      {!isEditing && (
                        <button
                          type="button"
                          className="btn-ghost"
                          title="编辑注释"
                          onClick={(e) => {
                            e.stopPropagation();
                            startEdit(ann);
                          }}
                        >
                          <Pencil size={13} color="var(--text-secondary)" />
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-ghost"
                        title="删除注释"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteAnnotation(ann.id);
                        }}
                      >
                        <Trash2 size={13} color="var(--red)" />
                      </button>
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
                          取消
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary"
                          style={{ fontSize: 11, padding: '2px 8px' }}
                          onClick={() => void saveEdit(ann)}
                          disabled={savingEdit || !editBody.trim()}
                        >
                          {savingEdit ? '保存中...' : '保存'}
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
