import { BookmarkPlus, Loader2, Send, Sparkles, Square, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import { api, type ExplainPreset } from '../api';
import type { CodeSelection } from './CodeViewer';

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
  onExpandChange?: (expanded: boolean) => void;
  onAnnotateSelection?: (sel: CodeSelection) => void;
  onPinAnnotation: (payload: {
    filePath: string;
    startLine: number;
    endLine: number;
    codeSnippet: string;
    title: string;
    contentMd: string;
  }) => Promise<void>;
  onClose: () => void;
}

const PRESETS: Array<{ id: Exclude<ExplainPreset, 'custom'>; label: string }> = [
  { id: 'explain', label: '解释这段' },
  { id: 'why', label: '为什么这样写' },
  { id: 'callers', label: '谁调用它' },
  { id: 'dataflow', label: '数据怎么流动' },
];

const EXPLAIN_MODELS = [
  { id: 'gemini-4-hydrogen-low', label: 'Hydrogen Low (快)' },
  { id: 'gemini-4-hydrogen-medium', label: 'Hydrogen Medium' },
  { id: 'gemini-4-hydrogen-high', label: 'Hydrogen High' },
  { id: 'gemini-4-neon-high', label: 'Neon High' },
];

export function ExplainPopover({
  projectId,
  selection,
  anchor,
  annotating,
  onExpandChange,
  onAnnotateSelection,
  onPinAnnotation,
  onClose,
}: ExplainPopoverProps) {
  const [expanded, setExpanded] = useState(false);

  const updateExpanded = (val: boolean) => {
    setExpanded(val);
    onExpandChange?.(val);
  };
  const [model, setModel] = useState('gemini-4-hydrogen-low');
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

  // Reset popover turns if user selects a completely different code range while not expanded
  const selKey = `${selection.filePath}:${selection.startLine}-${selection.endLine}`;
  const prevSelKeyRef = useRef(selKey);
  useEffect(() => {
    if (prevSelKeyRef.current !== selKey && !expanded) {
      prevSelKeyRef.current = selKey;
      setTurns([]);
      setError(null);
      setPinnedIdx({});
    }
  }, [selKey, expanded]);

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
        : PRESETS.find((p) => p.id === preset)?.label ?? '解释这段';

    updateExpanded(true);
    setLoading(true);
    setError(null);
    setActiveQuestion(label);
    setStreamingText('');
    setStatus('正在分析代码上下文...');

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
          history: historyPayload.length ? historyPayload : undefined,
        },
        (ev) => {
          if (ev.type === 'step') {
            setStatus(`agy 核实仓库中：${ev.stepType ?? 'step'}`);
          } else if (ev.type === 'delta' && ev.text) {
            setStatus('正在生成解释...');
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

      if (finalAnswer.trim()) {
        setTurns((prev) => [...prev, { q: label, a: finalAnswer, cached: isCached }]);
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError((err as Error).message);
      }
    } finally {
      setLoading(false);
      setActiveQuestion(null);
      setStreamingText('');
      setStatus(null);
      abortRef.current = null;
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
    });
    setPinnedIdx((prev) => ({ ...prev, [idx]: true }));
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
          解释选区
        </span>
        {PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className="explain-chip"
            onClick={() => void runExplain(p.id)}
          >
            {p.label}
          </button>
        ))}
        <button
          type="button"
          className="explain-chip"
          onClick={() => updateExpanded(true)}
        >
          自由提问...
        </button>
        {onAnnotateSelection && (
          <button
            type="button"
            className="explain-chip"
            disabled={annotating}
            onClick={() => onAnnotateSelection(selection)}
          >
            {annotating ? '加注中...' : '生成行内注释'}
          </button>
        )}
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
          <select
            className="select"
            style={{ fontSize: 11, padding: '2px 5px' }}
            value={model}
            onChange={(e) => setModel(e.target.value)}
            disabled={loading}
          >
            {EXPLAIN_MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn-ghost"
            title="关闭 (Esc)"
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
        {PRESETS.map((p) => (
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
            点击上方快捷按钮，或在下方输入问题，立即解释 <code>L{selection.startLine}-{selection.endLine}</code>。
          </div>
        )}

        {turns.map((turn, idx) => (
          <div key={idx} className="explain-turn">
            <div className="explain-turn-q">
              <span>{turn.q}</span>
              {turn.cached && <span className="badge badge-ok">缓存秒出</span>}
            </div>
            <div className="markdown-body" style={{ color: '#d0d7de', fontSize: 12.5 }}>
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
                {pinnedIdx[idx] ? '已固定到行内注释' : '固定为行内注释'}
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
              <div className="markdown-body" style={{ color: '#d0d7de', fontSize: 12.5 }}>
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
          className="input"
          style={{ flex: 1, minWidth: 0, fontSize: 12 }}
          placeholder="继续追问这段代码..."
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
            停止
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
