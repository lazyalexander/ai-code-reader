import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Compass,
  Download,
  HelpCircle,
  Loader2,
  MessageSquarePlus,
  PlayCircle,
  Plus,
  RefreshCw,
  Sparkles,
  Square,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import type {
  FileGuide,
  FileGuideItem,
  GuideMode,
  PlanStep,
  ReadingPlan,
  StepStatus,
} from '../types';
import { VersionBar } from './CommitBadge';

export interface AskQuestionPayload {
  routeTitle: string;
  filePath: string;
  symbolName?: string | null;
  startLine?: number | null;
  endLine?: number | null;
  reason: string;
}

interface CurriculumPanelProps {
  activeFile: string | null;
  plans: ReadingPlan[];
  guides: FileGuide[];
  activeRouteKey: string;
  onActiveRouteKeyChange: (key: string) => void;
  activeStepId: string | null;
  suggestedEntries: string[];
  harnessName?: string;
  generatingPlan: boolean;
  planStatus: string | null;
  planStreamText: string;
  onCancelPlan: () => void;
  computingGuide: boolean;
  computingTopic: boolean;
  topicStatus: string | null;
  enrichingGuide: boolean;
  onGeneratePlan: (topicPrompt: string) => void;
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
  onCreateDiagram: (guideId: string) => void;
  onExportPlan: (plan: ReadingPlan) => void;
  onSelectPlanStep: (step: PlanStep) => void;
  onTogglePlanStepStatus: (stepId: string, nextStatus: StepStatus) => void;
  onSelectGuideItem: (item: FileGuideItem, line?: number) => void;
  onToggleGuideItemStatus: (itemId: string, nextStatus: StepStatus) => void;
  onAskAboutQuestion: (payload: AskQuestionPayload) => void;
  onViewAtCommit?: (commit: string) => void;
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

export function CurriculumPanel({
  activeFile,
  plans,
  guides,
  activeRouteKey,
  onActiveRouteKeyChange,
  activeStepId,
  suggestedEntries,
  harnessName = 'agy',
  generatingPlan,
  planStatus,
  planStreamText,
  onCancelPlan,
  computingGuide,
  computingTopic,
  topicStatus,
  enrichingGuide,
  onGeneratePlan,
  onComputeGuide,
  onComputeTopicGuide,
  onEnrichGuide,
  onCreateDiagram,
  onExportPlan,
  onSelectPlanStep,
  onTogglePlanStepStatus,
  onSelectGuideItem,
  onToggleGuideItemStatus,
  onAskAboutQuestion,
  onViewAtCommit,
}: CurriculumPanelProps) {
  const { tx } = useI18n();
  const totalRoutes = plans.length + guides.length;
  const [creatorOpen, setCreatorOpen] = useState(totalRoutes === 0);
  const [createMode, setCreateMode] = useState<'plan' | 'topic' | 'ast'>('plan');
  const [guideMode, setGuideMode] = useState<GuideMode>('top_down');
  const [planTopic, setPlanTopic] = useState('');
  const [guideTopic, setGuideTopic] = useState('');
  const [entryFile, setEntryFile] = useState('');
  const [scopePrefix, setScopePrefix] = useState('');
  const [showPlanOutput, setShowPlanOutput] = useState(true);
  const planOutputRef = useRef<HTMLPreElement | null>(null);
  const prevTopPlanIdRef = useRef<string | null>(plans[0]?.id ?? null);

  useEffect(() => {
    if (totalRoutes === 0) setCreatorOpen(true);
  }, [totalRoutes]);

  useEffect(() => {
    const nextTopId = plans[0]?.id ?? null;
    if (nextTopId && nextTopId !== prevTopPlanIdRef.current) {
      setPlanTopic('');
    }
    prevTopPlanIdRef.current = nextTopId;
  }, [plans]);

  useEffect(() => {
    if (showPlanOutput && planOutputRef.current) {
      planOutputRef.current.scrollTop = planOutputRef.current.scrollHeight;
    }
  }, [planStreamText, showPlanOutput]);

  const activePlan = activeRouteKey.startsWith('plan:')
    ? plans.find((p) => p.id === activeRouteKey.slice(5)) ?? null
    : null;
  const activeGuide = activeRouteKey.startsWith('guide:')
    ? guides.find((g) => g.id === activeRouteKey.slice(6)) ?? null
    : null;

  const fallbackPlan = !activePlan && !activeGuide ? plans[0] ?? null : null;
  const fallbackGuide = !activePlan && !activeGuide && !fallbackPlan ? guides[0] ?? null : null;
  const resolvedPlan = activePlan ?? fallbackPlan;
  const resolvedGuide = activeGuide ?? fallbackGuide;
  const selectValue = resolvedPlan
    ? `plan:${resolvedPlan.id}`
    : resolvedGuide
    ? `guide:${resolvedGuide.id}`
    : '';

  const doneCount = resolvedPlan
    ? resolvedPlan.steps.filter((s) => s.status === 'done').length
    : resolvedGuide
    ? resolvedGuide.items.filter((it) => it.status === 'done').length
    : 0;
  const totalCount = resolvedPlan
    ? resolvedPlan.steps.length
    : resolvedGuide
    ? resolvedGuide.items.length
    : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {/* Collapsible Route Creator */}
      <div
        style={{
          border: '1px solid var(--border)',
          borderRadius: 8,
          background: 'rgba(255, 255, 255, 0.02)',
          overflow: 'hidden',
        }}
      >
        <button
          type="button"
          className="btn-ghost"
          style={{
            width: '100%',
            justifyContent: 'space-between',
            padding: '7px 10px',
            borderRadius: 0,
            fontSize: 12,
            fontWeight: 600,
            color: 'var(--text)',
          }}
          onClick={() => setCreatorOpen((v) => !v)}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Plus size={13} color="var(--accent)" />
            {tx('新建阅读路线', 'New Reading Route')}
          </span>
          {creatorOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>

        {creatorOpen && (
          <div style={{ padding: '4px 8px 9px', borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 7 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 3, background: 'var(--bg)', padding: 3, borderRadius: 6, border: '1px solid var(--border)' }}>
              <button
                type="button"
                className={`btn ${createMode === 'plan' ? 'btn-primary' : 'btn-ghost'}`}
                style={{ justifyContent: 'center', fontSize: 11, padding: '4px 3px' }}
                onClick={() => setCreateMode('plan')}
              >
                {tx('AI 步骤精读', 'AI Step Plan')}
              </button>
              <button
                type="button"
                className={`btn ${createMode === 'topic' ? 'btn-primary' : 'btn-ghost'}`}
                style={{ justifyContent: 'center', fontSize: 11, padding: '4px 3px' }}
                onClick={() => setCreateMode('topic')}
              >
                {tx('AI 横切专题', 'Topic Guide')}
              </button>
              <button
                type="button"
                className={`btn ${createMode === 'ast' ? 'btn-primary' : 'btn-ghost'}`}
                style={{ justifyContent: 'center', fontSize: 11, padding: '4px 3px' }}
                onClick={() => setCreateMode('ast')}
              >
                {tx('AST 依赖排序', 'AST Order')}
              </button>
            </div>

            {createMode === 'plan' ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const trimmed = planTopic.trim();
                  if (!trimmed || generatingPlan) return;
                  onGeneratePlan(trimmed);
                }}
                style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
              >
                <textarea
                  className="textarea"
                  style={{ minHeight: 54, fontSize: 12 }}
                  placeholder={tx(
                    '输入精读主题（精确到函数/行号），如：梳理核心请求处理主干与状态流转链路',
                    'Describe what to trace (down to functions/lines), e.g., Trace core request handling & state flow'
                  )}
                  value={planTopic}
                  onChange={(e) => setPlanTopic(e.target.value)}
                />
                <button
                  className="btn btn-primary"
                  style={{ justifyContent: 'center', fontSize: 12 }}
                  type="submit"
                  disabled={generatingPlan || !planTopic.trim()}
                >
                  {generatingPlan ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}
                  {generatingPlan
                    ? tx(`${harnessName} 正在生成精读序列...`, `${harnessName} generating reading plan...`)
                    : tx(`生成 AI 步骤精读 (${harnessName} + MCP)`, `Generate AI Plan (${harnessName} + MCP)`)}
                </button>
              </form>
            ) : (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
                  <button
                    type="button"
                    className={`btn ${guideMode === 'top_down' ? 'btn-primary' : ''}`}
                    style={{ justifyContent: 'center', fontSize: 11.5, padding: '4px 6px' }}
                    onClick={() => setGuideMode('top_down')}
                  >
                    {tx('自顶向下 (默认)', 'Top-Down (Default)')}
                  </button>
                  <button
                    type="button"
                    className={`btn ${guideMode === 'bottom_up' ? 'btn-primary' : ''}`}
                    style={{ justifyContent: 'center', fontSize: 11.5, padding: '4px 6px' }}
                    onClick={() => setGuideMode('bottom_up')}
                  >
                    {tx('自底向上', 'Bottom-Up')}
                  </button>
                </div>

                {createMode === 'topic' ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!guideTopic.trim() || computingTopic) return;
                      onComputeTopicGuide({
                        topic: guideTopic.trim(),
                        mode: guideMode,
                        scopePrefix: scopePrefix.trim() || undefined,
                      });
                    }}
                    style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
                  >
                    <textarea
                      className="textarea"
                      style={{ minHeight: 50, fontSize: 12 }}
                      placeholder={tx(
                        '输入横切专题，如：核心调度、缓存与生命周期链路',
                        'Enter a cross-cutting topic, e.g., Core scheduling, caching & lifecycle'
                      )}
                      value={guideTopic}
                      onChange={(e) => setGuideTopic(e.target.value)}
                    />
                    <input
                      className="input"
                      style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
                      placeholder={tx('限定目录前缀（可选，如 src/core）', 'Optional folder prefix (e.g., src/core)')}
                      value={scopePrefix}
                      onChange={(e) => setScopePrefix(e.target.value)}
                    />
                    <button
                      type="submit"
                      className="btn btn-primary"
                      style={{ justifyContent: 'center', fontSize: 12 }}
                      disabled={computingTopic || !guideTopic.trim()}
                    >
                      {computingTopic ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}
                      {computingTopic
                        ? topicStatus || tx(`${harnessName} 调研专题中...`, `${harnessName} researching topic...`)
                        : tx('按专题生成文件路线', 'Generate Topic File Guide')}
                    </button>
                  </form>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <input
                        className="input"
                        list="curriculum-entry-suggestions"
                        style={{ flex: 1, minWidth: 0, fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
                        placeholder={tx('起点文件（如 src/main.py）', 'Entry file (e.g., src/main.py)')}
                        value={entryFile}
                        onChange={(e) => setEntryFile(e.target.value)}
                      />
                      {activeFile?.endsWith('.py') && (
                        <button
                          type="button"
                          className="btn"
                          style={{ fontSize: 11, padding: '4px 7px' }}
                          title={tx('填入当前打开的文件作为起点', 'Use active file as entry')}
                          onClick={() => setEntryFile(activeFile)}
                        >
                          {tx('当前', 'Current')}
                        </button>
                      )}
                    </div>
                    <datalist id="curriculum-entry-suggestions">
                      {suggestedEntries.map((s) => (
                        <option key={s} value={s} />
                      ))}
                    </datalist>
                    <input
                      className="input"
                      style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
                      placeholder={tx('限定目录前缀（可选，如 src/core）', 'Optional folder prefix (e.g., src/core)')}
                      value={scopePrefix}
                      onChange={(e) => setScopePrefix(e.target.value)}
                    />
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        style={{ flex: 1, justifyContent: 'center', fontSize: 12 }}
                        disabled={computingGuide}
                        onClick={() =>
                          onComputeGuide({
                            mode: guideMode,
                            entryFile: entryFile.trim() || undefined,
                            scopePrefix: scopePrefix.trim() || undefined,
                            refresh: false,
                          })
                        }
                      >
                        {computingGuide ? <Loader2 size={13} className="spin" /> : <Compass size={13} />}
                        {computingGuide
                          ? tx('分析依赖图中...', 'Analyzing AST graph...')
                          : tx('计算推荐阅读顺序', 'Compute Reading Order')}
                      </button>
                      <button
                        type="button"
                        className="btn"
                        disabled={computingGuide}
                        title={tx('强制重新扫描仓库 AST 依赖图', 'Re-scan AST dependency graph')}
                        onClick={() =>
                          onComputeGuide({
                            mode: guideMode,
                            entryFile: entryFile.trim() || undefined,
                            scopePrefix: scopePrefix.trim() || undefined,
                            refresh: true,
                          })
                        }
                      >
                        <RefreshCw size={13} />
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Isolated Plan Generation Progress Card */}
      {generatingPlan && (
        <div
          style={{
            padding: '8px 10px',
            borderRadius: 8,
            background: 'rgba(96, 165, 250, 0.08)',
            border: '1px solid rgba(96, 165, 250, 0.35)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 12,
                color: 'var(--accent)',
                minWidth: 0,
              }}
            >
              <Loader2 size={13} className="spin" style={{ flexShrink: 0 }} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {planStatus || tx(`${harnessName} 正在扫描生成精读序列...`, `${harnessName} generating reading plan...`)}
              </span>
            </span>
            <button
              type="button"
              className="btn"
              style={{ fontSize: 11, padding: '2px 7px', flexShrink: 0 }}
              onClick={onCancelPlan}
            >
              <Square size={11} />
              {tx('停止', 'Stop')}
            </button>
          </div>
          {planStreamText && (
            <div>
              <button
                type="button"
                className="btn-ghost"
                style={{ fontSize: 11, padding: '1px 4px', gap: 3 }}
                onClick={() => setShowPlanOutput((v) => !v)}
              >
                {showPlanOutput ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                {tx(`${harnessName} 输出`, `${harnessName} output`)}
              </button>
              {showPlanOutput && (
                <pre
                  ref={planOutputRef}
                  style={{
                    margin: '4px 0 0',
                    padding: '6px 8px',
                    borderRadius: 6,
                    background: 'rgba(9, 12, 18, 0.85)',
                    border: '1px solid var(--border)',
                    fontFamily: 'var(--font-mono)',
                    fontSize: 11,
                    lineHeight: '1.45',
                    color: 'var(--text-secondary)',
                    maxHeight: 116,
                    overflowY: 'auto',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}
                >
                  {planStreamText}
                </pre>
              )}
            </div>
          )}
        </div>
      )}

      {/* Unified Saved Route Selector */}
      {totalRoutes > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <select
              className="select"
              style={{ flex: 1, minWidth: 0, fontSize: 12 }}
              value={selectValue}
              onChange={(e) => onActiveRouteKeyChange(e.target.value)}
            >
              {plans.length > 0 && (
                <optgroup label={tx('AI 步骤精读', 'AI Step Plans')}>
                  {plans.map((p) => {
                    const d = p.steps.filter((s) => s.status === 'done').length;
                    return (
                      <option key={`plan:${p.id}`} value={`plan:${p.id}`}>
                        {tx('[步骤精读]', '[Plan]')} {p.title} ({d}/{p.steps.length})
                      </option>
                    );
                  })}
                </optgroup>
              )}
              {guides.length > 0 && (
                <optgroup label={tx('文件阅读路线', 'File Reading Guides')}>
                  {guides.map((g) => {
                    const d = g.items.filter((it) => it.status === 'done').length;
                    return (
                      <option key={`guide:${g.id}`} value={`guide:${g.id}`}>
                        {tx('[文件路线]', '[Guide]')} {g.title} ({d}/{g.items.length})
                      </option>
                    );
                  })}
                </optgroup>
              )}
            </select>

            {resolvedPlan && (
              <button
                className="btn"
                type="button"
                title={tx('导出 Markdown 导读笔记', 'Export Markdown reading guide')}
                onClick={() => onExportPlan(resolvedPlan)}
              >
                <Download size={14} />
              </button>
            )}
          </div>

          {resolvedPlan && (
            <VersionBar
              item={resolvedPlan}
              onRegenerate={generatingPlan ? undefined : () => onGeneratePlan(resolvedPlan.topic)}
              onViewAtCommit={onViewAtCommit}
            />
          )}
          {resolvedGuide && (
            <VersionBar
              item={resolvedGuide}
              onRegenerate={
                computingGuide || resolvedGuide.title.startsWith('专题') || resolvedGuide.title.startsWith('Topic')
                  ? undefined
                  : () =>
                      onComputeGuide({
                        mode: resolvedGuide.mode,
                        entryFile: resolvedGuide.entryFile ?? undefined,
                        scopePrefix: resolvedGuide.scopePrefix ?? undefined,
                        refresh: false,
                      })
              }
              onViewAtCommit={onViewAtCommit}
            />
          )}

          {resolvedGuide && (
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="btn"
                style={{ flex: 1, justifyContent: 'center', fontSize: 11.5 }}
                disabled={enrichingGuide}
                onClick={() => onEnrichGuide(resolvedGuide.id)}
              >
                {enrichingGuide ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}
                {enrichingGuide ? tx('补导读中...', 'Enriching...') : tx('补充导读', 'Enrich Guide')}
              </button>
              <button
                type="button"
                className="btn"
                style={{ fontSize: 11.5 }}
                title={tx('把当前文件路线生成可点击 Mermaid 依赖图', 'Generate Mermaid dependency graph from this guide')}
                onClick={() => onCreateDiagram(resolvedGuide.id)}
              >
                {tx('生成依赖图', 'Dep Graph')}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Progress Summary */}
      {(resolvedPlan || resolvedGuide) ? (
        <div>
          <div
            style={{
              padding: '7px 9px',
              borderRadius: 7,
              background: 'var(--bg)',
              border: '1px solid var(--border)',
              marginBottom: 8,
              fontSize: 11.5,
              color: 'var(--text-muted)',
            }}
          >
            {resolvedPlan ? (
              <>
                <div style={{ fontWeight: 600, color: 'var(--text)', marginBottom: 2 }}>
                  {resolvedPlan.title}
                </div>
                <div style={{ marginBottom: 4 }}>{resolvedPlan.goal}</div>
              </>
            ) : resolvedGuide ? (
              <div>
                {tx(
                  `Python 文件 ${resolvedGuide.stats.totalPyFiles} 个 · 引用边 ${resolvedGuide.stats.edgeCount} 条`,
                  `${resolvedGuide.stats.totalPyFiles} Python files · ${resolvedGuide.stats.edgeCount} import edges`
                )}
              </div>
            ) : null}
            <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--accent)', marginTop: 2 }}>
              <span>{tx(`进度：${doneCount} / ${totalCount} 已完成`, `Progress: ${doneCount} / ${totalCount} done`)}</span>
              <span style={{ color: 'var(--text-muted)', fontSize: 10.5 }}>{tx('⌥[ / ⌥] 切换', '⌥[ / ⌥] step')}</span>
            </div>
            <div className="progress-track">
              <div
                className="progress-fill"
                style={{
                  width: `${totalCount ? Math.round((doneCount / totalCount) * 100) : 0}%`,
                }}
              />
            </div>
          </div>

          {resolvedPlan &&
            resolvedPlan.steps.map((step) => {
              const isActive = step.id === activeStepId;
              return (
                <div
                  key={step.id}
                  className={`step-card ${isActive ? 'active' : ''}`}
                  onClick={() => onSelectPlanStep(step)}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                    <button
                      type="button"
                      className="btn-ghost"
                      style={{ marginTop: 1 }}
                      title={tx(`当前状态：${step.status}，点击切换`, `Status: ${step.status} (click to cycle)`)}
                      onClick={(e) => {
                        e.stopPropagation();
                        onTogglePlanStepStatus(step.id, NEXT_STATUS[step.status]);
                      }}
                    >
                      <StatusIcon status={step.status} />
                    </button>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 3 }}>
                        <span style={{ fontWeight: 600, fontSize: 12 }}>
                          Step {step.stepOrder}
                          {step.symbolName ? ` · ${step.symbolName}` : ''}
                        </span>
                        {step.startLine && (
                          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-muted)' }}>
                            L{step.startLine}
                            {step.endLine ? `-${step.endLine}` : ''}
                          </span>
                        )}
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
                        title={step.filePath}
                      >
                        {step.filePath}
                      </div>
                      <div style={{ color: 'var(--text-muted)', fontSize: 12, lineHeight: 1.45 }}>
                        {step.reason}
                      </div>
                      {step.status === 'question' && (
                        <button
                          type="button"
                          className="btn"
                          style={{
                            marginTop: 6,
                            fontSize: 11,
                            padding: '2px 8px',
                            borderColor: 'rgba(251, 191, 36, 0.45)',
                            color: 'var(--amber)',
                            background: 'var(--amber-soft)',
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onAskAboutQuestion({
                              routeTitle: resolvedPlan.title,
                              filePath: step.filePath,
                              symbolName: step.symbolName,
                              startLine: step.startLine,
                              endLine: step.endLine,
                              reason: step.reason,
                            });
                          }}
                        >
                          <MessageSquarePlus size={11} />
                          {tx('向 AI 提问此疑问', 'Ask AI about this')}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}

          {resolvedGuide &&
            resolvedGuide.items.map((item) => {
              const isActive = item.filePath === activeFile;
              return (
                <div
                  key={item.id}
                  className={`step-card ${isActive ? 'active' : ''}`}
                  onClick={() => onSelectGuideItem(item)}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                    <button
                      type="button"
                      className="btn-ghost"
                      style={{ marginTop: 1 }}
                      title={tx(`状态：${item.status}，点击切换`, `Status: ${item.status} (click to cycle)`)}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleGuideItemStatus(item.id, NEXT_STATUS[item.status]);
                      }}
                    >
                      <StatusIcon status={item.status} />
                    </button>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 3 }}>
                        <span style={{ fontWeight: 600, fontSize: 12 }}>
                          #{item.orderIndex} · L{item.layer}
                        </span>
                        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          {tx(`被引用 ${item.inDegree} · ${item.lineCount} 行`, `Refs ${item.inDegree} · ${item.lineCount} lines`)}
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
                              title={tx(`跳转到 ${item.filePath}:${sym.line}`, `Jump to ${item.filePath}:${sym.line}`)}
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectGuideItem(item, sym.line);
                              }}
                            >
                              {sym.name}
                            </button>
                          ))}
                        </div>
                      )}
                      {item.status === 'question' && (
                        <button
                          type="button"
                          className="btn"
                          style={{
                            marginTop: 6,
                            fontSize: 11,
                            padding: '2px 8px',
                            borderColor: 'rgba(251, 191, 36, 0.45)',
                            color: 'var(--amber)',
                            background: 'var(--amber-soft)',
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onAskAboutQuestion({
                              routeTitle: resolvedGuide.title,
                              filePath: item.filePath,
                              startLine: item.symbols[0]?.line ?? 1,
                              reason: item.aiReason || item.reason,
                            });
                          }}
                        >
                          <MessageSquarePlus size={11} />
                          {tx('向 AI 提问此疑问', 'Ask AI about this')}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
        </div>
      ) : (
        <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: '6px 2px' }}>
          {tx(
            '还没有阅读路线。展开上方「新建阅读路线」，可选择 AI 步骤精读、横切专题或 AST 依赖图零 Token 秒算顺序。',
            'No reading routes yet. Expand "New Reading Route" above to generate an AI plan or instant AST dependency guide.'
          )}
        </div>
      )}
    </div>
  );
}
