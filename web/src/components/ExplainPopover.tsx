import { BookmarkPlus, Loader2, PencilLine, Send, Sparkles, Square, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import { api, type ExplainPreset } from '../api';
import { formatStreamStepStatus } from '../helpers';
import { useI18n } from '../i18n';
import type { CodeSelection } from './CodeViewer';
import { ModelSelect } from './ModelSelect';

interface ExplainTurn {
  q: string;
  a: string;
  cached?: boolean;
}

interface ExplainPopoverProps {
  projectId: string;
  selection: CodeSelection;
  anchor: { top: number; left: number };
  annotating?: boolean;
  harnessName?: string;
  model: string;
  onModelChange: (model: string) => void;
  customModels: string[];
  onAddCustomModel: (model: string) => void;
  noteTriggerSeq?: number;
  askTriggerSeq?: number;
  onExpandChange?: (expanded: boolean) => void;
  onAnnotateSelection?: (sel: CodeSelection) => void;
  onPinAnnotation: (payload: {
    filePath: string;
    startLine: number;
    endLine: number;
    codeSnippet: string;
    title: string;
    contentMd: string;
    sourceType?: 'ai_generated' | 'from_qa' | 'user_note';
  }) => Promise<void>;
  onClose: () => void;
}

const PRESETS: Array<{ id: Exclude<ExplainPreset, 'custom'>; label: string }> = [
  { id: 'explain', label: '解释这段' },
  { id: 'why', label: '为什么这样写' },
  { id: 'callers', label: '谁调用它' },
  { id: 'dataflow', label: '数据怎么流动' },
];

export function ExplainPopover({
  projectId,
  selection,
  anchor,
  annotating,
  harnessName = 'agy',
  model,
  onModelChange,
  customModels,
  onAddCustomModel,
  noteTriggerSeq,
  askTriggerSeq,
  onExpandChange,
  onAnnotateSelection,
  onPinAnnotation,
  onClose,
}: ExplainPopoverProps) {
  const { locale, tx } = useI18n();
  const presets: Array<{ id: Exclude<ExplainPreset, 'custom'>; label: string }> = [
    { id: 'explain', label: tx('解释这段', 'Explain') },
    { id: 'why', label: tx('为什么这样写', 'Why this way') },
    { id: 'callers', label: tx('谁调用它', 'Callers') },
    { id: 'dataflow', label: tx('数据怎么流动', 'Data flow') },
  ];
  const [expanded, setExpanded] = useState(false);
  const [mode, setMode] = useState<'explain' | 'note'>('explain');
  const defaultNoteTitle = tx(`L${selection.startLine}-${selection.endLine} 笔记`, `L${selection.startLine}-${selection.endLine} Note`);
  const [noteTitle, setNoteTitle] = useState(defaultNoteTitle);
  const [noteBody, setNoteBody] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  const updateExpanded = (val: boolean) => {
    setExpanded(val);
    onExpandChange?.(val);
  };
  const [turns, setTurns] = useState<ExplainTurn[]>([]);
  const [activeQuestion, setActiveQuestion] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [followUp, setFollowUp] = useState('');
  const [pinnedIdx, setPinnedIdx] = useState<Record<number, boolean>>({});
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const followUpInputRef = useRef<HTMLInputElement | null>(null);

  // Reset popover turns if user selects a different project or different code range while not expanded
  const selKey = `${projectId}:${selection.filePath}:${selection.startLine}-${selection.endLine}`;
  const prevSelKeyRef = useRef(selKey);
  const prevProjectIdRef = useRef(projectId);
  useEffect(() => {
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      abortRef.current?.abort();
    }
    if (prevSelKeyRef.current !== selKey && (!expanded || prevProjectIdRef.current !== projectId)) {
      prevSelKeyRef.current = selKey;
      setTurns([]);
      setError(null);
      setPinnedIdx({});
      setMode('explain');
      setNoteTitle(tx(`L${selection.startLine}-${selection.endLine} 笔记`, `L${selection.startLine}-${selection.endLine} Note`));
      setNoteBody('');
    }
  }, [projectId, selKey, expanded, selection.startLine, selection.endLine]);

  useEffect(() => {
    if (noteTriggerSeq && noteTriggerSeq > 0) {
      setMode('note');
      setNoteTitle(tx(`L${selection.startLine}-${selection.endLine} 笔记`, `L${selection.startLine}-${selection.endLine} Note`));
      setNoteBody('');
      setError(null);
      updateExpanded(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteTriggerSeq]);

  useEffect(() => {
    if (askTriggerSeq && askTriggerSeq > 0) {
      setMode('explain');
      updateExpanded(true);
      window.setTimeout(() => followUpInputRef.current?.focus(), 20);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askTriggerSeq]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && expanded) {
        abortRef.current?.abort();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [expanded, onClose]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [turns, streamingText, expanded]);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const runExplain = async (preset: ExplainPreset, customQuestion?: string) => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    const label =
      preset === 'custom'
        ? customQuestion!.trim()
        : presets.find((p) => p.id === preset)?.label ?? tx('解释这段', 'Explain');

    updateExpanded(true);
    setLoading(true);
    setError(null);
    setActiveQuestion(label);
    setStreamingText('');
    setStatus(tx('正在分析代码上下文...', 'Analyzing code context...'));

    let finalAnswer = '';
    let isCached = false;

    try {
      const historyPayload = turns.slice(-3).map((t) => ({ q: t.q, a: t.a }));
      await api.explainStream(
        projectId,
        {
          filePath: selection.filePath,
          startLine: selection.startLine,
          endLine: selection.endLine,
          preset,
          question: customQuestion,
          model,
          locale,
          history: historyPayload.length ? historyPayload : undefined,
        },
        (ev) => {
          if (abortRef.current !== ac) return;
          if (ev.type === 'step') {
            setStatus(formatStreamStepStatus(ev, harnessName, locale, 'explain'));
          } else if (ev.type === 'delta' && ev.text) {
            setStatus(tx('正在生成解释...', 'Generating explanation...'));
            finalAnswer += ev.text;
            setStreamingText(finalAnswer);
          } else if (ev.type === 'result') {
            if (ev.response) finalAnswer = ev.response;
            if (ev.cached) isCached = true;
          } else if (ev.type === 'error' && ev.message) {
            setError(ev.message);
          }
        },
        ac.signal
      );

      if (abortRef.current === ac && finalAnswer.trim()) {
        setTurns((prev) => [...prev, { q: label, a: finalAnswer, cached: isCached }]);
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError' && abortRef.current === ac) {
        setError((err as Error).message);
      }
    } finally {
      if (abortRef.current === ac) {
        setLoading(false);
        setActiveQuestion(null);
        setStreamingText('');
        setStatus(null);
        abortRef.current = null;
      }
    }
  };

  const handleFollowUpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = followUp.trim();
    if (!q || loading) return;
    setFollowUp('');
    void runExplain('custom', q);
  };

  const handlePin = async (turn: ExplainTurn, idx: number) => {
    await onPinAnnotation({
      filePath: selection.filePath,
      startLine: selection.startLine,
      endLine: selection.endLine,
      codeSnippet: selection.selectedText,
      title: turn.q.slice(0, 42),
      contentMd: turn.a,
      sourceType: 'from_qa',
    });
    setPinnedIdx((prev) => ({ ...prev, [idx]: true }));
  };

  const handleSaveNote = async () => {
    const trimmedBody = noteBody.trim();
    if (!trimmedBody || savingNote) return;
    setSavingNote(true);
    setError(null);
    try {
      await onPinAnnotation({
        filePath: selection.filePath,
        startLine: selection.startLine,
        endLine: selection.endLine,
        codeSnippet: selection.selectedText,
        title: noteTitle.trim() || tx(`L${selection.startLine}-${selection.endLine} 笔记`, `L${selection.startLine}-${selection.endLine} Note`),
        contentMd: trimmedBody,
        sourceType: 'user_note',
      });
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingNote(false);
    }
  };

  if (!expanded) {
    return (
      <div
        className="explain-pill-bar"
        style={{
          top: `${Math.max(8, anchor.top)}px`,
          left: `${Math.max(12, anchor.left)}px`,
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <span style={{ color: 'var(--accent)', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4, paddingLeft: 4 }}>
          <Sparkles size={12} />
          {tx('解释选区', 'Explain')}
        </span>
        {presets.map((p) => (
          <button
            key={p.id}
            type="button"
            className="explain-chip"
            onClick={() => {
              setMode('explain');
              void runExplain(p.id);
            }}
          >
            {p.label}
          </button>
        ))}
        <button
          type="button"
          className="explain-chip"
          onClick={() => {
            setMode('explain');
            updateExpanded(true);
          }}
        >
          {tx('自由提问...', 'Ask...')}
        </button>
        <button
          type="button"
          className="explain-chip"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}
          onClick={() => {
            setMode('note');
            setNoteTitle(tx(`L${selection.startLine}-${selection.endLine} 笔记`, `L${selection.startLine}-${selection.endLine} Note`));
            setNoteBody('');
            setError(null);
            updateExpanded(true);
          }}
        >
          <PencilLine size={11} />
          {tx('写笔记', 'Add note')}
        </button>
        {onAnnotateSelection && (
          <button
            type="button"
            className="explain-chip"
            disabled={annotating}
            onClick={() => onAnnotateSelection(selection)}
          >
            {annotating ? tx('加注中...', 'Annotating...') : tx('生成行内注释', 'Annotate')}
          </button>
        )}
      </div>
    );
  }

  if (mode === 'note') {
    return (
      <div
        className="explain-popover"
        style={{
          top: `${Math.max(8, anchor.top)}px`,
          left: `${Math.max(12, anchor.left)}px`,
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="explain-popover-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <PencilLine size={14} color="var(--green)" />
            <span
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: 11.5,
                color: 'var(--text)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={`${selection.filePath}:${selection.startLine}-${selection.endLine}`}
            >
              {tx('写笔记', 'Note')} · {selection.filePath.split('/').pop()}:L{selection.startLine}-{selection.endLine}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="btn"
              style={{ fontSize: 11, padding: '2px 7px' }}
              onClick={() => setMode('explain')}
            >
              <Sparkles size={11} />
              {tx('切换到 AI 解释', 'Switch to AI Explain')}
            </button>
            <button
              type="button"
              className="btn-ghost"
              title={tx('关闭 (Esc)', 'Close (Esc)')}
              onClick={onClose}
            >
              <X size={14} />
            </button>
          </div>
        </div>
        <div className="explain-popover-body" style={{ gap: 8 }}>
          <input
            className="input"
            style={{ width: '100%', fontSize: 12.5 }}
            placeholder={tx('笔记标题', 'Note title')}
            value={noteTitle}
            onChange={(e) => setNoteTitle(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleSaveNote();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
          />
          <textarea
            autoFocus
            className="textarea"
            style={{ minHeight: 110, fontSize: 12.5 }}
            placeholder={tx(
              '记录你的理解（支持 Markdown，Cmd/Ctrl + Enter 保存）',
              'Write your notes (Markdown supported, Cmd/Ctrl + Enter to save)'
            )}
            value={noteBody}
            onChange={(e) => setNoteBody(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleSaveNote();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
          />
          {error && (
            <div style={{ color: 'var(--red)', fontSize: 12 }}>
              {error}
            </div>
          )}
        </div>
        <div className="explain-popover-footer" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose} disabled={savingNote}>
            {tx('取消', 'Cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={savingNote || !noteBody.trim()}
            onClick={() => void handleSaveNote()}
          >
            {savingNote ? tx('保存中...', 'Saving...') : tx('保存笔记', 'Save note')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="explain-popover"
      style={{
        top: `${Math.max(8, anchor.top)}px`,
        left: `${Math.max(12, anchor.left)}px`,
      }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="explain-popover-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <Sparkles size={14} color="var(--accent)" />
          <span
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: 11.5,
              color: 'var(--text)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={`${selection.filePath}:${selection.startLine}-${selection.endLine}`}
          >
            {selection.filePath.split('/').pop()}:L{selection.startLine}-{selection.endLine}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <ModelSelect
            style={{ fontSize: 11, padding: '2px 5px' }}
            value={model}
            onChange={onModelChange}
            customModels={customModels}
            onAddCustomModel={onAddCustomModel}
            disabled={loading}
          />
          <button
            type="button"
            className="btn-ghost"
            title={tx('关闭 (Esc)', 'Close (Esc)')}
            onClick={() => {
              abortRef.current?.abort();
              onClose();
            }}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="explain-preset-row">
        {presets.map((p) => (
          <button
            key={p.id}
            type="button"
            className="explain-chip"
            disabled={loading}
            onClick={() => void runExplain(p.id)}
          >
            {p.label}
          </button>
        ))}
      </div>

      <div ref={scrollRef} className="explain-popover-body">
        {turns.length === 0 && !loading && !error && (
          <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>
            {tx(
              '点击上方快捷按钮，或在下方输入问题，立即解释 ',
              'Click a quick action above or ask below to explain '
            )}
            <code>L{selection.startLine}-{selection.endLine}</code>
            {tx('。', '.')}
          </div>
        )}

        {turns.map((turn, idx) => (
          <div key={idx} className="explain-turn">
            <div className="explain-turn-q">
              <span>{turn.q}</span>
              {turn.cached && <span className="badge badge-ok">{tx('缓存秒出', 'Cached')}</span>}
            </div>
            <div className="markdown-body" style={{ color: 'var(--text)', fontSize: 12.5 }}>
              <Markdown>{turn.a}</Markdown>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}>
              <button
                type="button"
                className="btn"
                style={{ fontSize: 11, padding: '2px 8px' }}
                disabled={!!pinnedIdx[idx]}
                onClick={() => void handlePin(turn, idx)}
              >
                <BookmarkPlus size={12} />
                {pinnedIdx[idx] ? tx('已固定到行内注释', 'Pinned') : tx('固定为行内注释', 'Pin as annotation')}
              </button>
            </div>
          </div>
        ))}

        {loading && (
          <div className="explain-turn" style={{ borderColor: 'var(--accent)' }}>
            <div className="explain-turn-q">
              <span>{activeQuestion}</span>
              <span style={{ color: 'var(--accent)', fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <Loader2 size={12} className="spin" />
                {status}
              </span>
            </div>
            {streamingText && (
              <div className="markdown-body" style={{ color: 'var(--text)', fontSize: 12.5 }}>
                <Markdown>{streamingText}</Markdown>
              </div>
            )}
          </div>
        )}

        {error && (
          <div style={{ color: 'var(--red)', fontSize: 12, padding: '4px 0' }}>
            {error}
          </div>
        )}
      </div>

      <form className="explain-popover-footer" onSubmit={handleFollowUpSubmit}>
        <input
          ref={followUpInputRef}
          className="input"
          style={{ flex: 1, minWidth: 0, fontSize: 12 }}
          placeholder={tx('继续追问这段代码...', 'Follow up about this snippet...')}
          value={followUp}
          onChange={(e) => setFollowUp(e.target.value)}
        />
        {loading ? (
          <button
            type="button"
            className="btn"
            style={{ padding: '4px 8px' }}
            onClick={() => abortRef.current?.abort()}
          >
            <Square size={12} />
            {tx('停止', 'Stop')}
          </button>
        ) : (
          <button
            type="submit"
            className="btn btn-primary"
            style={{ padding: '4px 10px' }}
            disabled={!followUp.trim()}
          >
            <Send size={12} />
          </button>
        )}
      </form>
    </div>
  );
}
