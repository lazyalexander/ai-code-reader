import {
  BookOpen,
  Compass,
  FolderGit2,
  GitCommitHorizontal,
  ListOrdered,
  ListTree,
  Search as SearchIcon,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { CodeViewer, type CodeSelection, type FocusTarget } from './components/CodeViewer';
import { DiagramPanel } from './components/DiagramPanel';
import { FileGuidePanel } from './components/FileGuidePanel';
import { FileTree } from './components/FileTree';
import { OutlinePanel } from './components/OutlinePanel';
import { QaDrawer, type RightPaneTab } from './components/QaDrawer';
import { ReadingPlanPanel } from './components/ReadingPlanPanel';
import { ReferencesTray } from './components/ReferencesTray';
import { SearchPanel } from './components/SearchPanel';
import type {
  Annotation,
  Diagram,
  DiagramKind,
  DiagramNodeLink,
  FileGuide,
  FileGuideItem,
  GitHeadInfo,
  GuideMode,
  LspLocation,
  LspSymbolNode,
  PlanStep,
  Project,
  QaMessage,
  ReadingPlan,
  ReadingTrailEntry,
  ServerLiveEvent,
  StepStatus,
  TrailSource,
} from './types';

const DEFAULT_REPO_HINT = '';

export function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  const [repoPathInput, setRepoPathInput] = useState(DEFAULT_REPO_HINT);

  const [leftTab, setLeftTab] = useState<'tree' | 'outline' | 'guide' | 'plan' | 'search'>('tree');
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState('');
  const [focusTarget, setFocusTarget] = useState<FocusTarget | null>(null);
  const focusSeqRef = useRef(0);
  const [activeStepId, setActiveStepId] = useState<string | null>(null);

  const [outlineSymbols, setOutlineSymbols] = useState<LspSymbolNode[]>([]);
  const [outlineLoading, setOutlineLoading] = useState(false);
  const [navState, setNavState] = useState<{
    stack: Array<{ filePath: string; line: number; column: number }>;
    index: number;
  }>({ stack: [], index: -1 });
  const [refsState, setRefsState] = useState<{
    open: boolean;
    title: string;
    locations: LspLocation[];
    loading: boolean;
  }>({ open: false, title: '', locations: [], loading: false });

  const [plans, setPlans] = useState<ReadingPlan[]>([]);
  const [fileGuides, setFileGuides] = useState<FileGuide[]>([]);
  const [diagrams, setDiagrams] = useState<Diagram[]>([]);
  const [gitInfo, setGitInfo] = useState<GitHeadInfo | null>(null);
  const [commitChanged, setCommitChanged] = useState(false);
  const [trail, setTrail] = useState<ReadingTrailEntry[]>([]);
  const [rightTab, setRightTab] = useState<RightPaneTab>('qa');
  const [generatingDiagram, setGeneratingDiagram] = useState(false);
  const [diagramStatus, setDiagramStatus] = useState<string | null>(null);
  const [suggestedEntries, setSuggestedEntries] = useState<string[]>([]);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [qaMessages, setQaMessages] = useState<QaMessage[]>([]);
  const [selection, setSelection] = useState<CodeSelection | null>(null);

  const [model, setModel] = useState('gemini-4-hydrogen-medium');
  const [liveConnected, setLiveConnected] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [noticeBanner, setNoticeBanner] = useState<string | null>(null);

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

  const triggerFocus = useCallback((line: number, column = 1) => {
    focusSeqRef.current += 1;
    setFocusTarget({ line, column, seq: focusSeqRef.current });
  }, []);

  const recordTrail = useCallback(
    async (projectId: string, filePath: string, line: number, source: TrailSource) => {
      try {
        const res = await api.addTrailEntry(projectId, { filePath, line, source });
        setTrail((prev) => [res.entry, ...prev.filter((e) => e.id !== res.entry.id)].slice(0, 60));
      } catch {
        // non-blocking trail recording
      }
    },
    []
  );

  const loadFile = useCallback(
    async (
      projectId: string,
      filePath: string,
      line?: number,
      column?: number,
      recordHistory = true,
      trailSource: TrailSource = 'file_tree'
    ) => {
      try {
        const res = await api.getFile(projectId, filePath);
        setActiveFile(filePath);
        setFileContent(res.file.content);
        // Merge re-anchored annotations (with anchorStatus) back into state
        setAnnotations((prev) => {
          const others = prev.filter((a) => a.filePath !== filePath);
          return [...others, ...res.annotations];
        });
        if (line !== undefined) {
          triggerFocus(line, column ?? 1);
        } else {
          setFocusTarget(null);
        }
        setErrorBanner(null);

        if (recordHistory) {
          const entry = { filePath, line: line ?? 1, column: column ?? 1 };
          setNavState((prev) => {
            const sliced = prev.stack.slice(0, prev.index + 1);
            const last = sliced[sliced.length - 1];
            if (last && last.filePath === entry.filePath && last.line === entry.line) {
              return prev;
            }
            const nextStack = [...sliced, entry].slice(-50);
            return { stack: nextStack, index: nextStack.length - 1 };
          });
          void recordTrail(projectId, filePath, line ?? 1, trailSource);
        }

        await api.updateContext(projectId, { activeFile: filePath }).catch(() => {});
      } catch (err) {
        setErrorBanner((err as Error).message);
      }
    },
    [triggerFocus, recordTrail]
  );

  // Auto-load Pyright outline whenever active Python file changes
  useEffect(() => {
    if (!activeProject || !activeFile || (!activeFile.endsWith('.py') && !activeFile.endsWith('.pyi'))) {
      setOutlineSymbols([]);
      setOutlineLoading(false);
      return;
    }
    let cancelled = false;
    setOutlineLoading(true);
    api
      .lspOutline(activeProject.id, activeFile)
      .then((res) => {
        if (!cancelled) setOutlineSymbols(res.symbols);
      })
      .catch(() => {
        if (!cancelled) setOutlineSymbols([]);
      })
      .finally(() => {
        if (!cancelled) setOutlineLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeProject, activeFile]);

  const openProjectById = useCallback(
    async (projectId: string) => {
      const bundle = await api.getProject(projectId);
      setActiveProject(bundle.project);
      setRepoPathInput(bundle.project.rootPath);
      setNavState({ stack: [], index: -1 });
      setRefsState({ open: false, title: '', locations: [], loading: false });
      setNoticeBanner(null);
      setErrorBanner(null);
      setPlans(bundle.plans);
      setFileGuides(bundle.fileGuides ?? []);
      setDiagrams(bundle.diagrams ?? []);
      setGitInfo(bundle.gitInfo ?? null);
      setCommitChanged(!!bundle.commitChanged);
      setTrail(bundle.trail ?? []);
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
        } else if (ev.type === 'diagram_saved') {
          setDiagrams((prev) => {
            const rest = prev.filter((d) => d.id !== ev.diagram.id);
            return [ev.diagram, ...rest];
          });
          setRightTab('diagrams');
        } else if (ev.type === 'diagram_deleted') {
          setDiagrams((prev) => prev.filter((d) => d.id !== ev.diagramId));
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
      setNavState({ stack: [], index: -1 });
      setRefsState({ open: false, title: '', locations: [], loading: false });
      setNoticeBanner(null);
      setPlans(bundle.plans);
      setFileGuides(bundle.fileGuides ?? []);
      setDiagrams(bundle.diagrams ?? []);
      setGitInfo(bundle.gitInfo ?? null);
      setCommitChanged(!!bundle.commitChanged);
      setTrail(bundle.trail ?? []);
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

  const handleNavigateLocation = useCallback(
    async (loc: LspLocation, fromFile: string, fromLine: number) => {
      if (!activeProject) return;
      if (loc.isExternal) {
        setNoticeBanner(`外部库位置: ${loc.filePath}:${loc.startLine}`);
        return;
      }
      setNavState((prev) => {
        const sliced = prev.stack.slice(0, prev.index + 1);
        const last = sliced[sliced.length - 1];
        const withOrigin =
          last && last.filePath === fromFile && last.line === fromLine
            ? sliced
            : [...sliced, { filePath: fromFile, line: fromLine, column: 1 }];
        const targetEntry = {
          filePath: loc.filePath,
          line: loc.startLine,
          column: loc.startColumn,
        };
        const nextStack = [...withOrigin, targetEntry].slice(-50);
        return { stack: nextStack, index: nextStack.length - 1 };
      });

      if (loc.filePath === activeFile) {
        triggerFocus(loc.startLine, loc.startColumn);
      } else {
        await loadFile(activeProject.id, loc.filePath, loc.startLine, loc.startColumn, false);
      }
    },
    [activeProject, activeFile, loadFile, triggerFocus]
  );

  const handleGoBack = useCallback(async () => {
    if (!activeProject || navState.index <= 0) return;
    const prevIdx = navState.index - 1;
    const entry = navState.stack[prevIdx];
    setNavState((prev) => ({ ...prev, index: prevIdx }));
    if (entry.filePath === activeFile) {
      triggerFocus(entry.line, entry.column);
    } else {
      await loadFile(activeProject.id, entry.filePath, entry.line, entry.column, false);
    }
  }, [activeProject, activeFile, navState, loadFile, triggerFocus]);

  const handleGoForward = useCallback(async () => {
    if (!activeProject || navState.index >= navState.stack.length - 1) return;
    const nextIdx = navState.index + 1;
    const entry = navState.stack[nextIdx];
    setNavState((prev) => ({ ...prev, index: nextIdx }));
    if (entry.filePath === activeFile) {
      triggerFocus(entry.line, entry.column);
    } else {
      await loadFile(activeProject.id, entry.filePath, entry.line, entry.column, false);
    }
  }, [activeProject, activeFile, navState, loadFile, triggerFocus]);

  const handleFindReferences = useCallback(
    async (filePath: string, line: number, column: number, symbolLabel: string) => {
      if (!activeProject) return;
      setRefsState({
        open: true,
        title: `引用: ${symbolLabel}`,
        locations: [],
        loading: true,
      });
      try {
        const res = await api.lspReferences(activeProject.id, filePath, line, column);
        setRefsState({
          open: true,
          title: `引用: ${symbolLabel}`,
          locations: res.locations,
          loading: false,
        });
      } catch (err) {
        setRefsState((prev) => ({ ...prev, loading: false }));
        setErrorBanner((err as Error).message);
      }
    },
    [activeProject]
  );

  const handleCreateDepGraph = async (opts: { guideId?: string; entryFile?: string }) => {
    if (!activeProject) return;
    setGeneratingDiagram(true);
    setDiagramStatus('生成 AST 依赖图...');
    setErrorBanner(null);
    try {
      const res = await api.createDepGraphDiagram(activeProject.id, opts);
      setDiagrams((prev) => [res.diagram, ...prev.filter((d) => d.id !== res.diagram.id)]);
      setRightTab('diagrams');
    } catch (err) {
      setErrorBanner((err as Error).message);
    } finally {
      setGeneratingDiagram(false);
      setDiagramStatus(null);
    }
  };

  const handleGenerateAiDiagram = async (opts: {
    topic: string;
    kind: Exclude<DiagramKind, 'dep_graph'>;
  }) => {
    if (!activeProject) return;
    setGeneratingDiagram(true);
    setDiagramStatus('准备源码地图...');
    setErrorBanner(null);
    try {
      await api.generateDiagramStream(
        activeProject.id,
        { topic: opts.topic, kind: opts.kind, model },
        (ev) => {
          if (ev.type === 'step') {
            setDiagramStatus(
              ev.stepType === 'ast_scan'
                ? '扫描 AST 依赖图...'
                : `agy 绘制中 (${ev.stepType ?? 'step'})...`
            );
          } else if (ev.type === 'error' && ev.message) {
            setErrorBanner(ev.message);
          }
        }
      );
    } catch (err) {
      setErrorBanner((err as Error).message);
    } finally {
      setGeneratingDiagram(false);
      setDiagramStatus(null);
    }
  };

  const handleDeleteDiagram = async (id: string) => {
    try {
      await api.deleteDiagram(id);
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleJumpDiagramLink = (link: DiagramNodeLink) => {
    void handleNavigateLocation(
      {
        filePath: link.filePath,
        isExternal: false,
        startLine: link.line ?? 1,
        startColumn: 1,
        endLine: link.line ?? 1,
        endColumn: 1,
      },
      activeFile ?? link.filePath,
      focusTarget?.line ?? 1
    );
  };

  const handlePinCommit = async () => {
    if (!activeProject) return;
    try {
      const res = await api.pinCommit(activeProject.id);
      setActiveProject(res.project);
      setGitInfo(res.gitInfo);
      setCommitChanged(res.commitChanged);
      const { exact, relocated, stale } = res.reanchorSummary;
      setErrorBanner(null);
      setNoticeBanner(
        `已校准至 ${res.gitInfo.commit ?? 'HEAD'}：精确 ${exact} / 自动重定位 ${relocated} / 需核对 ${stale}`
      );
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleClearTrail = async () => {
    if (!activeProject) return;
    try {
      await api.clearTrail(activeProject.id);
      setTrail([]);
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleJumpTrail = (entry: ReadingTrailEntry) => {
    if (!activeProject) return;
    if (entry.filePath === activeFile) {
      triggerFocus(entry.line);
    } else {
      void loadFile(activeProject.id, entry.filePath, entry.line, 1, false);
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
          {gitInfo?.commit && (
            <button
              type="button"
              className="btn"
              style={{
                fontSize: 11.5,
                padding: '3px 8px',
                borderColor: commitChanged ? 'var(--amber)' : undefined,
                color: commitChanged ? 'var(--amber)' : 'var(--text-muted)',
              }}
              onClick={() => void handlePinCommit()}
              title={
                commitChanged
                  ? `项目基线 commit (${activeProject?.pinnedCommit}) 与当前 HEAD (${gitInfo.commit}) 不一致，点击同步并重定位所有注释`
                  : `当前基线 ${gitInfo.branch ?? ''}@${gitInfo.commit}，点击可批量校准所有注释行号`
              }
            >
              <GitCommitHorizontal size={13} />
              {gitInfo.branch ? `${gitInfo.branch}@` : ''}
              {gitInfo.commit}
              {commitChanged ? ' (点击校准注释)' : ''}
            </button>
          )}
          {noticeBanner && !errorBanner && (
            <span
              style={{
                color: 'var(--green)',
                fontSize: 12,
                maxWidth: 320,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={noticeBanner}
            >
              {noticeBanner}
            </span>
          )}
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
                className={`tab-btn ${leftTab === 'outline' ? 'active' : ''}`}
                onClick={() => setLeftTab('outline')}
              >
                <ListTree size={14} />
                大纲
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
                序列 ({plans.length})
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
              {leftTab === 'outline' && (
                <OutlinePanel
                  filePath={activeFile}
                  symbols={outlineSymbols}
                  loading={outlineLoading}
                  onJumpToLine={(ln) => triggerFocus(ln)}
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
                  onCreateDiagram={(guideId) => void handleCreateDepGraph({ guideId })}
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

          {/* Center Pane: Monaco Code Viewer + Inline Virtual Annotations + References Tray */}
          <section className="pane">
            <div style={{ flex: 1, minHeight: 0 }}>
              <CodeViewer
                projectId={activeProject.id}
                filePath={activeFile}
                content={fileContent}
                annotations={fileAnnotations}
                focusTarget={focusTarget}
                annotating={annotating}
                canGoBack={navState.index > 0}
                canGoForward={navState.index < navState.stack.length - 1}
                trail={trail}
                onGoBack={() => void handleGoBack()}
                onGoForward={() => void handleGoForward()}
                onJumpTrail={handleJumpTrail}
                onClearTrail={() => void handleClearTrail()}
                onNavigateLocation={(loc, fromF, fromL) => {
                  if (activeProject && !loc.isExternal) {
                    void recordTrail(activeProject.id, loc.filePath, loc.startLine, 'definition');
                  }
                  void handleNavigateLocation(loc, fromF, fromL);
                }}
                onFindReferences={(fp, ln, col, sym) =>
                  void handleFindReferences(fp, ln, col, sym)
                }
                onNotify={(msg) => setNoticeBanner(msg)}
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
            </div>
            {refsState.open && (
              <ReferencesTray
                title={refsState.title}
                locations={refsState.locations}
                loading={refsState.loading}
                onSelectLocation={(loc) =>
                  void handleNavigateLocation(
                    loc,
                    activeFile ?? loc.filePath,
                    focusTarget?.line ?? 1
                  )
                }
                onClose={() => setRefsState((prev) => ({ ...prev, open: false }))}
              />
            )}
          </section>

          {/* Right Pane: Selection Q&A + File Annotations + Mermaid Diagrams */}
          <section className="pane pane-right">
            <QaDrawer
              activeTab={rightTab}
              onTabChange={setRightTab}
              diagramCount={diagrams.length}
              diagramSlot={
                <DiagramPanel
                  diagrams={diagrams}
                  fileGuides={fileGuides}
                  activeFile={activeFile}
                  generating={generatingDiagram}
                  genStatus={diagramStatus}
                  onCreateDepGraph={(o) => void handleCreateDepGraph(o)}
                  onGenerateAiDiagram={(o) => void handleGenerateAiDiagram(o)}
                  onDeleteDiagram={(id) => void handleDeleteDiagram(id)}
                  onJumpToLink={handleJumpDiagramLink}
                />
              }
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
              onJumpToLine={(ln) => triggerFocus(ln)}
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
