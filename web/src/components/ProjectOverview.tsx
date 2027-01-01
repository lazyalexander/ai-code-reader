import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookmarkCheck,
  CheckCircle2,
  Clock,
  Compass,
  FolderArchive,
  FolderOpen,
  GitCommitHorizontal,
  HelpCircle,
  MessageSquarePlus,
  Network,
  Save,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { api } from '../api';
import { isTauriDesktop, revealInFinder } from '../desktop';
import { useI18n } from '../i18n';
import type {
  Annotation,
  AttachmentMode,
  Diagram,
  FileGuide,
  GitHeadInfo,
  Project,
  ProjectAttachmentFile,
  QaMessage,
  ReadingPlan,
  ReadingTrailEntry,
  StalenessSummary,
} from '../types';
import type { AskQuestionPayload } from './CurriculumPanel';

interface ProjectOverviewProps {
  project: Project;
  gitInfo: GitHeadInfo | null;
  commitChanged: boolean;
  plans: ReadingPlan[];
  fileGuides: FileGuide[];
  annotations: Annotation[];
  qaMessages: QaMessage[];
  diagrams: Diagram[];
  trail: ReadingTrailEntry[];
  onOpenQuickSearch: () => void;
  onOpenFileLine: (filePath: string, line?: number) => void;
  onActivateRoute: (routeKey: string, filePath?: string, line?: number) => void;
  onOpenDiagrams: () => void;
  onPinCommit: () => void;
  onAskAboutQuestion: (payload: AskQuestionPayload) => void;
  onMarkQuestionDone: (kind: 'plan' | 'guide', id: string) => void;
  onProjectUpdated?: (project: Project) => void;
  onNotify?: (msg: string) => void;
}

export function ProjectOverview({
  project,
  gitInfo,
  commitChanged,
  plans,
  fileGuides,
  annotations,
  qaMessages,
  diagrams,
  trail,
  onOpenQuickSearch,
  onOpenFileLine,
  onActivateRoute,
  onOpenDiagrams,
  onPinCommit,
  onAskAboutQuestion,
  onMarkQuestionDone,
  onProjectUpdated,
  onNotify,
}: ProjectOverviewProps) {
  const { tx } = useI18n();
  const allSteps = [
    ...plans.flatMap((p) =>
      p.steps.map((s) => ({
        kind: 'plan' as const,
        routeKey: `plan:${p.id}`,
        routeTitle: p.title,
        id: s.id,
        filePath: s.filePath,
        symbolName: s.symbolName,
        startLine: s.startLine,
        endLine: s.endLine,
        reason: s.reason,
        status: s.status,
      }))
    ),
    ...fileGuides.flatMap((g) =>
      g.items.map((it) => ({
        kind: 'guide' as const,
        routeKey: `guide:${g.id}`,
        routeTitle: g.title,
        id: it.id,
        filePath: it.filePath,
        symbolName: it.symbols[0]?.name ?? null,
        startLine: it.symbols[0]?.line ?? 1,
        endLine: null,
        reason: it.aiReason || it.reason,
        status: it.status,
      }))
    ),
  ];

  const doneCount = allSteps.filter((s) => s.status === 'done').length;
  const questionItems = allSteps.filter((s) => s.status === 'question');
  const currentReading = allSteps.find((s) => s.status === 'reading') ?? null;
  const staleAnns = annotations.filter((a) => a.anchorStatus === 'stale');
  const recentAnns = [...annotations]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 5);

  const [staleness, setStaleness] = useState<StalenessSummary | null>(null);
  useEffect(() => {
    let cancelled = false;
    api
      .getStaleness(project.id)
      .then((res) => {
        if (!cancelled) setStaleness(res);
      })
      .catch(() => {
        if (!cancelled) setStaleness(null);
      });
    return () => {
      cancelled = true;
    };
  }, [
    project.id,
    project.pinnedCommit,
    plans.length,
    fileGuides.length,
    qaMessages.length,
    diagrams.length,
  ]);

  const [attachmentInfo, setAttachmentInfo] = useState<{
    attachmentMode: AttachmentMode;
    attachmentDir: string;
    files: ProjectAttachmentFile[];
  } | null>(null);
  const [attachmentBusy, setAttachmentBusy] = useState(false);

  const refreshAttachments = () => {
    api
      .getProjectAttachments(project.id)
      .then((res) => setAttachmentInfo(res))
      .catch(() => setAttachmentInfo(null));
  };

  useEffect(() => {
    let cancelled = false;
    api
      .getProjectAttachments(project.id)
      .then((res) => {
        if (!cancelled) setAttachmentInfo(res);
      })
      .catch(() => {
        if (!cancelled) setAttachmentInfo(null);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, project.attachmentMode, plans.length, diagrams.length]);

  const handleAttachmentModeChange = async (mode: AttachmentMode) => {
    if (attachmentBusy || mode === (attachmentInfo?.attachmentMode ?? project.attachmentMode ?? 'external')) return;
    setAttachmentBusy(true);
    try {
      const res = await api.updateProjectSettings(project.id, {
        attachmentMode: mode,
        addGitExclude: true,
      });
      onProjectUpdated?.(res.project);
      refreshAttachments();
      onNotify?.(
        mode === 'repo_local'
          ? tx(
              '已切换至项目内 .codereader/（已自动配置 .git/info/exclude）',
              'Switched to repo-local .codereader/ (added to .git/info/exclude)'
            )
          : tx(
              '已切换至外置按项目分目录（源码保持完全只读）',
              'Switched to external per-project directory (repo stays strictly read-only)'
            )
      );
    } catch (err) {
      onNotify?.((err as Error).message);
    } finally {
      setAttachmentBusy(false);
    }
  };

  const handleArchiveAllAttachments = async () => {
    if (attachmentBusy) return;
    setAttachmentBusy(true);
    try {
      let savedCount = 0;
      for (const p of plans) {
        await api.savePlanAttachment(p.id);
        savedCount++;
      }
      for (const d of diagrams) {
        await api.saveDiagramAttachment(d.id);
        savedCount++;
      }
      refreshAttachments();
      onNotify?.(
        savedCount > 0
          ? tx(`已归档 ${savedCount} 份计划/图表到项目附件目录`, `Archived ${savedCount} plans/diagrams`)
          : tx('当前暂无可归档的计划或图表', 'No plans or diagrams to archive')
      );
    } catch (err) {
      onNotify?.((err as Error).message);
    } finally {
      setAttachmentBusy(false);
    }
  };

  return (
    <div className="overview-page">
      <div className="overview-inner">
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--text)', marginBottom: 4 }}>
              {project.name}
            </div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, color: 'var(--text-muted)' }}>
              {project.rootPath}
              {gitInfo?.commit ? ` · ${gitInfo.branch ?? ''}${gitInfo.branch ? '@' : ''}${gitInfo.commit}` : ''}
            </div>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={onOpenQuickSearch}
            style={{ fontSize: 12 }}
          >
            <Search size={13} />
            {tx('快速找文件 (⌘P)', 'Quick Open (⌘P)')}
          </button>
        </div>

        {/* Summary Stat Cards */}
        <div className="overview-stats-grid">
          <div className="overview-stat-card">
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{tx('路线总进度', 'Route Progress')}</span>
            <span style={{ fontSize: 22, fontWeight: 700, color: 'var(--accent)', fontFamily: 'var(--font-mono)' }}>
              {doneCount}/{allSteps.length}
            </span>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              {tx(`${plans.length + fileGuides.length} 条阅读路线`, `${plans.length + fileGuides.length} reading routes`)}
            </span>
          </div>
          <div className="overview-stat-card">
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{tx('待解决疑问', 'Open Questions')}</span>
            <span style={{ fontSize: 22, fontWeight: 700, color: questionItems.length > 0 ? 'var(--amber)' : 'var(--green)', fontFamily: 'var(--font-mono)' }}>
              {questionItems.length}
            </span>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              {tx('标记为「疑问」的步骤', 'Steps marked as question')}
            </span>
          </div>
          <div className="overview-stat-card">
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{tx('行内注释与笔记', 'Annotations & Notes')}</span>
            <span style={{ fontSize: 22, fontWeight: 700, color: 'var(--green)', fontFamily: 'var(--font-mono)' }}>
              {annotations.length}
            </span>
            <span style={{ fontSize: 11, color: staleAnns.length > 0 ? 'var(--amber)' : 'var(--text-muted)' }}>
              {staleAnns.length > 0
                ? tx(`${staleAnns.length} 条需核对`, `${staleAnns.length} need review`)
                : tx('锚点状态正常', 'All anchors aligned')}
            </span>
          </div>
          <div className="overview-stat-card">
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{tx('图表与问答', 'Diagrams & Q&A')}</span>
            <span style={{ fontSize: 22, fontWeight: 700, color: 'var(--text)', fontFamily: 'var(--font-mono)' }}>
              {diagrams.length} / {qaMessages.length}
            </span>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              {tx('架构图 / 伴读问答', 'Diagrams / Q&A turns')}
            </span>
          </div>
        </div>

        {/* Version Health */}
        {staleness && (
          <div className="overview-section">
            <div className="overview-section-title">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <ShieldCheck size={14} color="var(--accent)" />
                {tx('版本健康', 'Version Health')}
                {staleness.currentCommit && (
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-muted)', fontWeight: 400 }}>
                    @{staleness.currentCommit.slice(0, 7)}
                  </span>
                )}
              </span>
              {(() => {
                const totalStale =
                  staleness.plans.stale +
                  staleness.fileGuides.stale +
                  staleness.qaMessages.stale +
                  staleness.diagrams.stale;
                return (
                  <span
                    style={{
                      fontSize: 11.5,
                      color: totalStale > 0 ? 'var(--amber)' : 'var(--green)',
                      fontWeight: 500,
                    }}
                  >
                    {totalStale > 0
                      ? tx(`${totalStale} 项已过期`, `${totalStale} stale items`)
                      : tx('全部最新或未改动', 'All fresh or unchanged')}
                  </span>
                );
              })()}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 8 }}>
              {(
                [
                  [tx('阅读计划', 'Plans'), staleness.plans],
                  [tx('文件导读', 'File Guides'), staleness.fileGuides],
                  [tx('伴读问答', 'Q&A'), staleness.qaMessages],
                  [tx('架构图表', 'Diagrams'), staleness.diagrams],
                ] as const
              ).map(([label, counts]) => (
                <div key={label} className="overview-item-row" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', fontSize: 12, fontWeight: 600 }}>
                    <span>{label}</span>
                    <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>{counts.total}</span>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 11, color: 'var(--text-muted)' }}>
                    <span style={{ color: 'var(--green)' }}>{tx(`最新 ${counts.current}`, `Fresh ${counts.current}`)}</span>
                    <span>{tx(`未改 ${counts.unchanged}`, `Clean ${counts.unchanged}`)}</span>
                    <span style={{ color: counts.stale > 0 ? 'var(--amber)' : 'var(--text-muted)' }}>
                      {tx(`过期 ${counts.stale}`, `Stale ${counts.stale}`)}
                    </span>
                    {counts.unknown > 0 && <span>{tx(`未知 ${counts.unknown}`, `Unknown ${counts.unknown}`)}</span>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Commit changed / stale annotations alert */}
        {(commitChanged || staleAnns.length > 0) && (
          <div
            className="overview-section"
            style={{ borderColor: 'rgba(251, 191, 36, 0.4)', background: 'rgba(251, 191, 36, 0.05)' }}
          >
            <div className="overview-section-title" style={{ color: 'var(--amber)' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <AlertTriangle size={15} />
                {commitChanged
                  ? tx(
                      `仓库 HEAD 已从 ${project.pinnedCommit ?? '?'} 变更为 ${gitInfo?.commit ?? '?'}`,
                      `Repo HEAD changed from ${project.pinnedCommit ?? '?'} to ${gitInfo?.commit ?? '?'}`
                    )
                  : tx(
                      `发现 ${staleAnns.length} 条代码已变更的注释`,
                      `${staleAnns.length} annotations have code changes`
                    )}
              </span>
              <button
                type="button"
                className="btn"
                style={{ fontSize: 11.5, borderColor: 'rgba(251, 191, 36, 0.5)', color: 'var(--amber)' }}
                onClick={onPinCommit}
              >
                <GitCommitHorizontal size={13} />
                {tx('一键校准基线', 'Sync Baseline')}
              </button>
            </div>
            {staleAnns.slice(0, 5).map((ann) => (
              <div key={ann.id} className="overview-item-row">
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12, fontWeight: 600 }}>{ann.title}</div>
                  <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-muted)' }}>
                    {ann.filePath}:{ann.startLine}-{ann.endLine}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn"
                  style={{ fontSize: 11, padding: '2px 8px' }}
                  onClick={() => onOpenFileLine(ann.filePath, ann.startLine)}
                >
                  {tx('去核对', 'Review')}
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Continue reading */}
        <div className="overview-section">
          <div className="overview-section-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Clock size={14} color="var(--accent)" />
              {tx('继续上次阅读', 'Continue Reading')}
            </span>
          </div>
          {currentReading && (
            <div className="overview-item-row" style={{ borderColor: 'rgba(96, 165, 250, 0.35)' }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--accent)' }}>
                  {tx(`正在阅读 · ${currentReading.routeTitle}`, `Reading · ${currentReading.routeTitle}`)}
                </div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, color: 'var(--text)' }}>
                  {currentReading.filePath}
                  {currentReading.startLine ? `:${currentReading.startLine}` : ''}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                style={{ fontSize: 11.5, padding: '3px 10px' }}
                onClick={() =>
                  onActivateRoute(
                    currentReading.routeKey,
                    currentReading.filePath,
                    currentReading.startLine ?? 1
                  )
                }
              >
                {tx('继续', 'Resume')}
                <ArrowRight size={12} />
              </button>
            </div>
          )}
          {trail.length > 0 ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8 }}>
              {trail.slice(0, 4).map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="overview-item-row"
                  style={{ cursor: 'pointer', textAlign: 'left', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}
                  onClick={() => onOpenFileLine(entry.filePath, entry.line)}
                >
                  <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--text)' }}>
                    {entry.filePath.split('/').pop()}:{entry.line}
                  </span>
                  <span
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: 10.5,
                      color: 'var(--text-muted)',
                      width: '100%',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {entry.filePath}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            !currentReading && (
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {tx(
                  '还没有浏览记录，按 ⌘P 或从左侧文件树打开任意源码开始阅读。',
                  'No recent history yet. Press ⌘P or pick a file from the tree to start.'
                )}
              </div>
            )
          )}
        </div>

        {/* Reading Routes Progress */}
        <div className="overview-section">
          <div className="overview-section-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Compass size={14} color="var(--accent)" />
              {tx(`阅读路线进度 (${plans.length + fileGuides.length})`, `Reading Routes (${plans.length + fileGuides.length})`)}
            </span>
          </div>
          {plans.length === 0 && fileGuides.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {tx(
                '暂无阅读路线。可在左侧「路线」tab 创建 AI 步骤精读、横切专题或 AST 依赖排序。',
                'No reading routes yet. Open the Routes tab on the left to create a plan or AST guide.'
              )}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {plans.map((p) => {
                const done = p.steps.filter((s) => s.status === 'done').length;
                const next = p.steps.find((s) => s.status === 'reading' || s.status === 'unread') ?? p.steps[0];
                const pct = p.steps.length ? Math.round((done / p.steps.length) * 100) : 0;
                return (
                  <div key={p.id} className="overview-item-row">
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                        {tx('[步骤精读]', '[Plan]')} {p.title}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                        {tx(`已完成 ${done} / ${p.steps.length} 步 (${pct}%)`, `${done} / ${p.steps.length} steps (${pct}%)`)}
                      </div>
                      <div className="progress-track" style={{ maxWidth: 320 }}>
                        <div className="progress-fill" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn"
                      style={{ fontSize: 11.5, padding: '3px 9px', flexShrink: 0 }}
                      onClick={() => onActivateRoute(`plan:${p.id}`, next?.filePath, next?.startLine ?? 1)}
                    >
                      {tx('继续下一步', 'Continue')}
                      <ArrowRight size={12} />
                    </button>
                  </div>
                );
              })}
              {fileGuides.map((g) => {
                const done = g.items.filter((it) => it.status === 'done').length;
                const next = g.items.find((it) => it.status === 'reading' || it.status === 'unread') ?? g.items[0];
                const pct = g.items.length ? Math.round((done / g.items.length) * 100) : 0;
                return (
                  <div key={g.id} className="overview-item-row">
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                        {tx('[文件路线]', '[Guide]')} {g.title}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                        {tx(`已完成 ${done} / ${g.items.length} 文件 (${pct}%)`, `${done} / ${g.items.length} files (${pct}%)`)}
                      </div>
                      <div className="progress-track" style={{ maxWidth: 320 }}>
                        <div className="progress-fill" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn"
                      style={{ fontSize: 11.5, padding: '3px 9px', flexShrink: 0 }}
                      onClick={() =>
                        onActivateRoute(`guide:${g.id}`, next?.filePath, next?.symbols[0]?.line ?? 1)
                      }
                    >
                      {tx('继续下一步', 'Continue')}
                      <ArrowRight size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Open Questions Pool */}
        {questionItems.length > 0 && (
          <div className="overview-section" style={{ borderColor: 'rgba(251, 191, 36, 0.35)' }}>
            <div className="overview-section-title" style={{ color: 'var(--amber)' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <HelpCircle size={14} />
                {tx(`待解决疑问池 (${questionItems.length})`, `Open Questions (${questionItems.length})`)}
              </span>
            </div>
            {questionItems.map((q) => (
              <div key={`${q.kind}:${q.id}`} className="overview-item-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12, fontWeight: 600 }}>{q.routeTitle}</div>
                  <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--accent)' }}>
                    {q.filePath}
                    {q.startLine ? `:${q.startLine}` : ''}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
                    {q.reason}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 5, flexShrink: 0 }}>
                  <button
                    type="button"
                    className="btn"
                    style={{ fontSize: 11, padding: '2px 7px' }}
                    onClick={() => onOpenFileLine(q.filePath, q.startLine ?? 1)}
                  >
                    {tx('跳转代码', 'Open')}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    style={{ fontSize: 11, padding: '2px 7px', color: 'var(--amber)', borderColor: 'rgba(251, 191, 36, 0.45)' }}
                    onClick={() =>
                      onAskAboutQuestion({
                        routeTitle: q.routeTitle,
                        filePath: q.filePath,
                        symbolName: q.symbolName,
                        startLine: q.startLine,
                        endLine: q.endLine,
                        reason: q.reason,
                      })
                    }
                  >
                    <MessageSquarePlus size={11} />
                    {tx('问 AI', 'Ask AI')}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    style={{ fontSize: 11, padding: '2px 7px', color: 'var(--green)' }}
                    onClick={() => onMarkQuestionDone(q.kind, q.id)}
                  >
                    <CheckCircle2 size={11} />
                    {tx('已读', 'Done')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Recent Annotations & Diagrams */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 12 }}>
          <div className="overview-section">
            <div className="overview-section-title">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <BookmarkCheck size={14} color="var(--green)" />
                {tx(`最近沉淀的笔记 (${recentAnns.length})`, `Recent Notes (${recentAnns.length})`)}
              </span>
            </div>
            {recentAnns.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {tx(
                  '暂无笔记。框选代码按 ⌘⇧M 即可记下你的理解。',
                  'No notes yet. Select code and press ⌘⇧M to add one.'
                )}
              </div>
            ) : (
              recentAnns.map((ann) => (
                <button
                  key={ann.id}
                  type="button"
                  className="overview-item-row"
                  style={{ cursor: 'pointer', textAlign: 'left' }}
                  onClick={() => onOpenFileLine(ann.filePath, ann.startLine)}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--text)' }}>{ann.title}</div>
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, color: 'var(--text-muted)' }}>
                      {ann.filePath}:{ann.startLine}-{ann.endLine}
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>

          <div className="overview-section">
            <div className="overview-section-title">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Network size={14} color="var(--accent)" />
                {tx(`架构图快捷入口 (${diagrams.length})`, `Diagrams (${diagrams.length})`)}
              </span>
            </div>
            {diagrams.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {tx(
                  '暂无图表。打开右侧「图表」tab 可一键生成 AST 依赖图。',
                  'No diagrams yet. Open the Diagrams tab on the right to generate an AST dependency graph.'
                )}
              </div>
            ) : (
              diagrams.slice(0, 5).map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className="overview-item-row"
                  style={{ cursor: 'pointer', textAlign: 'left' }}
                  onClick={onOpenDiagrams}
                >
                  <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--text)' }}>{d.title}</span>
                  <span className="badge">{d.kind}</span>
                </button>
              ))
            )}
          </div>
        </div>

        {/* Project Attachments & Storage Mode */}
        {attachmentInfo && (
          <div className="overview-section">
            <div className="overview-section-title">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <FolderArchive size={14} color="var(--accent)" />
                {tx('项目附件与存储策略', 'Attachments & Storage')}
              </span>
              <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={`btn ${attachmentInfo.attachmentMode === 'external' ? 'btn-primary' : ''}`}
                  style={{ fontSize: 11, padding: '2px 8px' }}
                  disabled={attachmentBusy}
                  onClick={() => void handleAttachmentModeChange('external')}
                  title={tx(
                    '默认推荐：统一放在 ~/.codereader/projects/<项目>/，不污染上游源码 Git 状态',
                    'Recommended: store under ~/.codereader/projects/<name>/ without touching repo Git status'
                  )}
                >
                  {tx('外置分目录（推荐）', 'External (Recommended)')}
                </button>
                {!project.rootPath.startsWith('github://') && (
                  <button
                    type="button"
                    className={`btn ${attachmentInfo.attachmentMode === 'repo_local' ? 'btn-primary' : ''}`}
                    style={{ fontSize: 11, padding: '2px 8px' }}
                    disabled={attachmentBusy}
                    onClick={() => void handleAttachmentModeChange('repo_local')}
                    title={tx(
                      '存放在该项目目录下 .codereader/，并自动加入 .git/info/exclude',
                      'Store inside <repo>/.codereader/ and add to .git/info/exclude'
                    )}
                  >
                    {tx('项目内 .codereader/', 'Repo-local .codereader/')}
                  </button>
                )}
                {(plans.length > 0 || diagrams.length > 0) && (
                  <button
                    type="button"
                    className="btn"
                    style={{ fontSize: 11, padding: '2px 8px' }}
                    disabled={attachmentBusy}
                    onClick={() => void handleArchiveAllAttachments()}
                    title={tx(
                      '将已生成的阅读计划与图表导出归档到当前附件目录',
                      'Archive generated plans and diagrams to the attachment directory'
                    )}
                  >
                    <Save size={11} />
                    {tx('归档计划与图表', 'Archive Plans & Diagrams')}
                  </button>
                )}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-muted)', wordBreak: 'break-all' }}>
                {tx('附件目录：', 'Directory: ')}
                {attachmentInfo.attachmentDir}
              </span>
              {isTauriDesktop() && (
                <button
                  type="button"
                  className="btn"
                  style={{ fontSize: 11, padding: '2px 8px' }}
                  onClick={() => void revealInFinder(attachmentInfo.attachmentDir)}
                >
                  <FolderOpen size={11} />
                  {tx('在 Finder 中打开', 'Reveal in Finder')}
                </button>
              )}
            </div>
            {attachmentInfo.files.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {tx(
                  '暂无已保存的附件文件。导出伴读层（Overlay）或点击「归档计划与图表」后将保存在此目录。',
                  'No archived attachment files yet. Export an overlay or click "Archive Plans & Diagrams".'
                )}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {attachmentInfo.files.slice(0, 8).map((f) => (
                  <div key={f.filePath} className="overview-item-row" style={{ padding: '5px 9px' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                      <span className="badge">{f.category}</span>
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, color: 'var(--text)' }}>
                        {f.name}
                      </span>
                    </span>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, color: 'var(--text-muted)' }}>
                      {(f.sizeBytes / 1024).toFixed(1)} KB
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
