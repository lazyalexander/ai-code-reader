import {
  CheckCircle2,
  Circle,
  Compass,
  HelpCircle,
  Loader2,
  PlayCircle,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { FileGuide, FileGuideItem, GuideMode, StepStatus } from '../types';

interface FileGuidePanelProps {
  activeFile: string | null;
  guides: FileGuide[];
  suggestedEntries: string[];
  computing: boolean;
  computingTopic: boolean;
  topicStatus: string | null;
  enriching: boolean;
  onComputeGuide: (opts: {
    mode: GuideMode;
    entryFile?: string;
    scopePrefix?: string;
    refresh?: boolean;
  }) => void;
  onComputeTopicGuide: (opts: {
    topic: string;
    mode: GuideMode;
    scopePrefix?: string;
  }) => void;
  onEnrichGuide: (guideId: string) => void;
  onCreateDiagram?: (guideId: string) => void;
  onSelectItem: (item: FileGuideItem, line?: number) => void;
  onToggleStatus: (itemId: string, nextStatus: StepStatus) => void;
}

const NEXT_STATUS: Record<StepStatus, StepStatus> = {
  unread: 'reading',
  reading: 'done',
  done: 'question',
  question: 'unread',
};

function StatusIcon({ status }: { status: StepStatus }) {
  switch (status) {
    case 'done':
      return <CheckCircle2 size={15} color="var(--green)" />;
    case 'reading':
      return <PlayCircle size={15} color="var(--accent)" />;
    case 'question':
      return <HelpCircle size={15} color="var(--amber)" />;
    default:
      return <Circle size={15} color="var(--text-muted)" />;
  }
}

export function FileGuidePanel({
  activeFile,
  guides,
  suggestedEntries,
  computing,
  computingTopic,
  topicStatus,
  enriching,
  onComputeGuide,
  onComputeTopicGuide,
  onEnrichGuide,
  onCreateDiagram,
  onSelectItem,
  onToggleStatus,
}: FileGuidePanelProps) {
  const [mode, setMode] = useState<GuideMode>('top_down');
  const [subMode, setSubMode] = useState<'topic' | 'ast'>('topic');
  const [topic, setTopic] = useState('');
  const [entryFile, setEntryFile] = useState('');
  const [scopePrefix, setScopePrefix] = useState('');
  const [selectedGuideId, setSelectedGuideId] = useState('');

  // Auto-select latest guide when guides list receives a new top item
  const latestGuideId = guides[0]?.id ?? '';
  useEffect(() => {
    if (latestGuideId) setSelectedGuideId(latestGuideId);
  }, [latestGuideId]);

  const activeGuide = guides.find((g) => g.id === selectedGuideId) ?? guides[0] ?? null;
  const doneCount = activeGuide
    ? activeGuide.items.filter((it) => it.status === 'done').length
    : 0;

  const handleCompute = (refresh = false) => {
    onComputeGuide({
      mode,
      entryFile: entryFile.trim() || undefined,
      scopePrefix: scopePrefix.trim() || undefined,
      refresh,
    });
  };

  const handleTopicSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!topic.trim() || computingTopic) return;
    onComputeTopicGuide({
      topic: topic.trim(),
      mode,
      scopePrefix: scopePrefix.trim() || undefined,
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {/* Direction toggle */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
        <button
          type="button"
          className={`btn ${mode === 'top_down' ? 'btn-primary' : ''}`}
          style={{ justifyContent: 'center', fontSize: 12 }}
          onClick={() => setMode('top_down')}
        >
          自顶向下 (默认)
        </button>
        <button
          type="button"
          className={`btn ${mode === 'bottom_up' ? 'btn-primary' : ''}`}
          style={{ justifyContent: 'center', fontSize: 12 }}
          onClick={() => setMode('bottom_up')}
        >
          自底向上
        </button>
      </div>

      {/* Topic vs AST switch */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, background: 'var(--bg)', padding: 3, borderRadius: 6, border: '1px solid var(--border)' }}>
        <button
          type="button"
          className={`btn ${subMode === 'topic' ? 'btn-primary' : 'btn-ghost'}`}
          style={{ justifyContent: 'center', fontSize: 11.5, padding: '4px 6px' }}
          onClick={() => setSubMode('topic')}
        >
          横切专题 (agy)
        </button>
        <button
          type="button"
          className={`btn ${subMode === 'ast' ? 'btn-primary' : 'btn-ghost'}`}
          style={{ justifyContent: 'center', fontSize: 11.5, padding: '4px 6px' }}
          onClick={() => setSubMode('ast')}
        >
          依赖图排序 (AST)
        </button>
      </div>

      {subMode === 'topic' ? (
        <form onSubmit={handleTopicSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <textarea
            className="textarea"
            style={{ minHeight: 52 }}
            placeholder="输入想聚焦的横切专题，如：KV Cache 分配与 Prefix Caching、或 Chunked Prefill 调度链路"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
          />
          <input
            className="input"
            style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
            placeholder="限定目录前缀（可选，如 vllm/v1）"
            value={scopePrefix}
            onChange={(e) => setScopePrefix(e.target.value)}
          />
          <button
            type="submit"
            className="btn btn-primary"
            style={{ justifyContent: 'center' }}
            disabled={computingTopic || !topic.trim()}
          >
            {computingTopic ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
            {computingTopic ? (topicStatus || 'agy 调研专题中...') : '按专题生成文件路线'}
          </button>
        </form>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', gap: 4 }}>
            <input
              className="input"
              list="guide-entry-suggestions"
              style={{ flex: 1, minWidth: 0, fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
              placeholder="起点文件（如 vllm/entrypoints/llm.py）"
              value={entryFile}
              onChange={(e) => setEntryFile(e.target.value)}
            />
            {activeFile?.endsWith('.py') && (
              <button
                type="button"
                className="btn"
                style={{ fontSize: 11, padding: '4px 7px' }}
                title="填入当前打开的文件作为起点"
                onClick={() => setEntryFile(activeFile)}
              >
                当前
              </button>
            )}
          </div>
          <datalist id="guide-entry-suggestions">
            {suggestedEntries.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>

          <input
            className="input"
            style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
            placeholder="限定目录前缀（可选，如 vllm/v1）"
            value={scopePrefix}
            onChange={(e) => setScopePrefix(e.target.value)}
          />

          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="btn btn-primary"
              style={{ flex: 1, justifyContent: 'center' }}
              disabled={computing}
              onClick={() => handleCompute(false)}
            >
              {computing ? <Loader2 size={14} className="spin" /> : <Compass size={14} />}
              {computing ? '分析依赖图中...' : '计算推荐阅读顺序'}
            </button>
            <button
              type="button"
              className="btn"
              disabled={computing}
              title="强制重新扫描仓库 AST 依赖图"
              onClick={() => handleCompute(true)}
            >
              <RefreshCw size={13} />
            </button>
          </div>
        </div>
      )}

      {/* Saved Guide Selector & AI Enrich */}
      {guides.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <select
            className="select"
            value={activeGuide?.id ?? ''}
            onChange={(e) => setSelectedGuideId(e.target.value)}
          >
            {guides.map((g) => (
              <option key={g.id} value={g.id}>
                {g.title} ({g.items.length} 文件)
              </option>
            ))}
          </select>

          {activeGuide && (
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="btn"
                style={{ flex: 1, justifyContent: 'center', fontSize: 11.5 }}
                disabled={enriching}
                onClick={() => onEnrichGuide(activeGuide.id)}
              >
                {enriching ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}
                {enriching ? '补导读中...' : '补充导读'}
              </button>
              {onCreateDiagram && (
                <button
                  type="button"
                  className="btn"
                  style={{ fontSize: 11.5 }}
                  title="把当前文件路线生成可点击 Mermaid 依赖图"
                  onClick={() => onCreateDiagram(activeGuide.id)}
                >
                  生成依赖图
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Guide Items */}
      {activeGuide ? (
        <div>
          <div
            style={{
              padding: '6px 8px',
              borderRadius: 6,
              background: 'var(--bg)',
              border: '1px solid var(--border)',
              marginBottom: 8,
              fontSize: 11.5,
              color: 'var(--text-muted)',
            }}
          >
            <div>
              Python 文件 {activeGuide.stats.totalPyFiles} 个 · 引用边 {activeGuide.stats.edgeCount} 条
            </div>
            <div style={{ color: 'var(--accent)', marginTop: 2 }}>
              进度：{doneCount} / {activeGuide.items.length} 已读
            </div>
            <div className="progress-track">
              <div
                className="progress-fill"
                style={{
                  width: `${activeGuide.items.length ? Math.round((doneCount / activeGuide.items.length) * 100) : 0}%`,
                }}
              />
            </div>
          </div>

          {activeGuide.items.map((item) => {
            const isActive = item.filePath === activeFile;
            return (
              <div
                key={item.id}
                className={`step-card ${isActive ? 'active' : ''}`}
                onClick={() => onSelectItem(item)}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                  <button
                    type="button"
                    className="btn-ghost"
                    style={{ marginTop: 1 }}
                    title={`状态：${item.status}，点击切换`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleStatus(item.id, NEXT_STATUS[item.status]);
                    }}
                  >
                    <StatusIcon status={item.status} />
                  </button>

                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                        marginBottom: 3,
                      }}
                    >
                      <span style={{ fontWeight: 600, fontSize: 12 }}>
                        #{item.orderIndex} · L{item.layer}
                      </span>
                      <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        被引用 {item.inDegree} · {item.lineCount} 行
                      </span>
                    </div>

                    <div
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: 11,
                        color: 'var(--accent)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        marginBottom: 4,
                      }}
                      title={item.filePath}
                    >
                      {item.filePath}
                    </div>

                    {item.aiReason ? (
                      <div
                        style={{
                          fontSize: 12,
                          color: 'var(--text)',
                          background: 'rgba(88, 166, 255, 0.08)',
                          borderLeft: '2px solid var(--accent)',
                          padding: '4px 6px',
                          borderRadius: 4,
                          marginBottom: 5,
                          lineHeight: 1.45,
                        }}
                      >
                        {item.aiReason}
                      </div>
                    ) : (
                      <div style={{ color: 'var(--text-muted)', fontSize: 11.5, marginBottom: 4 }}>
                        {item.reason}
                      </div>
                    )}

                    {item.symbols.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {item.symbols.slice(0, 6).map((sym) => (
                          <button
                            key={`${sym.name}:${sym.line}`}
                            type="button"
                            className="explain-chip"
                            style={{ fontSize: 10.5, padding: '1px 5px', fontFamily: 'var(--font-mono)' }}
                            title={`跳转到 ${item.filePath}:${sym.line}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectItem(item, sym.line);
                            }}
                          >
                            {sym.name}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: '6px 2px' }}>
          点击「计算推荐阅读顺序」，直接用 Python AST 依赖图算出文件顺序（首次扫描大型仓库约需数秒，之后会缓存秒出）。
        </div>
      )}
    </div>
  );
}
