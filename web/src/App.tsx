import {
  BookOpen,
  Compass,
  FolderGit2,
  ListOrdered,
  Search as SearchIcon,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { CodeViewer, type CodeSelection } from './components/CodeViewer';
import { FileGuidePanel } from './components/FileGuidePanel';
import { FileTree } from './components/FileTree';
import { QaDrawer } from './components/QaDrawer';
import { ReadingPlanPanel } from './components/ReadingPlanPanel';
import { SearchPanel } from './components/SearchPanel';
import type {
  Annotation,
  FileGuide,
  FileGuideItem,
  GuideMode,
  PlanStep,
  Project,
  QaMessage,
  ReadingPlan,
  ServerLiveEvent,
  StepStatus,
} from './types';

const DEFAULT_REPO_HINT = '';

export function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  const [repoPathInput, setRepoPathInput] = useState(DEFAULT_REPO_HINT);

  const [leftTab, setLeftTab] = useState<'tree' | 'guide' | 'plan' | 'search'>('tree');
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState('');
  const [focusLine, setFocusLine] = useState<number | null>(null);
  const [activeStepId, setActiveStepId] = useState<string | null>(null);

  const [plans, setPlans] = useState<ReadingPlan[]>([]);
  const [fileGuides, setFileGuides] = useState<FileGuide[]>([]);
  const [suggestedEntries, setSuggestedEntries] = useState<string[]>([]);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [qaMessages, setQaMessages] = useState<QaMessage[]>([]);
  const [selection, setSelection] = useState<CodeSelection | null>(null);

  const [model, setModel] = useState('gemini-4-hydrogen-medium');
  const [liveConnected, setLiveConnected] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [computingGuide, setComputingGuide] = useState(false);
  const [computingTopicGuide, setComputingTopicGuide] = useState(false);
  const [topicGuideStatus, setTopicGuideStatus] = useState<string | null>(null);
  const [enrichingGuide, setEnrichingGuide] = useState(false);
  const [generatingPlan, setGeneratingPlan] = useState(false);
  const [annotating, setAnnotating] = useState(false);
  const [asking, setAsking] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [streamingStatus, setStreamingStatus] = useState<string | null>(null);
  const askAbortRef = useRef<AbortController | null>(null);
  const contextSyncTimerRef = useRef<number | null>(null);

  const loadFile = useCallback(async (projectId: string, filePath: string, line?: number) => {
    try {
      const res = await api.getFile(projectId, filePath);
      setActiveFile(filePath);
      setFileContent(res.file.content);
      setFocusLine(line ?? null);
      setErrorBanner(null);
      await api.updateContext(projectId, { activeFile: filePath }).catch(() => {});
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  }, []);

  const openProjectById = useCallback(
    async (projectId: string) => {
      const bundle = await api.getProject(projectId);
      setActiveProject(bundle.project);
      setRepoPathInput(bundle.project.rootPath);
      setPlans(bundle.plans);
      setFileGuides(bundle.fileGuides ?? []);
      setAnnotations(bundle.annotations);
      setQaMessages(bundle.qaMessages);
      setActiveStepId(bundle.context?.activeStepId ?? null);

      api
        .getFileGuides(bundle.project.id)
        .then((res) => setSuggestedEntries(res.suggestedEntries))
        .catch(() => {});

      const initialFile = bundle.context?.activeFile;
      if (initialFile) {
        await loadFile(bundle.project.id, initialFile, bundle.context?.startLine ?? undefined);
      } else {
        setActiveFile(null);
        setFileContent('');
      }
    },
    [loadFile]
  );

  // Initial load of saved projects
  useEffect(() => {
    api
      .listProjects()
      .then(async (res) => {
        setProjects(res.projects);
        if (res.projects.length > 0) {
          await openProjectById(res.projects[0].id);
        }
      })
      .catch((err: Error) => setErrorBanner(err.message));
  }, [openProjectById]);

  // Live SSE sync for MCP & REST changes
  useEffect(() => {
    if (!activeProject) return;
    const es = new EventSource(`/api/events?projectId=${encodeURIComponent(activeProject.id)}`);

    es.onopen = () => setLiveConnected(true);
    es.onerror = () => setLiveConnected(false);
    es.onmessage = (msg) => {
      try {
        const ev = JSON.parse(msg.data) as ServerLiveEvent;
        if (ev.type === 'connected') {
          setLiveConnected(true);
          return;
        }
        if (ev.type === 'plan_saved') {
          setPlans((prev) => {
            const rest = prev.filter((p) => p.id !== ev.plan.id);
            return [ev.plan, ...rest];
          });
          setLeftTab('plan');
        } else if (ev.type === 'step_updated') {
          setPlans((prev) =>
            prev.map((p) =>
              p.id === ev.step.planId
                ? {
                    ...p,
                    steps: p.steps.map((s) => (s.id === ev.step.id ? ev.step : s)),
                  }
                : p
            )
          );
        } else if (ev.type === 'annotation_upserted') {
          setAnnotations((prev) => {
            const idx = prev.findIndex((a) => a.id === ev.annotation.id);
            if (idx >= 0) {
              const copy = [...prev];
              copy[idx] = ev.annotation;
              return copy;
            }
            return [...prev, ev.annotation];
          });
        } else if (ev.type === 'annotation_deleted') {
          setAnnotations((prev) => prev.filter((a) => a.id !== ev.annotationId));
        } else if (ev.type === 'qa_added') {
          setQaMessages((prev) => [ev.qa, ...prev]);
        } else if (ev.type === 'guide_saved') {
          setFileGuides((prev) => {
            const rest = prev.filter((g) => g.id !== ev.guide.id);
            return [ev.guide, ...rest];
          });
        } else if (ev.type === 'guide_item_updated') {
          setFileGuides((prev) =>
            prev.map((g) =>
              g.id === ev.item.guideId
                ? {
                    ...g,
                    items: g.items.map((it) => (it.id === ev.item.id ? ev.item : it)),
                  }
                : g
            )
          );
        }
      } catch {
        // ignore malformed event
      }
    };

    return () => {
      es.close();
      setLiveConnected(false);
    };
  }, [activeProject]);

  // Debounced sync of Monaco selection to backend context (for MCP get_reader_context)
  const handleSelectionChange = useCallback(
    (sel: CodeSelection | null) => {
      setSelection(sel);
      if (!activeProject) return;
      if (contextSyncTimerRef.current) {
        window.clearTimeout(contextSyncTimerRef.current);
      }
      contextSyncTimerRef.current = window.setTimeout(() => {
        void api
          .updateContext(activeProject.id, {
            activeFile: sel?.filePath ?? activeFile,
            startLine: sel?.startLine ?? null,
            endLine: sel?.endLine ?? null,
            selectedText: sel?.selectedText ?? null,
          })
          .catch(() => {});
      }, 250);
    },
    [activeProject, activeFile]
  );

  const handleOpenRepo = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = repoPathInput.trim();
    if (!trimmed) return;
    try {
      setErrorBanner(null);
      const bundle = await api.openProject(trimmed);
      setActiveProject(bundle.project);
      setPlans(bundle.plans);
      setFileGuides(bundle.fileGuides ?? []);
      setAnnotations(bundle.annotations);
      setQaMessages(bundle.qaMessages);
      api
        .getFileGuides(bundle.project.id)
        .then((res) => setSuggestedEntries(res.suggestedEntries))
        .catch(() => {});
      const list = await api.listProjects();
      setProjects(list.projects);
      if (bundle.context?.activeFile) {
        await loadFile(bundle.project.id, bundle.context.activeFile, bundle.context.startLine ?? undefined);
      } else {
        setActiveFile(null);
        setFileContent('');
      }
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleGeneratePlan = async (topicPrompt: string) => {
    if (!activeProject) return;
    setGeneratingPlan(true);
    setErrorBanner(null);
    setStreamingText('');
    setStreamingStatus('agy 正在探索仓库并生成阅读序列...');
    try {
      await api.askStream(
        activeProject.id,
        {
          action: 'plan',
          prompt: topicPrompt,
          model,
        },
        (ev) => {
          if (ev.type === 'step') {
            setStreamingStatus(`执行阶段：${ev.stepType ?? 'tool'} (${ev.state ?? ''})`);
          } else if (ev.type === 'delta' && ev.text) {
            setStreamingText((prev) => prev + ev.text);
          } else if (ev.type === 'error' && ev.message) {
            setErrorBanner(ev.message);
          }
        }
      );
    } catch (err) {
      setErrorBanner((err as Error).message);
    } finally {
      setGeneratingPlan(false);
      setStreamingStatus(null);
    }
  };

  const handleAnnotateSelection = async (sel: CodeSelection) => {
    if (!activeProject) return;
    setAnnotating(true);
    setErrorBanner(null);
    try {
      await api.askStream(
        activeProject.id,
        {
          action: 'annotate',
          prompt: '请调用 codereader MCP 的 upsert_annotation 为当前选中代码生成简洁清晰的中文源码注释。',
          model,
          contextOverride: {
            activeFile: sel.filePath,
            startLine: sel.startLine,
            endLine: sel.endLine,
            selectedText: sel.selectedText,
          },
        },
        (ev) => {
          if (ev.type === 'error' && ev.message) {
            setErrorBanner(ev.message);
          }
        }
      );
    } catch (err) {
      setErrorBanner((err as Error).message);
    } finally {
      setAnnotating(false);
    }
  };

  const handleAsk = async (question: string) => {
    if (!activeProject) return;
    const ac = new AbortController();
    askAbortRef.current = ac;
    setAsking(true);
    setStreamingText('');
    setStreamingStatus('正在唤醒 agy...');
    setErrorBanner(null);

    try {
      await api.askStream(
        activeProject.id,
        {
          action: 'qa',
          prompt: question,
          model,
          contextOverride: selection
            ? {
                activeFile: selection.filePath,
                startLine: selection.startLine,
                endLine: selection.endLine,
                selectedText: selection.selectedText,
              }
            : {
                activeFile,
              },
        },
        (ev) => {
          if (ev.type === 'step') {
            setStreamingStatus(`agy 正在执行：${ev.stepType ?? 'step'}`);
          } else if (ev.type === 'delta' && ev.text) {
            setStreamingStatus('agy 正在回复...');
            setStreamingText((prev) => prev + ev.text);
          } else if (ev.type === 'error' && ev.message) {
            setErrorBanner(ev.message);
          }
        },
        ac.signal
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setErrorBanner((err as Error).message);
      }
    } finally {
      setAsking(false);
      setStreamingText('');
      setStreamingStatus(null);
      askAbortRef.current = null;
    }
  };

  const handleSelectStep = async (step: PlanStep) => {
    if (!activeProject) return;
    setActiveStepId(step.id);
    await loadFile(activeProject.id, step.filePath, step.startLine ?? undefined);
    await api.updateContext(activeProject.id, { activeStepId: step.id }).catch(() => {});
  };

  const handleToggleStepStatus = async (stepId: string, nextStatus: StepStatus) => {
    try {
      await api.updateStepStatus(stepId, nextStatus);
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleExportPlan = async (plan: ReadingPlan) => {
    try {
      const md = await api.exportPlanMarkdown(plan.id);
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${plan.title.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}.md`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handlePromoteQa = async (qa: QaMessage) => {
    if (!activeProject || !qa.filePath || !qa.startLine) return;
    try {
      await api.createAnnotation(activeProject.id, {
        filePath: qa.filePath,
        startLine: qa.startLine,
        endLine: qa.endLine ?? qa.startLine,
        title: qa.question.slice(0, 42),
        contentMd: qa.answerMd,
        sourceType: 'from_qa',
      });
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleDeleteAnnotation = useCallback(async (id: string) => {
    try {
      await api.deleteAnnotation(id);
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  }, []);

  const handleComputeGuide = async (opts: {
    mode: GuideMode;
    entryFile?: string;
    scopePrefix?: string;
    refresh?: boolean;
  }) => {
    if (!activeProject) return;
    setComputingGuide(true);
    setErrorBanner(null);
    try {
      const res = await api.computeFileGuide(activeProject.id, opts);
      setSuggestedEntries(res.suggestedEntries);
      setFileGuides((prev) => {
        const rest = prev.filter((g) => g.id !== res.guide.id);
        return [res.guide, ...rest];
      });
    } catch (err) {
      setErrorBanner((err as Error).message);
    } finally {
      setComputingGuide(false);
    }
  };

  const handleEnrichGuide = async (guideId: string) => {
    setEnrichingGuide(true);
    setErrorBanner(null);
    try {
      await api.enrichFileGuideStream(guideId, model, (ev) => {
        if (ev.type === 'error' && ev.message) setErrorBanner(ev.message);
      });
    } catch (err) {
      setErrorBanner((err as Error).message);
    } finally {
      setEnrichingGuide(false);
    }
  };

  const handleComputeTopicGuide = async (opts: {
    topic: string;
    mode: GuideMode;
    scopePrefix?: string;
  }) => {
    if (!activeProject) return;
    setComputingTopicGuide(true);
    setTopicGuideStatus('准备仓库地图...');
    setErrorBanner(null);
    try {
      await api.computeTopicGuideStream(
        activeProject.id,
        {
          topic: opts.topic,
          mode: opts.mode,
          scopePrefix: opts.scopePrefix,
          model,
        },
        (ev) => {
          if (ev.type === 'step') {
            setTopicGuideStatus(
              ev.stepType === 'ast_scan'
                ? '正在扫描 Python AST 依赖图...'
                : `agy 调研中 (${ev.stepType ?? 'step'})...`
            );
          } else if (ev.type === 'error' && ev.message) {
            setErrorBanner(ev.message);
          }
        }
      );
    } catch (err) {
      setErrorBanner((err as Error).message);
    } finally {
      setComputingTopicGuide(false);
      setTopicGuideStatus(null);
    }
  };

  const handleSelectGuideItem = async (item: FileGuideItem, line?: number) => {
    if (!activeProject) return;
    await loadFile(activeProject.id, item.filePath, line);
  };

  const handleToggleGuideStatus = async (itemId: string, nextStatus: StepStatus) => {
    try {
      await api.updateGuideItemStatus(itemId, nextStatus);
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const fileAnnotations = useMemo(
    () =>
      activeFile
        ? annotations.filter((a) => a.filePath === activeFile).sort((a, b) => a.startLine - b.startLine)
        : [],
    [annotations, activeFile]
  );

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand">
            <BookOpen size={18} color="#58a6ff" />
            <span>AI Code Reader</span>
          </div>

          {projects.length > 0 && (
            <select
              className="select"
              value={activeProject?.id ?? ''}
              onChange={(e) => {
                if (e.target.value) void openProjectById(e.target.value);
              }}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}

          <form className="project-input-group" onSubmit={handleOpenRepo}>
            <input
              className="input"
              style={{ width: 340, fontFamily: 'var(--font-mono)', fontSize: 12 }}
              value={repoPathInput}
              onChange={(e) => setRepoPathInput(e.target.value)}
              placeholder="输入本地代码仓库绝对路径（如 /path/to/repo）..."
            />
            <button className="btn" type="submit">
              <FolderGit2 size={14} />
              打开项目
            </button>
          </form>
        </div>

        <div className="topbar-right">
          {errorBanner && (
            <span
              style={{
                color: 'var(--red)',
                fontSize: 12,
                maxWidth: 320,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={errorBanner}
            >
              {errorBanner}
            </span>
          )}
          <span className={`badge ${liveConnected ? 'badge-ok' : ''}`}>
            {liveConnected ? <Wifi size={12} /> : <WifiOff size={12} />}
            {liveConnected ? 'MCP + SSE 实时联动' : '未连接'}
          </span>
        </div>
      </header>

      {activeProject ? (
        <main className="workspace">
          {/* Left Pane: Explorer / Reading Plan / Search */}
          <section className="pane pane-left">
            <div className="pane-tabs">
              <button
                type="button"
                className={`tab-btn ${leftTab === 'tree' ? 'active' : ''}`}
                onClick={() => setLeftTab('tree')}
              >
                <FolderGit2 size={14} />
                文件
              </button>
              <button
                type="button"
                className={`tab-btn ${leftTab === 'guide' ? 'active' : ''}`}
                onClick={() => setLeftTab('guide')}
              >
                <Compass size={14} />
                文件路线
              </button>
              <button
                type="button"
                className={`tab-btn ${leftTab === 'plan' ? 'active' : ''}`}
                onClick={() => setLeftTab('plan')}
              >
                <ListOrdered size={14} />
                阅读序列 ({plans.length})
              </button>
              <button
                type="button"
                className={`tab-btn ${leftTab === 'search' ? 'active' : ''}`}
                onClick={() => setLeftTab('search')}
              >
                <SearchIcon size={14} />
                搜索
              </button>
            </div>

            <div className="pane-body">
              {leftTab === 'tree' && (
                <FileTree
                  projectId={activeProject.id}
                  activeFile={activeFile}
                  onSelectFile={(fp) => void loadFile(activeProject.id, fp)}
                />
              )}
              {leftTab === 'guide' && (
                <FileGuidePanel
                  activeFile={activeFile}
                  guides={fileGuides}
                  suggestedEntries={suggestedEntries}
                  computing={computingGuide}
                  computingTopic={computingTopicGuide}
                  topicStatus={topicGuideStatus}
                  enriching={enrichingGuide}
                  onComputeGuide={(o) => void handleComputeGuide(o)}
                  onComputeTopicGuide={(o) => void handleComputeTopicGuide(o)}
                  onEnrichGuide={(id) => void handleEnrichGuide(id)}
                  onSelectItem={(it, ln) => void handleSelectGuideItem(it, ln)}
                  onToggleStatus={(id, st) => void handleToggleGuideStatus(id, st)}
                />
              )}
              {leftTab === 'plan' && (
                <ReadingPlanPanel
                  plans={plans}
                  activeStepId={activeStepId}
                  generating={generatingPlan}
                  onGeneratePlan={(t) => void handleGeneratePlan(t)}
                  onSelectStep={(s) => void handleSelectStep(s)}
                  onToggleStepStatus={(id, st) => void handleToggleStepStatus(id, st)}
                  onExportPlan={(p) => void handleExportPlan(p)}
                />
              )}
              {leftTab === 'search' && (
                <SearchPanel
                  projectId={activeProject.id}
                  onSelectMatch={(fp, ln) => void loadFile(activeProject.id, fp, ln)}
                />
              )}
            </div>
          </section>

          {/* Center Pane: Monaco Code Viewer + Inline Virtual Annotations */}
          <section className="pane">
            <CodeViewer
              projectId={activeProject.id}
              filePath={activeFile}
              content={fileContent}
              annotations={fileAnnotations}
              focusLine={focusLine}
              annotating={annotating}
              onSelectionChange={handleSelectionChange}
              onAnnotateSelection={(sel) => void handleAnnotateSelection(sel)}
              onAskSelection={(sel) => {
                setSelection(sel);
                const ta = document.querySelector<HTMLTextAreaElement>('.qa-composer textarea');
                ta?.focus();
              }}
              onDeleteAnnotation={(id) => void handleDeleteAnnotation(id)}
              onPinAnnotation={async (payload) => {
                await api.createAnnotation(activeProject.id, {
                  ...payload,
                  sourceType: 'from_qa',
                });
              }}
            />
          </section>

          {/* Right Pane: Selection Q&A + File Annotations */}
          <section className="pane pane-right">
            <QaDrawer
              activeFile={activeFile}
              selection={selection}
              model={model}
              onModelChange={setModel}
              qaMessages={qaMessages}
              fileAnnotations={fileAnnotations}
              streamingText={streamingText}
              streamingStatus={streamingStatus}
              asking={asking}
              onAsk={(q) => void handleAsk(q)}
              onCancelAsk={() => askAbortRef.current?.abort()}
              onPromoteQaToAnnotation={(qa) => void handlePromoteQa(qa)}
              onJumpToLine={(ln) => setFocusLine(ln)}
              onDeleteAnnotation={(id) => void handleDeleteAnnotation(id)}
            />
          </section>
        </main>
      ) : (
        <div
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--text-muted)',
          }}
        >
          在顶部输入本地代码目录并点击“打开项目”即可开始。
        </div>
      )}
    </div>
  );
}
