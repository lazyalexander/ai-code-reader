import { apiUrl } from './desktop';
import { consumeSseReadable } from './helpers';
import type {
  AgyStreamEvent,
  Annotation,
  AnnotationOverlayFile,
  AppSettings,
  AttachmentMode,
  Diagram,
  DiagramKind,
  FileGuide,
  FileGuideItem,
  GitHeadInfo,
  GuideMode,
  HarnessConfig,
  HarnessStatus,
  LspLocation,
  LspSymbolNode,
  McpBridgeInfo,
  OverlayLayer,
  PlanStep,
  Project,
  ProjectAttachmentFile,
  ProjectBundle,
  ReaderContext,
  ReadingTrailEntry,
  SearchMatch,
  StalenessSummary,
  StepStatus,
  TrailSource,
  TreeEntry,
  WorkspaceRepo,
} from './types';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(apiUrl(url), init);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

async function readSsePost<T>(
  url: string,
  body: unknown,
  onEvent: (ev: T) => void,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch(apiUrl(url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `HTTP ${res.status}`);
  }

  return consumeSseReadable<T>(res.body, onEvent);
}

export type ExplainPreset = 'explain' | 'why' | 'callers' | 'dataflow' | 'custom';
export type ExplainStreamEvent = AgyStreamEvent & { cached?: boolean };

export const api = {
  getSettings(): Promise<{ settings: AppSettings }> {
    return requestJson('/api/settings');
  },

  updateSettings(patch: Partial<AppSettings>): Promise<{ settings: AppSettings }> {
    return requestJson('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
  },

  getHarnesses(): Promise<{
    defaultHarnessId: string;
    harnesses: HarnessStatus[];
    mcpBridge: McpBridgeInfo;
  }> {
    return requestJson('/api/harnesses');
  },

  getWorkspaceRepos(): Promise<{ workspaceRoots: string[]; repos: WorkspaceRepo[] }> {
    return requestJson('/api/workspace-repos');
  },

  listProjects(): Promise<{ projects: Project[] }> {
    return requestJson('/api/projects');
  },

  updateProjectSettings(
    projectId: string,
    patch: { attachmentMode?: AttachmentMode; addGitExclude?: boolean; harnessId?: string | null }
  ): Promise<{ project: Project; attachmentMode: AttachmentMode; attachmentDir: string }> {
    return requestJson(`/api/projects/${projectId}/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
  },

  getProjectAttachments(projectId: string): Promise<{
    attachmentMode: AttachmentMode;
    attachmentDir: string;
    files: ProjectAttachmentFile[];
  }> {
    return requestJson(`/api/projects/${projectId}/attachments`);
  },

  openProject(rootPath: string, name?: string): Promise<ProjectBundle> {
    return requestJson('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rootPath, name }),
    });
  },

  getProject(projectId: string): Promise<ProjectBundle> {
    return requestJson(`/api/projects/${projectId}`);
  },

  getStaleness(projectId: string): Promise<StalenessSummary> {
    return requestJson(`/api/projects/${projectId}/staleness`);
  },

  updateContext(
    projectId: string,
    patch: Partial<Omit<ReaderContext, 'projectId' | 'updatedAt'>>
  ): Promise<{ context: ReaderContext }> {
    return requestJson(`/api/projects/${projectId}/context`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
  },

  getTree(projectId: string, dir = '', depth = 1): Promise<{ entries: TreeEntry[] }> {
    const params = new URLSearchParams({ dir, depth: String(depth) });
    return requestJson(`/api/projects/${projectId}/tree?${params.toString()}`);
  },

  listFiles(projectId: string): Promise<{ files: string[]; total: number }> {
    return requestJson(`/api/projects/${projectId}/files`);
  },

  getFile(
    projectId: string,
    filePath: string,
    commit?: string | null
  ): Promise<{
    file: { path: string; totalLines: number; startLine: number; endLine: number; content: string; commit?: string };
    annotations: Annotation[];
  }> {
    const params = new URLSearchParams({ path: filePath });
    if (commit) params.set('commit', commit);
    return requestJson(`/api/projects/${projectId}/file?${params.toString()}`);
  },

  search(projectId: string, query: string): Promise<{ matches: SearchMatch[] }> {
    const params = new URLSearchParams({ q: query });
    return requestJson(`/api/projects/${projectId}/search?${params.toString()}`);
  },

  resolveSymbol(
    projectId: string,
    payload: {
      symbol: string;
      anchors: Array<{ filePath: string; line?: number }>;
    }
  ): Promise<{ locations: LspLocation[]; resolvedBy: 'pyright' | 'rg' | 'none'; query: string }> {
    return requestJson(`/api/projects/${projectId}/resolve-symbol`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  updateStepStatus(stepId: string, status: StepStatus): Promise<{ step: PlanStep }> {
    return requestJson(`/api/steps/${stepId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
  },

  createAnnotation(
    projectId: string,
    payload: {
      filePath: string;
      symbolName?: string | null;
      startLine: number;
      endLine: number;
      codeSnippet?: string;
      title: string;
      contentMd: string;
      sourceType?: 'ai_generated' | 'from_qa' | 'user_note';
    }
  ): Promise<{ annotation: Annotation }> {
    return requestJson(`/api/projects/${projectId}/annotations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  updateAnnotation(
    id: string,
    payload: { title?: string; contentMd?: string }
  ): Promise<{ annotation: Annotation }> {
    return requestJson(`/api/annotations/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  deleteAnnotation(id: string): Promise<{ deleted: boolean }> {
    return requestJson(`/api/annotations/${id}`, { method: 'DELETE' });
  },

  async exportOverlay(
    projectId: string,
    opts: { name?: string; commit?: string; force?: boolean } = {}
  ): Promise<
    | { ok: true; overlay: AnnotationOverlayFile; sidecarPath: string }
    | { ok: false; code: 'UNPUBLISHED_LOCAL_CHANGES'; error: string; gitInfo: GitHeadInfo }
  > {
    const res = await fetch(apiUrl(`/api/projects/${projectId}/overlays/export`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 409 && body.code === 'UNPUBLISHED_LOCAL_CHANGES') {
      return {
        ok: false,
        code: 'UNPUBLISHED_LOCAL_CHANGES',
        error: body.error || '当前本地存在未入库修改',
        gitInfo: body.gitInfo as GitHeadInfo,
      };
    }
    if (!res.ok) {
      throw new Error(body.error || `HTTP ${res.status}`);
    }
    return {
      ok: true,
      overlay: body.overlay as AnnotationOverlayFile,
      sidecarPath: body.sidecarPath as string,
    };
  },

  importOverlay(
    projectId: string,
    payload: { overlay?: unknown; filePath?: string; name?: string }
  ): Promise<{ layer: OverlayLayer; overlays: OverlayLayer[]; commitAvailableLocally?: boolean }> {
    return requestJson(`/api/projects/${projectId}/overlays/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  updateOverlay(
    layerId: string,
    patch: { enabled?: boolean; name?: string }
  ): Promise<{ layer: OverlayLayer; overlays: OverlayLayer[] }> {
    return requestJson(`/api/overlays/${layerId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
  },

  deleteOverlay(layerId: string): Promise<{ deleted: boolean; overlays: OverlayLayer[] }> {
    return requestJson(`/api/overlays/${layerId}`, { method: 'DELETE' });
  },

  async exportPlanMarkdown(planId: string): Promise<string> {
    const res = await fetch(apiUrl(`/api/plans/${planId}/export`));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  },

  savePlanAttachment(planId: string): Promise<{ filePath: string; attachmentDir: string }> {
    return requestJson(`/api/plans/${planId}/save-attachment`, { method: 'POST' });
  },

  saveDiagramAttachment(diagramId: string): Promise<{ filePath: string; attachmentDir: string }> {
    return requestJson(`/api/diagrams/${diagramId}/save-attachment`, { method: 'POST' });
  },

  async askStream(
    projectId: string,
    body: {
      action: 'plan' | 'annotate' | 'qa';
      prompt: string;
      model?: string;
      locale?: 'zh' | 'en';
      continueSession?: boolean;
      contextOverride?: {
        activeFile?: string | null;
        startLine?: number | null;
        endLine?: number | null;
        selectedText?: string | null;
        symbolName?: string | null;
      };
    },
    onEvent: (ev: AgyStreamEvent) => void,
    signal?: AbortSignal
  ): Promise<void> {
    return readSsePost<AgyStreamEvent>(`/api/projects/${projectId}/ask`, body, onEvent, signal);
  },

  async explainStream(
    projectId: string,
    body: {
      filePath: string;
      startLine: number;
      endLine: number;
      preset: ExplainPreset;
      question?: string;
      model?: string;
      locale?: 'zh' | 'en';
      noCache?: boolean;
      history?: Array<{ q: string; a: string }>;
    },
    onEvent: (ev: ExplainStreamEvent) => void,
    signal?: AbortSignal
  ): Promise<void> {
    return readSsePost<ExplainStreamEvent>(
      `/api/projects/${projectId}/explain`,
      body,
      onEvent,
      signal
    );
  },

  getFileGuides(projectId: string): Promise<{
    fileGuides: FileGuide[];
    suggestedEntries: string[];
    graphCachedAt: string | null;
  }> {
    return requestJson(`/api/projects/${projectId}/file-guides`);
  },

  computeFileGuide(
    projectId: string,
    body: {
      mode: GuideMode;
      entryFile?: string;
      scopePrefix?: string;
      limit?: number;
      refresh?: boolean;
    }
  ): Promise<{ guide: FileGuide; suggestedEntries: string[] }> {
    return requestJson(`/api/projects/${projectId}/file-guides/compute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  },

  updateGuideItemStatus(itemId: string, status: StepStatus): Promise<{ item: FileGuideItem }> {
    return requestJson(`/api/guide-items/${itemId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
  },

  enrichFileGuideStream(
    guideId: string,
    model: string | undefined,
    onEvent: (ev: AgyStreamEvent) => void,
    signal?: AbortSignal,
    locale?: 'zh' | 'en'
  ): Promise<void> {
    return readSsePost<AgyStreamEvent>(
      `/api/file-guides/${guideId}/enrich`,
      { model, locale },
      onEvent,
      signal
    );
  },

  computeTopicGuideStream(
    projectId: string,
    body: {
      topic: string;
      mode: GuideMode;
      scopePrefix?: string;
      model?: string;
      locale?: 'zh' | 'en';
    },
    onEvent: (ev: AgyStreamEvent) => void,
    signal?: AbortSignal
  ): Promise<void> {
    return readSsePost<AgyStreamEvent>(
      `/api/projects/${projectId}/file-guides/topic`,
      body,
      onEvent,
      signal
    );
  },

  lspDefinition(
    projectId: string,
    filePath: string,
    line: number,
    column: number
  ): Promise<{ locations: LspLocation[] }> {
    const params = new URLSearchParams({
      path: filePath,
      line: String(line),
      column: String(column),
    });
    return requestJson(`/api/projects/${projectId}/lsp/definition?${params.toString()}`);
  },

  lspReferences(
    projectId: string,
    filePath: string,
    line: number,
    column: number
  ): Promise<{ locations: LspLocation[] }> {
    const params = new URLSearchParams({
      path: filePath,
      line: String(line),
      column: String(column),
    });
    return requestJson(`/api/projects/${projectId}/lsp/references?${params.toString()}`);
  },

  lspHover(
    projectId: string,
    filePath: string,
    line: number,
    column: number
  ): Promise<{ contents: string | null }> {
    const params = new URLSearchParams({
      path: filePath,
      line: String(line),
      column: String(column),
    });
    return requestJson(`/api/projects/${projectId}/lsp/hover?${params.toString()}`);
  },

  lspOutline(projectId: string, filePath: string): Promise<{ symbols: LspSymbolNode[] }> {
    const params = new URLSearchParams({ path: filePath });
    return requestJson(`/api/projects/${projectId}/lsp/outline?${params.toString()}`);
  },

  createDepGraphDiagram(
    projectId: string,
    body: { guideId?: string; entryFile?: string; scopePrefix?: string; maxNodes?: number }
  ): Promise<{ diagram: Diagram }> {
    return requestJson(`/api/projects/${projectId}/diagrams/dep-graph`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  },

  generateDiagramStream(
    projectId: string,
    body: {
      topic: string;
      kind: Exclude<DiagramKind, 'dep_graph'>;
      scopePrefix?: string;
      model?: string;
      locale?: 'zh' | 'en';
    },
    onEvent: (ev: AgyStreamEvent) => void,
    signal?: AbortSignal
  ): Promise<void> {
    return readSsePost<AgyStreamEvent>(
      `/api/projects/${projectId}/diagrams/generate`,
      body,
      onEvent,
      signal
    );
  },

  deleteDiagram(id: string): Promise<{ deleted: boolean }> {
    return requestJson(`/api/diagrams/${id}`, { method: 'DELETE' });
  },

  pinCommit(projectId: string): Promise<{
    project: Project;
    gitInfo: GitHeadInfo;
    commitChanged: boolean;
    reanchorSummary: { exact: number; relocated: number; stale: number };
  }> {
    return requestJson(`/api/projects/${projectId}/pin-commit`, { method: 'POST' });
  },

  addTrailEntry(
    projectId: string,
    payload: { filePath: string; line: number; symbolName?: string | null; source: TrailSource }
  ): Promise<{ entry: ReadingTrailEntry }> {
    return requestJson(`/api/projects/${projectId}/trail`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  clearTrail(projectId: string): Promise<{ cleared: boolean }> {
    return requestJson(`/api/projects/${projectId}/trail`, { method: 'DELETE' });
  },
};
