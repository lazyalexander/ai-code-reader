import {
  Compass,
  ExternalLink,
  FolderGit2,
  FolderPlus,
  GitCommitHorizontal,
  Keyboard,
  ListTree,
  Lock,
  LockOpen,
  Moon,
  PanelLeft,
  PanelRight,
  Plus,
  RefreshCw,
  Search as SearchIcon,
  Sun,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { CodeViewer, type CodeSelection, type FocusTarget } from './components/CodeViewer';
import { CurriculumPanel, type AskQuestionPayload } from './components/CurriculumPanel';
import { DiagramPanel } from './components/DiagramPanel';
import { FileTree } from './components/FileTree';
import { GlossLogo } from './components/GlossLogo';
import { OutlinePanel } from './components/OutlinePanel';
import { ProjectOverview } from './components/ProjectOverview';
import { QaDrawer, type RightPaneTab } from './components/QaDrawer';
import { QuickOpenModal } from './components/QuickOpenModal';
import { ReferencesTray } from './components/ReferencesTray';
import { SearchPanel } from './components/SearchPanel';
import { ShortcutsModal } from './components/ShortcutsModal';
import {
  apiUrl,
  isTauriDesktop,
  listenDesktopMenuEvents,
  openDesktopWindow,
  pickDesktopDirectory,
} from './desktop';
import {
  buildWindowUrlSearch,
  filterEnabledOverlayAnnotations,
  isEditableTarget,
  loadWindowSessionState,
  parseWindowUrlSearch,
  saveWindowSessionState,
  type WindowUrlState,
} from './helpers';
import {
  addCustomModel,
  loadCustomModels,
  loadDeepModel,
  loadFastModel,
  saveDeepModel,
  saveFastModel,
} from './models';
import { buildFileBadges } from './readingStatus';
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
  OverlayLayer,
  PlanStep,
  Project,
  ProjectBundle,
  QaMessage,
  ReadingPlan,
  ReadingTrailEntry,
  ServerLiveEvent,
  StepStatus,
  TrailSource,
  WorkspaceRepo,
} from './types';

interface ToastNotice {
  text: string;
  action?: { label: string; onClick: () => void };
  durationMs?: number;
}

const DEFAULT_REPO_HINT = '';

export function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  const [repoPathInput, setRepoPathInput] = useState(DEFAULT_REPO_HINT);

  const [leftTab, setLeftTab] = useState<'tree' | 'outline' | 'guide' | 'search'>('tree');
  const [showOverview, setShowOverview] = useState(false);
  const [activeRouteKey, setActiveRouteKey] = useState('');
  const [draftPrompt, setDraftPrompt] = useState<{ text: string; seq: number } | null>(null);
  const draftSeqRef = useRef(0);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [leftWidth, setLeftWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem('codereader.leftWidth'));
      return Number.isFinite(saved) && saved >= 220 && saved <= 520 ? saved : 310;
    } catch {
      return 310;
    }
  });
  const [rightWidth, setRightWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem('codereader.rightWidth'));
      return Number.isFinite(saved) && saved >= 280 && saved <= 680 ? saved : 380;
    } catch {
      return 380;
    }
  });
  const [draggingSide, setDraggingSide] = useState<'left' | 'right' | null>(null);
  const [showRepoPopover, setShowRepoPopover] = useState(false);
  const [workspaceRoots, setWorkspaceRoots] = useState<string[]>([]);
  const [workspaceRepos, setWorkspaceRepos] = useState<WorkspaceRepo[]>([]);
  const [newRootInput, setNewRootInput] = useState('');
  const [scanningRepos, setScanningRepos] = useState(false);
  const windowSyncReadyRef = useRef(false);

  const [openFiles, setOpenFiles] = useState<string[]>([]);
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
  const navStateRef = useRef(navState);
  navStateRef.current = navState;
  const activeProjectIdRef = useRef<string | null>(null);
  activeProjectIdRef.current = activeProject?.id ?? null;
  const activeFileRef = useRef<string | null>(null);
  activeFileRef.current = activeFile;
  const projectReqSeqRef = useRef(0);
  const fileReqSeqRef = useRef(0);
  const filesReqSeqRef = useRef(0);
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
  const annotationsRef = useRef<Annotation[]>([]);
  annotationsRef.current = annotations;
  const [overlays, setOverlays] = useState<OverlayLayer[]>([]);
  const [viewCommit, setViewCommit] = useState<string | null>(null);
  const viewCommitRef = useRef<string | null>(null);
  viewCommitRef.current = viewCommit;
  const [exportWarning, setExportWarning] = useState<string | null>(null);
  const [qaMessages, setQaMessages] = useState<QaMessage[]>([]);
  const [selection, setSelection] = useState<CodeSelection | null>(null);

  const [fastModel, setFastModel] = useState<string>(() => loadFastModel());
  const [model, setModel] = useState<string>(() => loadDeepModel());
  const [customModels, setCustomModels] = useState<string[]>(() => loadCustomModels());
  const [repoFiles, setRepoFiles] = useState<string[]>([]);
  const [repoFilesLoading, setRepoFilesLoading] = useState(false);
  const [quickOpenVisible, setQuickOpenVisible] = useState(false);
  const [shortcutsVisible, setShortcutsVisible] = useState(false);

  const handleFastModelChange = useCallback((m: string) => {
    setFastModel(m);
    saveFastModel(m);
  }, []);

  const handleDeepModelChange = useCallback((m: string) => {
    setModel(m);
    saveDeepModel(m);
  }, []);

  const handleAddCustomModel = useCallback((m: string) => {
    setCustomModels(addCustomModel(m));
  }, []);

  const loadRepoFiles = useCallback(async (projectId: string) => {
    const reqSeq = ++filesReqSeqRef.current;
    setRepoFiles([]);
    setRepoFilesLoading(true);
    try {
      const res = await api.listFiles(projectId);
      if (filesReqSeqRef.current === reqSeq && activeProjectIdRef.current === projectId) {
        setRepoFiles(res.files);
      }
    } catch {
      if (filesReqSeqRef.current === reqSeq && activeProjectIdRef.current === projectId) {
        setRepoFiles([]);
      }
    } finally {
      if (filesReqSeqRef.current === reqSeq) {
        setRepoFilesLoading(false);
      }
    }
  }, []);

  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return window.localStorage.getItem('gloss.theme') === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem('gloss.theme', theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const [liveConnected, setLiveConnected] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [noticeBanner, setNoticeBanner] = useState<ToastNotice | null>(null);

  const notify = useCallback(
    (text: string, action?: { label: string; onClick: () => void }, durationMs = 3500) => {
      setNoticeBanner({ text, action, durationMs });
    },
    []
  );

  const [computingGuide, setComputingGuide] = useState(false);
  const [computingTopicGuide, setComputingTopicGuide] = useState(false);
  const [topicGuideStatus, setTopicGuideStatus] = useState<string | null>(null);
  const [enrichingGuide, setEnrichingGuide] = useState(false);
  const [generatingPlan, setGeneratingPlan] = useState(false);
  const [planStreamText, setPlanStreamText] = useState('');
  const [planStatus, setPlanStatus] = useState<string | null>(null);
  const planAbortRef = useRef<AbortController | null>(null);
  const plansRef = useRef<ReadingPlan[]>([]);
  plansRef.current = plans;
  const planSavedDuringGenRef = useRef(false);
  const [annotating, setAnnotating] = useState(false);
  const annotateAbortRef = useRef<AbortController | null>(null);
  const enrichAbortRef = useRef<AbortController | null>(null);
  const topicAbortRef = useRef<AbortController | null>(null);
  const diagramAbortRef = useRef<AbortController | null>(null);
  const [asking, setAsking] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [streamingStatus, setStreamingStatus] = useState<string | null>(null);
  const askAbortRef = useRef<AbortController | null>(null);
  const contextSyncTimerRef = useRef<number | null>(null);

  const abortInFlightStreams = useCallback(() => {
    planAbortRef.current?.abort();
    planAbortRef.current = null;
    askAbortRef.current?.abort();
    askAbortRef.current = null;
    annotateAbortRef.current?.abort();
    annotateAbortRef.current = null;
    enrichAbortRef.current?.abort();
    enrichAbortRef.current = null;
    topicAbortRef.current?.abort();
    topicAbortRef.current = null;
    diagramAbortRef.current?.abort();
    diagramAbortRef.current = null;
    if (contextSyncTimerRef.current) {
      window.clearTimeout(contextSyncTimerRef.current);
      contextSyncTimerRef.current = null;
    }
    setGeneratingPlan(false);
    setPlanStatus(null);
    setPlanStreamText('');
    setAsking(false);
    setStreamingText('');
    setStreamingStatus(null);
    setAnnotating(false);
    setEnrichingGuide(false);
    setComputingTopicGuide(false);
    setTopicGuideStatus(null);
    setGeneratingDiagram(false);
    setDiagramStatus(null);
  }, []);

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
      trailSource: TrailSource = 'file_tree',
      commitOverride?: string | null
    ) => {
      const reqSeq = ++fileReqSeqRef.current;
      try {
        const targetCommit = commitOverride !== undefined ? commitOverride : viewCommitRef.current;
        const res = await api.getFile(projectId, filePath, targetCommit);
        if (fileReqSeqRef.current !== reqSeq || activeProjectIdRef.current !== projectId) return;
        const resolvedPath = res.file.path || filePath;
        setShowOverview(false);
        if (activeFileRef.current !== resolvedPath) {
          setSelection(null);
        }
        setActiveFile(resolvedPath);
        setOpenFiles((prev) =>
          prev.includes(resolvedPath) ? prev : [...prev, resolvedPath].slice(-12)
        );
        setFileContent(res.file.content);
        // Merge re-anchored annotations (with anchorStatus) back into state
        setAnnotations((prev) => {
          const others = prev.filter((a) => a.filePath !== resolvedPath);
          return [...others, ...res.annotations];
        });
        if (line !== undefined) {
          triggerFocus(line, column ?? 1);
        } else {
          setFocusTarget(null);
        }
        setErrorBanner(null);

        if (recordHistory) {
          const entry = { filePath: resolvedPath, line: line ?? 1, column: column ?? 1 };
          setNavState((prev) => {
            const sliced = prev.stack.slice(0, prev.index + 1);
            const last = sliced[sliced.length - 1];
            if (last && last.filePath === entry.filePath && last.line === entry.line) {
              return prev;
            }
            const nextStack = [...sliced, entry].slice(-50);
            return { stack: nextStack, index: nextStack.length - 1 };
          });
          void recordTrail(projectId, resolvedPath, line ?? 1, trailSource);
        }

        if (document.hasFocus()) {
          await api.updateContext(projectId, { activeFile: resolvedPath }).catch(() => {});
        }
      } catch (err) {
        if (fileReqSeqRef.current === reqSeq && activeProjectIdRef.current === projectId) {
          setErrorBanner((err as Error).message);
        }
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

  const applyProjectBundle = useCallback(
    async (bundle: ProjectBundle, reqSeq: number, urlOverride?: WindowUrlState) => {
      abortInFlightStreams();
      fileReqSeqRef.current += 1;
      activeProjectIdRef.current = bundle.project.id;

      const sessionState = loadWindowSessionState(window.sessionStorage);
      const sessionMem = sessionState.byProject[bundle.project.id];
      const restoredTabs = sessionMem?.openFiles ?? [];

      setActiveProject(bundle.project);
      setRepoPathInput(bundle.project.rootPath);
      setShowRepoPopover(false);
      setOpenFiles(restoredTabs);
      setActiveFile(null);
      setFileContent('');
      setFocusTarget(null);
      setSelection(null);
      setExportWarning(null);
      setDraftPrompt(null);
      setSuggestedEntries([]);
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
      setOverlays(bundle.overlays ?? []);
      setQaMessages(bundle.qaMessages);

      const defaultRouteKey =
        bundle.plans.length > 0
          ? `plan:${bundle.plans[0].id}`
          : (bundle.fileGuides ?? []).length > 0
          ? `guide:${bundle.fileGuides[0].id}`
          : '';
      setActiveRouteKey(sessionMem?.activeRouteKey ?? defaultRouteKey);
      setActiveStepId(
        sessionMem?.activeStepId !== undefined
          ? sessionMem.activeStepId
          : bundle.context?.activeStepId ?? null
      );

      api
        .getFileGuides(bundle.project.id)
        .then((res) => {
          if (activeProjectIdRef.current === bundle.project.id) {
            setSuggestedEntries(res.suggestedEntries);
          }
        })
        .catch(() => {});
      void loadRepoFiles(bundle.project.id);

      const targetCommit = urlOverride?.filePath
        ? urlOverride.commit ?? null
        : urlOverride?.overview
        ? null
        : sessionMem?.viewCommit ?? null;
      setViewCommit(targetCommit);

      if (urlOverride?.overview) {
        setShowOverview(true);
      } else if (urlOverride?.filePath) {
        await loadFile(
          bundle.project.id,
          urlOverride.filePath,
          urlOverride.line,
          1,
          true,
          'file_tree',
          targetCommit
        );
      } else if (sessionMem?.showOverview) {
        setShowOverview(true);
      } else if (sessionMem?.activeFile) {
        await loadFile(
          bundle.project.id,
          sessionMem.activeFile,
          sessionMem.focusLine,
          1,
          true,
          'file_tree',
          targetCommit
        );
      } else if (bundle.context?.activeFile) {
        await loadFile(
          bundle.project.id,
          bundle.context.activeFile,
          bundle.context?.startLine ?? undefined,
          1,
          true,
          'file_tree',
          null
        );
      } else if (projectReqSeqRef.current === reqSeq) {
        setShowOverview(true);
      }

      if (projectReqSeqRef.current === reqSeq) {
        windowSyncReadyRef.current = true;
      }
    },
    [abortInFlightStreams, loadFile, loadRepoFiles]
  );

  const openProjectById = useCallback(
    async (projectId: string, urlOverride?: WindowUrlState) => {
      const reqSeq = ++projectReqSeqRef.current;
      const bundle = await api.getProject(projectId);
      if (projectReqSeqRef.current !== reqSeq) return;
      await applyProjectBundle(bundle, reqSeq, urlOverride);
    },
    [applyProjectBundle]
  );

  const refreshWorkspaceRepos = useCallback(async () => {
    setScanningRepos(true);
    try {
      const res = await api.getWorkspaceRepos();
      setWorkspaceRoots(res.workspaceRoots);
      setWorkspaceRepos(res.repos);
    } catch {
      // ignore non-blocking workspace scan error
    } finally {
      setScanningRepos(false);
    }
  }, []);

  // Initial load: restore window-specific project & file from URL query -> sessionStorage -> server default
  useEffect(() => {
    const urlState = parseWindowUrlSearch(window.location.search);
    const winSession = loadWindowSessionState(window.sessionStorage);
    void refreshWorkspaceRepos();
    api
      .listProjects()
      .then(async (res) => {
        setProjects(res.projects);
        const targetId =
          (urlState.projectId && res.projects.some((p) => p.id === urlState.projectId)
            ? urlState.projectId
            : undefined) ??
          (winSession.activeProjectId &&
          res.projects.some((p) => p.id === winSession.activeProjectId)
            ? winSession.activeProjectId
            : undefined) ??
          res.projects[0]?.id;

        if (targetId) {
          await openProjectById(targetId, urlState);
        } else {
          windowSyncReadyRef.current = true;
        }
      })
      .catch((err: Error) => {
        windowSyncReadyRef.current = true;
        setErrorBanner(err.message);
      });
  }, [openProjectById, refreshWorkspaceRepos]);

  // Keep current window URL, sessionStorage, and tab title synced independently across windows
  useEffect(() => {
    if (!windowSyncReadyRef.current || !activeProject) return;
    const nextSearch = buildWindowUrlSearch({
      projectId: activeProject.id,
      filePath: showOverview ? undefined : activeFile ?? undefined,
      line: showOverview ? undefined : focusTarget?.line,
      commit: showOverview ? undefined : viewCommit ?? undefined,
      overview: showOverview ? true : undefined,
    });
    const nextUrl = `${window.location.pathname}${nextSearch}`;
    if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
      window.history.replaceState(null, '', nextUrl);
    }
    const prev = loadWindowSessionState(window.sessionStorage);
    saveWindowSessionState(window.sessionStorage, {
      activeProjectId: activeProject.id,
      byProject: {
        ...prev.byProject,
        [activeProject.id]: {
          openFiles,
          activeFile,
          showOverview,
          viewCommit,
          focusLine: focusTarget?.line,
          activeRouteKey,
          activeStepId,
        },
      },
    });
    const shortFile = activeFile ? activeFile.split('/').pop() : null;
    document.title =
      shortFile && !showOverview
        ? `${shortFile} · ${activeProject.name} — Gloss`
        : `${activeProject.name} — Gloss`;
  }, [
    activeProject,
    activeFile,
    focusTarget?.line,
    viewCommit,
    showOverview,
    openFiles,
    activeRouteKey,
    activeStepId,
  ]);

  // Live SSE sync for MCP & REST changes
  useEffect(() => {
    if (!activeProject) return;
    const es = new EventSource(apiUrl(`/api/events?projectId=${encodeURIComponent(activeProject.id)}`));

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
          planSavedDuringGenRef.current = true;
          setPlans((prev) => {
            const rest = prev.filter((p) => p.id !== ev.plan.id);
            return [ev.plan, ...rest];
          });
          setActiveRouteKey(`plan:${ev.plan.id}`);
          setLeftTab('guide');
          notify(`已生成阅读序列：${ev.plan.title}`);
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
              copy[idx] = {
                ...ev.annotation,
                anchorStatus: ev.annotation.anchorStatus ?? prev[idx].anchorStatus,
              };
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
          setActiveRouteKey(`guide:${ev.guide.id}`);
          setLeftTab('guide');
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
          setRightOpen(true);
          setRightTab('diagrams');
        } else if (ev.type === 'diagram_deleted') {
          setDiagrams((prev) => prev.filter((d) => d.id !== ev.diagramId));
        } else if (ev.type === 'overlays_changed') {
          setOverlays(ev.overlays);
          setAnnotations((prev) => filterEnabledOverlayAnnotations(prev, ev.overlays));
        }
      } catch {
        // ignore malformed event
      }
    };

    return () => {
      es.close();
      setLiveConnected(false);
    };
  }, [activeProject, notify]);

  // Debounced sync of Monaco selection to backend context (for MCP get_reader_context)
  const handleSelectionChange = useCallback(
    (sel: CodeSelection | null) => {
      setSelection(sel);
      if (!activeProject) return;
      if (contextSyncTimerRef.current) {
        window.clearTimeout(contextSyncTimerRef.current);
      }
      contextSyncTimerRef.current = window.setTimeout(() => {
        if (!document.hasFocus()) return;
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

  const openRepoByPath = async (targetPath: string) => {
    const trimmed = targetPath.trim();
    if (!trimmed) return;
    const reqSeq = ++projectReqSeqRef.current;
    try {
      setErrorBanner(null);
      const bundle = await api.openProject(trimmed);
      if (projectReqSeqRef.current !== reqSeq) return;
      const list = await api.listProjects();
      if (projectReqSeqRef.current !== reqSeq) return;
      setProjects(list.projects);
      await applyProjectBundle(bundle, reqSeq);
      void refreshWorkspaceRepos();
    } catch (err) {
      if (projectReqSeqRef.current === reqSeq) {
        setErrorBanner((err as Error).message);
      }
    }
  };

  const handleOpenRepo = async (e: React.FormEvent) => {
    e.preventDefault();
    await openRepoByPath(repoPathInput);
  };

  const handleAddWorkspaceRoot = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newRootInput.trim();
    if (!trimmed) return;
    try {
      const res = await api.updateSettings({
        workspaceRoots: [...workspaceRoots, trimmed],
      });
      setWorkspaceRoots(res.settings.workspaceRoots);
      setNewRootInput('');
      await refreshWorkspaceRepos();
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleRemoveWorkspaceRoot = async (rootToRemove: string) => {
    try {
      const res = await api.updateSettings({
        workspaceRoots: workspaceRoots.filter((r) => r !== rootToRemove),
      });
      setWorkspaceRoots(res.settings.workspaceRoots);
      await refreshWorkspaceRepos();
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleOpenInNewWindow = useCallback(
    async (opts: {
      projectId?: string | null;
      rootPath?: string;
      filePath?: string | null;
      line?: number;
      commit?: string | null;
    }) => {
      if (opts.projectId) {
        const qs = buildWindowUrlSearch({
          projectId: opts.projectId,
          filePath: opts.filePath ?? undefined,
          line: opts.line,
          commit: opts.commit ?? undefined,
        });
        await openDesktopWindow(qs);
        return;
      }
      if (!opts.rootPath) return;
      const win = isTauriDesktop() ? null : window.open('about:blank', '_blank');
      try {
        const bundle = await api.openProject(opts.rootPath);
        const list = await api.listProjects();
        setProjects(list.projects);
        void refreshWorkspaceRepos();
        const qs = buildWindowUrlSearch({ projectId: bundle.project.id });
        if (isTauriDesktop()) {
          await openDesktopWindow(qs);
        } else {
          const targetUrl = `${window.location.pathname}${qs}`;
          if (win) win.location.replace(targetUrl);
          else window.open(targetUrl, '_blank');
        }
      } catch (err) {
        win?.close();
        setErrorBanner((err as Error).message);
      }
    },
    [refreshWorkspaceRepos]
  );

  // Desktop menu bar events (Cmd+N new window, Cmd+O open repository)
  useEffect(() => {
    let cleanup = () => {};
    void listenDesktopMenuEvents({
      onNewWindow: () => {
        void handleOpenInNewWindow({
          projectId: activeProject?.id,
          filePath: showOverview ? null : activeFile,
          line: focusTarget?.line,
          commit: showOverview ? null : viewCommit,
        });
      },
      onOpenRepo: () => {
        setShowRepoPopover(true);
        void refreshWorkspaceRepos();
      },
    }).then((fn) => {
      cleanup = fn;
    });
    return () => cleanup();
  }, [activeProject?.id, activeFile, focusTarget?.line, viewCommit, showOverview, handleOpenInNewWindow, refreshWorkspaceRepos]);

  const handleGeneratePlan = async (topicPrompt: string) => {
    if (!activeProject) return;
    planAbortRef.current?.abort();
    const ac = new AbortController();
    planAbortRef.current = ac;

    const prevTopId = plansRef.current[0]?.id ?? null;
    const prevLen = plansRef.current.length;
    planSavedDuringGenRef.current = false;
    let hadError = false;

    setGeneratingPlan(true);
    setErrorBanner(null);
    setPlanStreamText('');
    setPlanStatus('agy 正在探索仓库并生成阅读序列...');
    try {
      await api.askStream(
        activeProject.id,
        {
          action: 'plan',
          prompt: topicPrompt,
          model,
        },
        (ev) => {
          if (planAbortRef.current !== ac) return;
          if (ev.type === 'step') {
            setPlanStatus(`执行阶段：${ev.stepType ?? 'tool'}${ev.state ? ` (${ev.state})` : ''}`);
          } else if (ev.type === 'delta' && ev.text) {
            setPlanStreamText((prev) => prev + ev.text);
          } else if (ev.type === 'error' && ev.message) {
            hadError = true;
            setErrorBanner(ev.message);
          }
        },
        ac.signal
      );

      if (!ac.signal.aborted && !hadError && planAbortRef.current === ac) {
        await new Promise((r) => window.setTimeout(r, 150));
        if (planAbortRef.current !== ac) return;
        const saved =
          planSavedDuringGenRef.current ||
          plansRef.current.length > prevLen ||
          (plansRef.current[0]?.id ?? null) !== prevTopId;
        if (!saved) {
          setErrorBanner('agy 未保存阅读序列，请重试或换用更强模型');
        }
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError' && planAbortRef.current === ac) {
        setErrorBanner((err as Error).message);
      }
    } finally {
      if (planAbortRef.current === ac) {
        setGeneratingPlan(false);
        setPlanStatus(null);
        setPlanStreamText('');
        planAbortRef.current = null;
      }
    }
  };

  const handleAnnotateSelection = async (sel: CodeSelection) => {
    if (!activeProject) return;
    annotateAbortRef.current?.abort();
    const ac = new AbortController();
    annotateAbortRef.current = ac;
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
          if (annotateAbortRef.current === ac && ev.type === 'error' && ev.message) {
            setErrorBanner(ev.message);
          }
        },
        ac.signal
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError' && annotateAbortRef.current === ac) {
        setErrorBanner((err as Error).message);
      }
    } finally {
      if (annotateAbortRef.current === ac) {
        setAnnotating(false);
        annotateAbortRef.current = null;
      }
    }
  };

  const handleAsk = async (question: string) => {
    if (!activeProject) return;
    askAbortRef.current?.abort();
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
          if (askAbortRef.current !== ac) return;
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
      if ((err as Error).name !== 'AbortError' && askAbortRef.current === ac) {
        setErrorBanner((err as Error).message);
      }
    } finally {
      if (askAbortRef.current === ac) {
        setAsking(false);
        setStreamingText('');
        setStreamingStatus(null);
        askAbortRef.current = null;
      }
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

  const handleUpdateAnnotation = useCallback(
    async (id: string, patch: { title: string; contentMd: string }) => {
      try {
        const res = await api.updateAnnotation(id, patch);
        setAnnotations((prev) =>
          prev.map((a) =>
            a.id === res.annotation.id
              ? { ...res.annotation, anchorStatus: a.anchorStatus }
              : a
          )
        );
        notify('注释已更新');
      } catch (err) {
        setErrorBanner((err as Error).message);
        throw err;
      }
    },
    [notify]
  );

  const handleDeleteAnnotation = useCallback(
    async (id: string) => {
      const target = annotationsRef.current.find((a) => a.id === id) ?? null;
      try {
        await api.deleteAnnotation(id);
        setAnnotations((prev) => prev.filter((a) => a.id !== id));
        if (target) {
          notify(
            `已删除注释「${target.title}」`,
            {
              label: '撤销',
              onClick: () => {
                void api
                  .createAnnotation(target.projectId, {
                    filePath: target.filePath,
                    symbolName: target.symbolName,
                    startLine: target.startLine,
                    endLine: target.endLine,
                    codeSnippet: target.codeSnippet,
                    title: target.title,
                    contentMd: target.contentMd,
                    sourceType: target.sourceType,
                  })
                  .then(() => notify(`已恢复注释「${target.title}」`))
                  .catch((err: Error) => setErrorBanner(err.message));
              },
            },
            6000
          );
        }
      } catch (err) {
        setErrorBanner((err as Error).message);
      }
    },
    [notify]
  );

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
      setActiveRouteKey(`guide:${res.guide.id}`);
    } catch (err) {
      setErrorBanner((err as Error).message);
    } finally {
      setComputingGuide(false);
    }
  };

  const handleEnrichGuide = async (guideId: string) => {
    enrichAbortRef.current?.abort();
    const ac = new AbortController();
    enrichAbortRef.current = ac;
    setEnrichingGuide(true);
    setErrorBanner(null);
    try {
      await api.enrichFileGuideStream(
        guideId,
        model,
        (ev) => {
          if (enrichAbortRef.current === ac && ev.type === 'error' && ev.message) {
            setErrorBanner(ev.message);
          }
        },
        ac.signal
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError' && enrichAbortRef.current === ac) {
        setErrorBanner((err as Error).message);
      }
    } finally {
      if (enrichAbortRef.current === ac) {
        setEnrichingGuide(false);
        enrichAbortRef.current = null;
      }
    }
  };

  const handleComputeTopicGuide = async (opts: {
    topic: string;
    mode: GuideMode;
    scopePrefix?: string;
  }) => {
    if (!activeProject) return;
    topicAbortRef.current?.abort();
    const ac = new AbortController();
    topicAbortRef.current = ac;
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
          if (topicAbortRef.current !== ac) return;
          if (ev.type === 'step') {
            setTopicGuideStatus(
              ev.stepType === 'ast_scan'
                ? '正在扫描 Python AST 依赖图...'
                : `agy 调研中 (${ev.stepType ?? 'step'})...`
            );
          } else if (ev.type === 'error' && ev.message) {
            setErrorBanner(ev.message);
          }
        },
        ac.signal
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError' && topicAbortRef.current === ac) {
        setErrorBanner((err as Error).message);
      }
    } finally {
      if (topicAbortRef.current === ac) {
        setComputingTopicGuide(false);
        setTopicGuideStatus(null);
        topicAbortRef.current = null;
      }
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
        notify(`外部库位置: ${loc.filePath}:${loc.startLine}`);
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
        setShowOverview(false);
        triggerFocus(loc.startLine, loc.startColumn);
      } else {
        await loadFile(activeProject.id, loc.filePath, loc.startLine, loc.startColumn, false);
      }
    },
    [activeProject, activeFile, loadFile, triggerFocus, notify]
  );

  const handleGoBack = useCallback(async () => {
    const nav = navStateRef.current;
    if (!activeProject || nav.index <= 0) return;
    const prevIdx = nav.index - 1;
    const entry = nav.stack[prevIdx];
    setNavState((prev) => ({ ...prev, index: prevIdx }));
    if (entry.filePath === activeFile) {
      setShowOverview(false);
      triggerFocus(entry.line, entry.column);
    } else {
      await loadFile(activeProject.id, entry.filePath, entry.line, entry.column, false);
    }
  }, [activeProject, activeFile, loadFile, triggerFocus]);

  const handleGoForward = useCallback(async () => {
    const nav = navStateRef.current;
    if (!activeProject || nav.index >= nav.stack.length - 1) return;
    const nextIdx = nav.index + 1;
    const entry = nav.stack[nextIdx];
    setNavState((prev) => ({ ...prev, index: nextIdx }));
    if (entry.filePath === activeFile) {
      setShowOverview(false);
      triggerFocus(entry.line, entry.column);
    } else {
      await loadFile(activeProject.id, entry.filePath, entry.line, entry.column, false);
    }
  }, [activeProject, activeFile, loadFile, triggerFocus]);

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
      setRightOpen(true);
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
    diagramAbortRef.current?.abort();
    const ac = new AbortController();
    diagramAbortRef.current = ac;
    setGeneratingDiagram(true);
    setDiagramStatus('准备源码地图...');
    setErrorBanner(null);
    try {
      await api.generateDiagramStream(
        activeProject.id,
        { topic: opts.topic, kind: opts.kind, model },
        (ev) => {
          if (diagramAbortRef.current !== ac) return;
          if (ev.type === 'step') {
            setDiagramStatus(
              ev.stepType === 'ast_scan'
                ? '扫描 AST 依赖图...'
                : `agy 绘制中 (${ev.stepType ?? 'step'})...`
            );
          } else if (ev.type === 'error' && ev.message) {
            setErrorBanner(ev.message);
          }
        },
        ac.signal
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError' && diagramAbortRef.current === ac) {
        setErrorBanner((err as Error).message);
      }
    } finally {
      if (diagramAbortRef.current === ac) {
        setGeneratingDiagram(false);
        setDiagramStatus(null);
        diagramAbortRef.current = null;
      }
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
      notify(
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
      setShowOverview(false);
      triggerFocus(entry.line);
    } else {
      void loadFile(activeProject.id, entry.filePath, entry.line, 1, false);
    }
  };

  const handleAskAboutQuestion = useCallback(
    async (payload: AskQuestionPayload) => {
      if (!activeProject) return;
      const targetProjectId = activeProject.id;
      const line = payload.startLine ?? 1;
      const symHint = payload.symbolName ? `（${payload.symbolName}）` : '';
      const promptText = `关于路线「${payload.routeTitle}」中的 ${payload.filePath}${symHint}（${payload.reason}），我的疑问是：`;
      draftSeqRef.current += 1;
      setDraftPrompt({ text: promptText, seq: draftSeqRef.current });
      setRightOpen(true);
      setRightTab('qa');
      await loadFile(targetProjectId, payload.filePath, line, 1, true, 'plan');
      if (activeProjectIdRef.current === targetProjectId && payload.startLine) {
        setSelection({
          filePath: payload.filePath,
          startLine: payload.startLine,
          endLine: payload.endLine ?? payload.startLine,
          selectedText: '',
        });
      }
    },
    [activeProject, loadFile]
  );

  const handleResolveActiveFileQuestions = useCallback(async () => {
    if (!activeFile) return;
    const planIds: string[] = [];
    const guideIds: string[] = [];
    for (const p of plans) {
      for (const s of p.steps) {
        if (s.filePath === activeFile && s.status === 'question') planIds.push(s.id);
      }
    }
    for (const g of fileGuides) {
      for (const it of g.items) {
        if (it.filePath === activeFile && it.status === 'question') guideIds.push(it.id);
      }
    }
    try {
      await Promise.all([
        ...planIds.map((id) => api.updateStepStatus(id, 'done')),
        ...guideIds.map((id) => api.updateGuideItemStatus(id, 'done')),
      ]);
      notify(`已将当前文件 ${planIds.length + guideIds.length} 个疑问步骤标为已读`);
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  }, [activeFile, plans, fileGuides, notify]);

  const stepActiveRoute = useCallback(
    (delta: 1 | -1) => {
      if (!activeProject) return;
      const plan = activeRouteKey.startsWith('plan:')
        ? plans.find((p) => p.id === activeRouteKey.slice(5))
        : !activeRouteKey && plans[0]
        ? plans[0]
        : null;
      if (plan && plan.steps.length > 0) {
        const curIdx = plan.steps.findIndex((s) => s.id === activeStepId);
        const nextIdx =
          curIdx < 0
            ? delta > 0
              ? 0
              : plan.steps.length - 1
            : (curIdx + delta + plan.steps.length) % plan.steps.length;
        void handleSelectStep(plan.steps[nextIdx]);
        return;
      }

      const guide = activeRouteKey.startsWith('guide:')
        ? fileGuides.find((g) => g.id === activeRouteKey.slice(6))
        : !activeRouteKey && fileGuides[0]
        ? fileGuides[0]
        : null;
      if (guide && guide.items.length > 0) {
        const curIdx = guide.items.findIndex((it) => it.filePath === activeFile);
        const nextIdx =
          curIdx < 0
            ? delta > 0
              ? 0
              : guide.items.length - 1
            : (curIdx + delta + guide.items.length) % guide.items.length;
        const item = guide.items[nextIdx];
        void loadFile(activeProject.id, item.filePath, item.symbols[0]?.line, 1, true, 'guide');
      }
    },
    [activeProject, activeRouteKey, plans, fileGuides, activeStepId, activeFile, loadFile]
  );

  const handleJumpToFileLine = useCallback(
    (fp: string, ln?: number) => {
      if (!activeProject) return;
      const normRoot = activeProject.rootPath.replace(/\/+$/, '');
      const stripped = fp.startsWith(normRoot + '/') ? fp.slice(normRoot.length + 1) : fp;
      const resolved =
        repoFiles.find((f) => f === stripped) ??
        repoFiles.filter((f) => f.endsWith('/' + stripped)).sort((a, b) => a.length - b.length)[0] ??
        stripped;
      if (resolved === activeFile) {
        setShowOverview(false);
        triggerFocus(ln ?? 1);
      } else {
        void loadFile(activeProject.id, resolved, ln ?? 1, 1, true, 'search');
      }
    },
    [activeProject, activeFile, repoFiles, loadFile, triggerFocus]
  );

  const handleJumpToFileLineAtCommit = useCallback(
    (fp: string, ln: number | undefined, commit: string) => {
      if (!activeProject) return;
      const normRoot = activeProject.rootPath.replace(/\/+$/, '');
      const stripped = fp.startsWith(normRoot + '/') ? fp.slice(normRoot.length + 1) : fp;
      const resolved =
        repoFiles.find((f) => f === stripped) ??
        repoFiles.filter((f) => f.endsWith('/' + stripped)).sort((a, b) => a.length - b.length)[0] ??
        stripped;
      setViewCommit(commit);
      void loadFile(activeProject.id, resolved, ln ?? 1, 1, true, 'file_tree', commit);
      notify(`已打开 @${commit.slice(0, 7)} 时的只读代码（当前版本此处已改动）`);
    },
    [activeProject, repoFiles, loadFile, notify]
  );

  const handleJumpToSymbol = useCallback(
    async (symbol: string, anchors: Array<{ filePath: string; line?: number }>) => {
      if (!activeProject) return;
      const mergedAnchors = [
        ...anchors,
        ...(activeFile ? [{ filePath: activeFile, line: focusTarget?.line ?? undefined }] : []),
      ];
      try {
        const res = await api.resolveSymbol(activeProject.id, {
          symbol,
          anchors: mergedAnchors,
        });
        if (res.locations.length === 0) {
          notify(`未找到「${symbol}」的源码定义`);
          return;
        }
        const first = res.locations[0];
        if (res.locations.length > 1) {
          setRefsState({
            open: true,
            title: `符号定义: ${res.query}`,
            locations: res.locations,
            loading: false,
          });
        }
        await handleNavigateLocation(
          first,
          activeFile ?? first.filePath,
          focusTarget?.line ?? 1
        );
      } catch (err) {
        setErrorBanner((err as Error).message);
      }
    },
    [activeProject, activeFile, focusTarget?.line, handleNavigateLocation, notify]
  );

  const handleExportOverlay = async (opts?: { commit?: string; force?: boolean }) => {
    if (!activeProject) return;
    try {
      const targetCommit = opts?.commit ?? (opts?.force ? undefined : viewCommit ?? undefined);
      const res = await api.exportOverlay(activeProject.id, {
        commit: targetCommit,
        force: opts?.force,
      });
      if (!res.ok) {
        setExportWarning(res.error);
        setRightOpen(true);
        setRightTab('notes');
        return;
      }
      setExportWarning(null);
      const blob = new Blob([JSON.stringify(res.overlay, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${res.overlay.name.replace(/[^\w\u4e00-\u9fa5@.-]+/g, '_')}.overlay.json`;
      a.click();
      URL.revokeObjectURL(url);
      notify(`已导出伴读包（同时备份至 ${res.sidecarPath}）`);
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleImportOverlayFile = async (file: File) => {
    if (!activeProject) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const res = await api.importOverlay(activeProject.id, { overlay: parsed });
      setOverlays(res.overlays);
      if (activeFile) {
        await loadFile(activeProject.id, activeFile, undefined, undefined, false);
      }
      if (res.commitAvailableLocally === false && res.layer.baseCommit) {
        notify(`已叠加「${res.layer.name}」，提示：本地仓库暂无 @${res.layer.baseCommit}，请先 git fetch`);
      } else {
        notify(`已叠加只读伴读层「${res.layer.name}」(${res.layer.annotationCount} 条)`);
      }
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleToggleOverlay = async (layerId: string, enabled: boolean) => {
    if (!activeProject) return;
    try {
      const res = await api.updateOverlay(layerId, { enabled });
      setOverlays(res.overlays);
      setAnnotations((prev) => filterEnabledOverlayAnnotations(prev, res.overlays));
      if (activeFile) {
        await loadFile(activeProject.id, activeFile, undefined, undefined, false);
      }
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleDeleteOverlay = async (layerId: string) => {
    if (!activeProject) return;
    try {
      const res = await api.deleteOverlay(layerId);
      setOverlays(res.overlays);
      setAnnotations((prev) => filterEnabledOverlayAnnotations(prev, res.overlays));
      if (activeFile) {
        await loadFile(activeProject.id, activeFile, undefined, undefined, false);
      }
      notify('已移除只读伴读层');
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleViewAtCommit = async (commit: string | null) => {
    if (!activeProject) return;
    setViewCommit(commit);
    if (activeFile) {
      await loadFile(activeProject.id, activeFile, undefined, undefined, false, 'file_tree', commit);
    }
    notify(commit ? `已切换至只读历史版本 @${commit}` : '已切回当前工作区代码');
  };

  const handleCloseTab = (fp: string) => {
    const idx = openFiles.indexOf(fp);
    const next = openFiles.filter((x) => x !== fp);
    setOpenFiles(next);
    if (fp === activeFile) {
      const fallback = next[Math.min(idx, next.length - 1)] ?? null;
      if (fallback && activeProject) {
        void loadFile(activeProject.id, fallback, undefined, undefined, false);
      } else {
        setActiveFile(null);
        setFileContent('');
      }
    }
  };

  // Auto-dismiss success/info toast
  useEffect(() => {
    if (!noticeBanner) return;
    const t = window.setTimeout(() => setNoticeBanner(null), noticeBanner.durationMs ?? 3500);
    return () => window.clearTimeout(t);
  }, [noticeBanner]);

  // Persist sidebar widths
  useEffect(() => {
    try {
      localStorage.setItem('codereader.leftWidth', String(leftWidth));
    } catch {
      // ignore storage errors
    }
  }, [leftWidth]);

  useEffect(() => {
    try {
      localStorage.setItem('codereader.rightWidth', String(rightWidth));
    } catch {
      // ignore storage errors
    }
  }, [rightWidth]);

  // Global IDE keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const inEditable = isEditableTarget(e.target);

      if (mod && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        if (activeProject) setQuickOpenVisible(true);
      } else if (mod && e.key === '/') {
        e.preventDefault();
        setShortcutsVisible((v) => !v);
      } else if (!mod && !e.altKey && e.key === '?' && !inEditable) {
        e.preventDefault();
        setShortcutsVisible((v) => !v);
      } else if (mod && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setLeftOpen((v) => !v);
      } else if (mod && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setRightOpen((v) => !v);
      } else if (e.altKey && e.key === 'ArrowLeft' && !inEditable) {
        e.preventDefault();
        void handleGoBack();
      } else if (e.altKey && e.key === 'ArrowRight' && !inEditable) {
        e.preventDefault();
        void handleGoForward();
      } else if (e.altKey && !mod && e.code === 'BracketLeft' && !inEditable) {
        e.preventDefault();
        stepActiveRoute(-1);
      } else if (e.altKey && !mod && e.code === 'BracketRight' && !inEditable) {
        e.preventDefault();
        stepActiveRoute(1);
      } else if (e.key === 'Escape' && showRepoPopover) {
        setShowRepoPopover(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleGoBack, handleGoForward, stepActiveRoute, showRepoPopover, activeProject]);

  // Drag resize sidebars smoothly
  useEffect(() => {
    if (!draggingSide) return;
    const onMove = (e: MouseEvent) => {
      if (draggingSide === 'left') {
        setLeftWidth(Math.min(520, Math.max(220, e.clientX)));
      } else {
        setRightWidth(Math.min(680, Math.max(280, window.innerWidth - e.clientX)));
      }
    };
    const onUp = () => setDraggingSide(null);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [draggingSide]);

  const fileAnnotations = useMemo(
    () =>
      activeFile
        ? annotations.filter((a) => a.filePath === activeFile).sort((a, b) => a.startLine - b.startLine)
        : [],
    [annotations, activeFile]
  );

  const fileBadges = useMemo(
    () => buildFileBadges({ plans, fileGuides, annotations, trail }),
    [plans, fileGuides, annotations, trail]
  );

  const activeFileQuestionCount = useMemo(() => {
    if (!activeFile) return 0;
    let count = 0;
    for (const p of plans) {
      for (const s of p.steps) {
        if (s.filePath === activeFile && s.status === 'question') count += 1;
      }
    }
    for (const g of fileGuides) {
      for (const it of g.items) {
        if (it.filePath === activeFile && it.status === 'question') count += 1;
      }
    }
    return count;
  }, [activeFile, plans, fileGuides]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand">
            <GlossLogo size={20} />
            <span>Gloss</span>
          </div>

          <div className="divider-v" />

          {projects.length > 0 && (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <select
                className="select"
                style={{ fontWeight: 500, minWidth: 120 }}
                value={activeProject?.id ?? ''}
                onChange={(e) => {
                  if (e.target.value) {
                    void openProjectById(e.target.value).catch((err: Error) => setErrorBanner(err.message));
                  }
                }}
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              {activeProject && (
                <button
                  type="button"
                  className="btn-ghost"
                  title="在新浏览器窗口/标签页中独立打开当前项目与文件"
                  onClick={() =>
                    void handleOpenInNewWindow({
                      projectId: activeProject.id,
                      filePath: showOverview ? null : activeFile,
                      line: focusTarget?.line,
                      commit: showOverview ? null : viewCommit,
                    })
                  }
                >
                  <ExternalLink size={13} />
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            className={`btn ${showRepoPopover ? 'btn-icon-active' : ''}`}
            onClick={() => {
              const next = !showRepoPopover;
              setShowRepoPopover(next);
              if (next) void refreshWorkspaceRepos();
            }}
            title="打开或切换工作区代码仓库"
          >
            <FolderPlus size={14} />
            打开仓库
          </button>

          {activeProject && (
            <button
              type="button"
              className="btn"
              style={{ color: 'var(--text-muted)', minWidth: 168, justifyContent: 'space-between', fontSize: 12 }}
              onClick={() => setQuickOpenVisible(true)}
              title="快速搜索打开文件 (⌘P)"
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <SearchIcon size={13} />
                搜索文件...
              </span>
              <kbd className="kbd-key" style={{ fontSize: 10 }}>⌘P</kbd>
            </button>
          )}
        </div>

        <div className="topbar-right">
          {gitInfo?.commit && (
            <button
              type="button"
              className="btn"
              style={{
                fontSize: 11.5,
                padding: '4px 9px',
                borderColor: commitChanged ? 'rgba(251, 191, 36, 0.5)' : undefined,
                color: commitChanged ? 'var(--amber)' : 'var(--text-secondary)',
                background: commitChanged ? 'var(--amber-soft)' : undefined,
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
              {gitInfo.dirty ? ' · 有本地修改' : gitInfo.headPublished === false ? ' · 未推送' : ''}
              {commitChanged ? ' · 校准注释' : ''}
            </button>
          )}

          {gitInfo?.upstreamCommit && (
            <button
              type="button"
              className={`btn ${viewCommit === gitInfo.upstreamCommit ? 'btn-icon-active' : ''}`}
              style={{
                fontSize: 11.5,
                padding: '4px 9px',
                borderColor:
                  viewCommit === gitInfo.upstreamCommit
                    ? 'rgba(167, 139, 250, 0.55)'
                    : undefined,
                color:
                  viewCommit === gitInfo.upstreamCommit
                    ? '#ddd6fe'
                    : 'var(--text-secondary)',
                background:
                  viewCommit === gitInfo.upstreamCommit
                    ? 'rgba(139, 92, 246, 0.16)'
                    : undefined,
              }}
              onClick={() =>
                void handleViewAtCommit(
                  viewCommit === gitInfo.upstreamCommit ? null : gitInfo.upstreamCommit!
                )
              }
              title={
                viewCommit === gitInfo.upstreamCommit
                  ? `已锁定远端基线 ${gitInfo.upstreamRef}@${gitInfo.upstreamCommit}（忽略本地工作区修改），点击切回工作区`
                  : `锁定远端基线 ${gitInfo.upstreamRef ?? 'origin'}@${gitInfo.upstreamCommit} 只读查看，完全屏蔽本地工作区修改`
              }
            >
              {viewCommit === gitInfo.upstreamCommit ? <Lock size={12} /> : <LockOpen size={12} />}
              {viewCommit === gitInfo.upstreamCommit
                ? `已锁定远端 @${gitInfo.upstreamCommit}`
                : `锁定远端 (${gitInfo.upstreamRef ?? 'origin'})`}
            </button>
          )}

          <div className="divider-v" />

          <button
            type="button"
            className={`btn-ghost ${leftOpen ? 'btn-icon-active' : ''}`}
            onClick={() => setLeftOpen((v) => !v)}
            title="显示/隐藏左侧面板 (⌘B)"
          >
            <PanelLeft size={15} />
          </button>
          <button
            type="button"
            className={`btn-ghost ${rightOpen ? 'btn-icon-active' : ''}`}
            onClick={() => setRightOpen((v) => !v)}
            title="显示/隐藏右侧面板 (⌘J)"
          >
            <PanelRight size={15} />
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => setShortcutsVisible(true)}
            title="快捷键速查 (? / ⌘/)"
          >
            <Keyboard size={15} />
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
            title={
              theme === 'dark'
                ? '切换到白天模式 · Parchment Light'
                : '切换到夜间模式 · Tokyo Slate'
            }
          >
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>

          <span className={`badge ${liveConnected ? 'badge-ok' : ''}`}>
            {liveConnected ? <span className="live-dot" /> : <WifiOff size={12} />}
            {liveConnected ? 'MCP 实时联动' : '未连接'}
          </span>
        </div>

        {showRepoPopover && (
          <div className="repo-popover" onMouseDown={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
              <span style={{ fontWeight: 600, fontSize: 12.5 }}>打开或切换仓库</span>
              <button type="button" className="btn-ghost" onClick={() => setShowRepoPopover(false)}>
                <X size={14} />
              </button>
            </div>
            <form onSubmit={handleOpenRepo} style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
              <input
                autoFocus
                className="input"
                style={{ flex: 1, minWidth: 0, fontFamily: 'var(--font-mono)', fontSize: 12 }}
                value={repoPathInput}
                onChange={(e) => setRepoPathInput(e.target.value)}
                placeholder="输入本地仓库路径，或 GitHub 地址 (如 owner/repo)"
              />
              {isTauriDesktop() && (
                <button
                  type="button"
                  className="btn"
                  title="通过系统目录选择器打开仓库"
                  onClick={() =>
                    void pickDesktopDirectory('选择本地代码仓库').then((dir) => {
                      if (dir) {
                        setRepoPathInput(dir);
                        void openRepoByPath(dir);
                      }
                    })
                  }
                >
                  浏览...
                </button>
              )}
              <button className="btn btn-primary" type="submit">
                打开
              </button>
            </form>

            {/* Discovered repositories under configured workspace roots */}
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 9, marginBottom: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                  工作区根目录仓库 ({workspaceRepos.length})
                </span>
                <button
                  type="button"
                  className="btn-ghost"
                  style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                  disabled={scanningRepos}
                  onClick={() => void refreshWorkspaceRepos()}
                >
                  <RefreshCw size={11} />
                  {scanningRepos ? '扫描中...' : '刷新'}
                </button>
              </div>
              {workspaceRepos.length === 0 ? (
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  暂未扫描到 Git 仓库，可在下方添加项目根目录（如 <code>/Users/zhuzhuri/Projects</code>）。
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 200, overflowY: 'auto' }}>
                  {workspaceRepos.map((repo) => {
                    const isCurrent = activeProject?.rootPath === repo.rootPath;
                    return (
                      <div
                        key={repo.rootPath}
                        className="overview-item-row"
                        style={{
                          padding: '5px 8px',
                          borderColor: isCurrent ? 'rgba(96, 165, 250, 0.5)' : undefined,
                        }}
                      >
                        <button
                          type="button"
                          style={{
                            flex: 1,
                            minWidth: 0,
                            background: 'transparent',
                            border: 'none',
                            padding: 0,
                            color: 'inherit',
                            textAlign: 'left',
                            cursor: 'pointer',
                          }}
                          onClick={() => void openRepoByPath(repo.rootPath)}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span style={{ fontSize: 12, fontWeight: 600, color: isCurrent ? 'var(--accent)' : 'var(--text)' }}>
                              {repo.name}
                            </span>
                            {repo.branch && (
                              <span className="badge" style={{ fontSize: 10 }}>
                                {repo.branch}@{repo.commit ?? ''}
                              </span>
                            )}
                            {repo.openedProjectId && (
                              <span className="badge badge-ok" style={{ fontSize: 10 }}>
                                已打开
                              </span>
                            )}
                          </div>
                          <div
                            style={{
                              fontFamily: 'var(--font-mono)',
                              fontSize: 10.5,
                              color: 'var(--text-muted)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {repo.rootPath}
                          </div>
                        </button>
                        <button
                          type="button"
                          className="btn-ghost"
                          title={`在新窗口打开 ${repo.name}`}
                          onClick={() =>
                            void handleOpenInNewWindow({
                              projectId: repo.openedProjectId,
                              rootPath: repo.rootPath,
                            })
                          }
                        >
                          <ExternalLink size={12} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Workspace Root Configuration */}
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 9 }}>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
                项目根地址配置
              </div>
              {workspaceRoots.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 6 }}>
                  {workspaceRoots.map((root) => (
                    <div
                      key={root}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                        padding: '3px 7px',
                        borderRadius: 6,
                        background: 'rgba(255,255,255,0.03)',
                        border: '1px solid var(--border)',
                        fontFamily: 'var(--font-mono)',
                        fontSize: 11,
                      }}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{root}</span>
                      <button
                        type="button"
                        className="btn-ghost"
                        title="移除此根目录"
                        onClick={() => void handleRemoveWorkspaceRoot(root)}
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <form onSubmit={handleAddWorkspaceRoot} style={{ display: 'flex', gap: 6 }}>
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 0, fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
                  value={newRootInput}
                  onChange={(e) => setNewRootInput(e.target.value)}
                  placeholder="添加根目录路径，如 /Users/zhuzhuri/Projects"
                />
                {isTauriDesktop() && (
                  <button
                    type="button"
                    className="btn"
                    style={{ fontSize: 11.5, padding: '4px 8px' }}
                    onClick={() =>
                      void pickDesktopDirectory('选择工作区项目根目录').then(async (dir) => {
                        if (dir) {
                          const res = await api.updateSettings({
                            workspaceRoots: [...workspaceRoots, dir],
                          });
                          setWorkspaceRoots(res.settings.workspaceRoots);
                          await refreshWorkspaceRepos();
                        }
                      })
                    }
                  >
                    浏览...
                  </button>
                )}
                <button className="btn" type="submit" style={{ fontSize: 11.5, padding: '4px 9px' }}>
                  <Plus size={12} />
                  添加
                </button>
              </form>
            </div>
          </div>
        )}
      </header>

      {activeProject ? (
        <main className="workspace-flex">
          {/* Left Pane: Explorer / Outline / File Guide / Plan / Search */}
          {leftOpen && (
            <>
              <section className="pane pane-left" style={{ width: leftWidth }}>
                <div className="pane-tabs">
                  <button
                    type="button"
                    className={`tab-btn ${leftTab === 'tree' ? 'active' : ''}`}
                    onClick={() => setLeftTab('tree')}
                  >
                    <FolderGit2 size={13} />
                    文件
                  </button>
                  <button
                    type="button"
                    className={`tab-btn ${leftTab === 'outline' ? 'active' : ''}`}
                    onClick={() => setLeftTab('outline')}
                  >
                    <ListTree size={13} />
                    大纲
                  </button>
                  <button
                    type="button"
                    className={`tab-btn ${leftTab === 'guide' ? 'active' : ''}`}
                    onClick={() => setLeftTab('guide')}
                  >
                    <Compass size={13} />
                    路线{plans.length + fileGuides.length > 0 ? ` (${plans.length + fileGuides.length})` : ''}
                  </button>
                  <button
                    type="button"
                    className={`tab-btn ${leftTab === 'search' ? 'active' : ''}`}
                    onClick={() => setLeftTab('search')}
                  >
                    <SearchIcon size={13} />
                    搜索
                  </button>
                </div>

                <div className="pane-body">
                  {leftTab === 'tree' && (
                    <FileTree
                      key={activeProject.id}
                      projectId={activeProject.id}
                      activeFile={activeFile}
                      fileBadges={fileBadges}
                      onSelectFile={(fp) => void loadFile(activeProject.id, fp)}
                    />
                  )}
                  {leftTab === 'outline' && (
                    <OutlinePanel
                      filePath={activeFile}
                      symbols={outlineSymbols}
                      loading={outlineLoading}
                      onJumpToLine={(ln) => {
                        setShowOverview(false);
                        triggerFocus(ln);
                      }}
                    />
                  )}
                  {leftTab === 'guide' && (
                    <CurriculumPanel
                      key={activeProject.id}
                      activeFile={activeFile}
                      plans={plans}
                      guides={fileGuides}
                      activeRouteKey={activeRouteKey}
                      onActiveRouteKeyChange={setActiveRouteKey}
                      activeStepId={activeStepId}
                      suggestedEntries={suggestedEntries}
                      generatingPlan={generatingPlan}
                      planStatus={planStatus}
                      planStreamText={planStreamText}
                      onCancelPlan={() => planAbortRef.current?.abort()}
                      computingGuide={computingGuide}
                      computingTopic={computingTopicGuide}
                      topicStatus={topicGuideStatus}
                      enrichingGuide={enrichingGuide}
                      onGeneratePlan={(t) => void handleGeneratePlan(t)}
                      onComputeGuide={(o) => void handleComputeGuide(o)}
                      onComputeTopicGuide={(o) => void handleComputeTopicGuide(o)}
                      onEnrichGuide={(id) => void handleEnrichGuide(id)}
                      onCreateDiagram={(guideId) => void handleCreateDepGraph({ guideId })}
                      onExportPlan={(p) => void handleExportPlan(p)}
                      onSelectPlanStep={(s) => void handleSelectStep(s)}
                      onTogglePlanStepStatus={(id, st) => void handleToggleStepStatus(id, st)}
                      onSelectGuideItem={(it, ln) => void handleSelectGuideItem(it, ln)}
                      onToggleGuideItemStatus={(id, st) => void handleToggleGuideStatus(id, st)}
                      onAskAboutQuestion={handleAskAboutQuestion}
                      onViewAtCommit={(c) => void handleViewAtCommit(c)}
                    />
                  )}
                  {leftTab === 'search' && (
                    <SearchPanel
                      key={activeProject.id}
                      projectId={activeProject.id}
                      onSelectMatch={(fp, ln) => void loadFile(activeProject.id, fp, ln)}
                    />
                  )}
                </div>
              </section>
              <div
                className={`resize-handle ${draggingSide === 'left' ? 'dragging' : ''}`}
                onMouseDown={() => setDraggingSide('left')}
                title="拖拽调整左侧栏宽度"
              />
            </>
          )}

          {/* Center Pane: Monaco Code Viewer + Inline Virtual Annotations + References Tray */}
          <section className="pane pane-center">
            <div style={{ flex: 1, minHeight: 0 }}>
              <CodeViewer
                projectId={activeProject.id}
                theme={theme}
                filePath={activeFile}
                openFiles={openFiles}
                content={fileContent}
                annotations={fileAnnotations}
                focusTarget={focusTarget}
                annotating={annotating}
                canGoBack={navState.index > 0}
                canGoForward={navState.index < navState.stack.length - 1}
                trail={trail}
                fastModel={fastModel}
                onFastModelChange={handleFastModelChange}
                customModels={customModels}
                onAddCustomModel={handleAddCustomModel}
                showOverview={showOverview}
                onOpenOverview={() => setShowOverview(true)}
                viewCommit={viewCommit}
                onClearViewCommit={() => void handleViewAtCommit(null)}
                overviewSlot={
                  <ProjectOverview
                    project={activeProject}
                    gitInfo={gitInfo}
                    commitChanged={commitChanged}
                    plans={plans}
                    fileGuides={fileGuides}
                    annotations={annotations}
                    qaMessages={qaMessages}
                    diagrams={diagrams}
                    trail={trail}
                    onOpenQuickSearch={() => setQuickOpenVisible(true)}
                    onOpenFileLine={(fp, ln) => void loadFile(activeProject.id, fp, ln ?? 1, 1, true, 'search')}
                    onActivateRoute={(routeKey, fp, ln) => {
                      setActiveRouteKey(routeKey);
                      setLeftOpen(true);
                      setLeftTab('guide');
                      if (fp) void loadFile(activeProject.id, fp, ln ?? 1, 1, true, routeKey.startsWith('plan:') ? 'plan' : 'guide');
                    }}
                    onOpenDiagrams={() => {
                      setRightOpen(true);
                      setRightTab('diagrams');
                    }}
                    onPinCommit={() => void handlePinCommit()}
                    onAskAboutQuestion={handleAskAboutQuestion}
                    onMarkQuestionDone={(kind, id) => {
                      if (kind === 'plan') void handleToggleStepStatus(id, 'done');
                      else void handleToggleGuideStatus(id, 'done');
                    }}
                    onProjectUpdated={(updated) => {
                      setActiveProject(updated);
                      setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
                    }}
                    onNotify={(msg) => notify(msg)}
                  />
                }
                onSelectTab={(fp) => void loadFile(activeProject.id, fp, undefined, undefined, false)}
                onCloseTab={handleCloseTab}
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
                onNotify={(msg) => notify(msg)}
                onSelectionChange={handleSelectionChange}
                onAnnotateSelection={(sel) => void handleAnnotateSelection(sel)}
                onAskSelection={(sel) => {
                  setSelection(sel);
                  setRightOpen(true);
                  setRightTab('qa');
                  window.setTimeout(() => {
                    const ta = document.querySelector<HTMLTextAreaElement>('.qa-composer textarea');
                    ta?.focus();
                  }, 50);
                }}
                onDeleteAnnotation={(id) => void handleDeleteAnnotation(id)}
                onUpdateAnnotation={handleUpdateAnnotation}
                onPinAnnotation={async (payload) => {
                  await api.createAnnotation(activeProject.id, {
                    ...payload,
                    sourceType: payload.sourceType ?? 'from_qa',
                  });
                  notify(
                    payload.sourceType === 'user_note' ? '已保存行内笔记' : '已固定为行内注释'
                  );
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
          {rightOpen && (
            <>
              <div
                className={`resize-handle ${draggingSide === 'right' ? 'dragging' : ''}`}
                onMouseDown={() => setDraggingSide('right')}
                title="拖拽调整右侧栏宽度"
              />
              <section className="pane pane-right" style={{ width: rightWidth }}>
                <QaDrawer
                  key={activeProject.id}
                  activeTab={rightTab}
                  onTabChange={setRightTab}
                  diagramCount={diagrams.length}
                  diagramSlot={
                    <DiagramPanel
                      diagrams={diagrams}
                      fileGuides={fileGuides}
                      activeFile={activeFile}
                      theme={theme}
                      generating={generatingDiagram}
                      genStatus={diagramStatus}
                      onCreateDepGraph={(o) => void handleCreateDepGraph(o)}
                      onGenerateAiDiagram={(o) => void handleGenerateAiDiagram(o)}
                      onDeleteDiagram={(id) => void handleDeleteDiagram(id)}
                      onJumpToLink={handleJumpDiagramLink}
                      onViewAtCommit={(c) => void handleViewAtCommit(c)}
                    />
                  }
                  activeFile={activeFile}
                  projectRootPath={activeProject.rootPath}
                  selection={selection}
                  model={model}
                  onModelChange={handleDeepModelChange}
                  customModels={customModels}
                  onAddCustomModel={handleAddCustomModel}
                  qaMessages={qaMessages}
                  fileAnnotations={fileAnnotations}
                  overlays={overlays}
                  viewCommit={viewCommit}
                  upstreamCommit={gitInfo?.upstreamCommit}
                  exportWarning={exportWarning}
                  onExportOverlay={(opts) => void handleExportOverlay(opts)}
                  onDismissExportWarning={() => setExportWarning(null)}
                  onImportOverlayFile={(f) => void handleImportOverlayFile(f)}
                  onToggleOverlay={(id, en) => void handleToggleOverlay(id, en)}
                  onDeleteOverlay={(id) => void handleDeleteOverlay(id)}
                  onViewAtCommit={(c) => void handleViewAtCommit(c)}
                  streamingText={streamingText}
                  streamingStatus={streamingStatus}
                  asking={asking}
                  draftPrompt={draftPrompt}
                  activeFileQuestionCount={activeFileQuestionCount}
                  onResolveActiveFileQuestions={() => void handleResolveActiveFileQuestions()}
                  onAsk={(q) => void handleAsk(q)}
                  onCancelAsk={() => askAbortRef.current?.abort()}
                  onPromoteQaToAnnotation={(qa) => void handlePromoteQa(qa)}
                  onJumpToLine={(ln) => {
                    setShowOverview(false);
                    triggerFocus(ln);
                  }}
                  onJumpToFileLine={handleJumpToFileLine}
                  onJumpToFileLineAtCommit={handleJumpToFileLineAtCommit}
                  onJumpToSymbol={(sym, anchors) => void handleJumpToSymbol(sym, anchors)}
                  onUpdateAnnotation={handleUpdateAnnotation}
                  onDeleteAnnotation={(id) => void handleDeleteAnnotation(id)}
                />
              </section>
            </>
          )}
        </main>
      ) : (
        <div className="empty-state" style={{ flex: 1 }}>
          <GlossLogo size={52} />
          <div style={{ fontSize: 17, fontWeight: 650, color: 'var(--text)' }}>
            欢迎使用 Gloss
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--text-muted)', maxWidth: 420 }}>
            输入本地代码仓库路径，开始只读源码伴读、Pyright 定义跳转、行内虚拟注释与 Mermaid 可视化。
          </div>
          <form onSubmit={handleOpenRepo} style={{ display: 'flex', gap: 8, width: 'min(480px, 100%)', marginTop: 4 }}>
            <input
              className="input"
              style={{ flex: 1, fontFamily: 'var(--font-mono)', fontSize: 12.5, padding: '8px 12px' }}
              value={repoPathInput}
              onChange={(e) => setRepoPathInput(e.target.value)}
              placeholder="输入本地仓库路径，或 GitHub 地址 (如 vllm-project/vllm)"
            />
            <button className="btn btn-primary" type="submit" style={{ padding: '8px 14px' }}>
              <FolderGit2 size={14} />
              打开项目
            </button>
          </form>
        </div>
      )}

      {/* Floating Toast Stack */}
      <QuickOpenModal
        open={quickOpenVisible}
        files={repoFiles}
        loading={repoFilesLoading}
        openFiles={openFiles}
        fileBadges={fileBadges}
        onSelect={(fp) => {
          if (activeProject) void loadFile(activeProject.id, fp, undefined, undefined, true, 'search');
        }}
        onClose={() => setQuickOpenVisible(false)}
      />
      <ShortcutsModal open={shortcutsVisible} onClose={() => setShortcutsVisible(false)} />

      {(noticeBanner || errorBanner) && (
        <div className="toast-stack">
          {noticeBanner && (
            <div className="toast toast-success">
              <span>{noticeBanner.text}</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                {noticeBanner.action && (
                  <button
                    type="button"
                    className="btn"
                    style={{ padding: '2px 8px', fontSize: 11.5 }}
                    onClick={() => {
                      const act = noticeBanner.action;
                      setNoticeBanner(null);
                      act?.onClick();
                    }}
                  >
                    {noticeBanner.action.label}
                  </button>
                )}
                <button type="button" className="btn-ghost" onClick={() => setNoticeBanner(null)}>
                  <X size={13} />
                </button>
              </div>
            </div>
          )}
          {errorBanner && (
            <div className="toast toast-error">
              <span>{errorBanner}</span>
              <button type="button" className="btn-ghost" onClick={() => setErrorBanner(null)}>
                <X size={13} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
