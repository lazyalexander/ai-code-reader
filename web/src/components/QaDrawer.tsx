import { BookmarkPlus, Loader2, Send, Square, Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import Markdown from 'react-markdown';
import type { Annotation, QaMessage } from '../types';
import type { CodeSelection } from './CodeViewer';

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
  qaMessages: QaMessage[];
  fileAnnotations: Annotation[];
  streamingText: string;
  streamingStatus: string | null;
  asking: boolean;
  onAsk: (question: string) => void;
  onCancelAsk: () => void;
  onPromoteQaToAnnotation: (qa: QaMessage) => void;
  onJumpToLine: (line: number) => void;
  onDeleteAnnotation: (id: string) => void;
}

const MODELS = [
  { id: 'gemini-4-hydrogen-low', label: 'Gemini Hydrogen (Low · 快)' },
  { id: 'gemini-4-hydrogen-medium', label: 'Gemini Hydrogen (Medium)' },
  { id: 'gemini-4-hydrogen-high', label: 'Gemini Hydrogen (High)' },
  { id: 'gemini-4-neon-high', label: 'Gemini Neon (High · 强推理)' },
  { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' },
];

export function QaDrawer({
  activeTab,
  onTabChange,
  diagramCount,
  diagramSlot,
  activeFile,
  selection,
  model,
  onModelChange,
  qaMessages,
  fileAnnotations,
  streamingText,
  streamingStatus,
  asking,
  onAsk,
  onCancelAsk,
  onPromoteQaToAnnotation,
  onJumpToLine,
  onDeleteAnnotation,
}: QaDrawerProps) {
  const [question, setQuestion] = useState('');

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
                    <Markdown>{streamingText}</Markdown>
                  </div>
                )}
              </div>
            )}

            {qaMessages.length === 0 && !asking && (
              <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: 6 }}>
                选中一段代码或直接提问，<code>agy</code> 会带着当前文件与选区上下文回答，并可一键沉淀为行内虚拟注释。
              </div>
            )}

            {qaMessages.map((qa) => (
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
                  <div
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: 11,
                      color: 'var(--accent)',
                      marginBottom: 6,
                    }}
                  >
                    上下文：{qa.filePath}
                    {qa.startLine ? `:${qa.startLine}-${qa.endLine ?? qa.startLine}` : ''}
                  </div>
                )}
                <div className="markdown-body" style={{ color: '#c9d1d9' }}>
                  <Markdown>{qa.answerMd}</Markdown>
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
              <select
                className="select"
                style={{ fontSize: 11, padding: '3px 6px' }}
                value={model}
                onChange={(e) => onModelChange(e.target.value)}
              >
                {MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            <textarea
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
              当前文件暂无虚拟注释。在代码区框选几行并点击“生成行内注释”即可添加。
            </div>
          ) : (
            fileAnnotations.map((ann) => (
              <div
                key={ann.id}
                className="step-card"
                onClick={() => onJumpToLine(ann.startLine)}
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
                  <span style={{ fontWeight: 600 }}>{ann.title}</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--accent)' }}>
                      L{ann.startLine}-{ann.endLine}
                    </span>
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
                <div className="markdown-body" style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                  <Markdown>{ann.contentMd}</Markdown>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
