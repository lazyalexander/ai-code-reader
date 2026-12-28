import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Download,
  HelpCircle,
  Loader2,
  PlayCircle,
  Sparkles,
  Square,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { PlanStep, ReadingPlan, StepStatus } from '../types';

interface ReadingPlanPanelProps {
  plans: ReadingPlan[];
  activeStepId: string | null;
  generating: boolean;
  status?: string | null;
  streamText?: string;
  onCancel?: () => void;
  onGeneratePlan: (topicPrompt: string) => void;
  onSelectStep: (step: PlanStep) => void;
  onToggleStepStatus: (stepId: string, nextStatus: StepStatus) => void;
  onExportPlan: (plan: ReadingPlan) => void;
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

export function ReadingPlanPanel({
  plans,
  activeStepId,
  generating,
  status,
  streamText,
  onCancel,
  onGeneratePlan,
  onSelectStep,
  onToggleStepStatus,
  onExportPlan,
}: ReadingPlanPanelProps) {
  const [topic, setTopic] = useState('');
  const [selectedPlanId, setSelectedPlanId] = useState<string>('');
  const [showOutput, setShowOutput] = useState(true);
  const outputRef = useRef<HTMLPreElement | null>(null);
  const prevTopPlanIdRef = useRef<string | null>(plans[0]?.id ?? null);

  useEffect(() => {
    const nextTopId = plans[0]?.id ?? null;
    if (nextTopId && nextTopId !== prevTopPlanIdRef.current) {
      setTopic('');
      setSelectedPlanId(nextTopId);
    }
    prevTopPlanIdRef.current = nextTopId;
  }, [plans]);

  useEffect(() => {
    if (showOutput && outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
    }
  }, [streamText, showOutput]);

  const activePlan =
    plans.find((p) => p.id === selectedPlanId) ?? plans[0] ?? null;

  const doneCount = activePlan
    ? activePlan.steps.filter((s) => s.status === 'done').length
    : 0;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = topic.trim();
    if (!trimmed || generating) return;
    onGeneratePlan(trimmed);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <textarea
          className="textarea"
          style={{ minHeight: 54 }}
          placeholder="输入想阅读的主题，例如：梳理 vLLM V1 调度主干与 KV Cache 分配链路"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
        />
        <button className="btn btn-primary" type="submit" disabled={generating || !topic.trim()}>
          {generating ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
          {generating ? 'agy 正在扫描生成序列...' : '生成阅读序列 (agy + MCP)'}
        </button>
      </form>

      {generating && (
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
                {status || 'agy 正在扫描生成序列...'}
              </span>
            </span>
            {onCancel && (
              <button
                type="button"
                className="btn"
                style={{ fontSize: 11, padding: '2px 7px', flexShrink: 0 }}
                onClick={onCancel}
              >
                <Square size={11} />
                停止
              </button>
            )}
          </div>
          {streamText && (
            <div>
              <button
                type="button"
                className="btn-ghost"
                style={{ fontSize: 11, padding: '1px 4px', gap: 3 }}
                onClick={() => setShowOutput((v) => !v)}
              >
                {showOutput ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                agy 输出
              </button>
              {showOutput && (
                <pre
                  ref={outputRef}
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
                  {streamText}
                </pre>
              )}
            </div>
          )}
        </div>
      )}

      {plans.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <select
            className="select"
            style={{ flex: 1, minWidth: 0 }}
            value={activePlan?.id ?? ''}
            onChange={(e) => setSelectedPlanId(e.target.value)}
          >
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title} ({p.steps.length} 步)
              </option>
            ))}
          </select>
          {activePlan && (
            <button
              className="btn"
              type="button"
              title="导出 Markdown 导读笔记"
              onClick={() => onExportPlan(activePlan)}
            >
              <Download size={14} />
            </button>
          )}
        </div>
      )}

      {activePlan ? (
        <div>
          <div
            style={{
              padding: '6px 8px',
              borderRadius: 6,
              background: 'var(--bg)',
              border: '1px solid var(--border)',
              marginBottom: 8,
            }}
          >
            <div style={{ fontWeight: 600, marginBottom: 3 }}>{activePlan.title}</div>
            <div style={{ color: 'var(--text-muted)', fontSize: 12, marginBottom: 4 }}>
              {activePlan.goal}
            </div>
            <div style={{ fontSize: 11, color: 'var(--accent)' }}>
              进度：{doneCount} / {activePlan.steps.length} 已完成（点击左侧圆圈可切换状态）
            </div>
            <div className="progress-track">
              <div
                className="progress-fill"
                style={{
                  width: `${activePlan.steps.length ? Math.round((doneCount / activePlan.steps.length) * 100) : 0}%`,
                }}
              />
            </div>
          </div>

          {activePlan.steps.map((step) => {
            const isActive = step.id === activeStepId;
            return (
              <div
                key={step.id}
                className={`step-card ${isActive ? 'active' : ''}`}
                onClick={() => onSelectStep(step)}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                  <button
                    type="button"
                    className="btn-ghost"
                    style={{ marginTop: 1 }}
                    title={`当前状态：${step.status}，点击切换`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleStepStatus(step.id, NEXT_STATUS[step.status]);
                    }}
                  >
                    <StatusIcon status={step.status} />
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
                        Step {step.stepOrder}
                        {step.symbolName ? ` · ${step.symbolName}` : ''}
                      </span>
                      {step.startLine && (
                        <span
                          style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: 11,
                            color: 'var(--text-muted)',
                          }}
                        >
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
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: '8px 2px' }}>
          还没有阅读序列。可在上方输入主题让 <code>agy</code> 生成，或在 Antigravity 中直接调用{' '}
          <code>save_reading_plan</code>。
        </div>
      )}
    </div>
  );
}
