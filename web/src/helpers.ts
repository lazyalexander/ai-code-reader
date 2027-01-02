import type { Annotation, DiagramNodeLink, OverlayLayer } from './types';

/** Returns true if a keyboard event originated inside a user text input rather than code viewer/workspace. */
export function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as { tagName?: string; isContentEditable?: boolean; classList?: { contains(c: string): boolean } } | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'INPUT' || tag === 'SELECT') return true;
  if (tag === 'TEXTAREA') {
    return !el.classList?.contains('inputarea');
  }
  return false;
}

/** Filters cached per-file annotations after overlay layers are toggled/deleted across any file. */
export function filterEnabledOverlayAnnotations(
  annotations: Annotation[],
  overlays: OverlayLayer[]
): Annotation[] {
  const enabledIds = new Set(overlays.filter((l) => l.enabled).map((l) => l.id));
  return annotations.filter((a) => !a.layerId || enabledIds.has(a.layerId));
}

/** Streams an SSE ReadableStream<Uint8Array>, flushing UTF-8 and trailing EOF events cleanly. */
export async function consumeSseReadable<T>(
  body: ReadableStream<Uint8Array>,
  onEvent: (ev: T) => void
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const emitChunk = (chunk: string) => {
    for (const line of chunk.split('\n')) {
      if (!line.startsWith('data: ')) continue;
      try {
        onEvent(JSON.parse(line.slice(6)) as T);
      } catch {
        // ignore malformed SSE chunk
      }
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() || '';
      for (const chunk of chunks) {
        emitChunk(chunk);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const chunk of buffer.split('\n\n')) {
        if (chunk.trim()) emitChunk(chunk);
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/** Detects fenced block code (with or without language- class) vs inline code spans. */
export function isMarkdownBlockCode(
  className: string | undefined,
  rawChildren: string,
  node?: { position?: { start?: { line?: number }; end?: { line?: number } } }
): boolean {
  if (className?.includes('language-')) return true;
  if (rawChildren.includes('\n')) return true;
  const startLine = node?.position?.start?.line;
  const endLine = node?.position?.end?.line;
  return startLine !== undefined && endLine !== undefined && startLine !== endLine;
}

/** Resolves a Mermaid SVG node to its best matching DiagramNodeLink, avoiding short-key prefix hijacks. */
export function matchMermaidNodeLink(
  gid: string,
  text: string,
  entries: Array<[string, DiagramNodeLink]>
): [string, DiagramNodeLink] | undefined {
  const byLen = [...entries].sort(([a], [b]) => b.length - a.length);
  const idMatch = byLen.find(
    ([key]) => gid === key || gid.includes(`-${key}-`) || gid.endsWith(`-${key}`)
  );
  if (idMatch) return idMatch;
  if (!text) return undefined;

  const exactText = byLen.find(([key, link]) => text === key || (!!link.label && text === link.label));
  if (exactText) return exactText;

  return byLen.find(
    ([key, link]) => text.includes(key) || (!!link.label && text.includes(link.label))
  );
}

/** Computes wheel/pinch zoom without getting stuck at MIN_ZOOM/MAX_ZOOM on small deltas. */
export function computeNextPinchZoom(
  curZoom: number,
  deltaY: number,
  minZoom: number,
  maxZoom: number
): number {
  const clamped = (v: number) => Math.min(maxZoom, Math.max(minZoom, v));
  const scaled = clamped(+(curZoom * Math.exp(-deltaY * 0.0045)).toFixed(2));
  if (scaled !== curZoom || deltaY === 0) return scaled;
  return clamped(+(curZoom + (deltaY < 0 ? 0.01 : -0.01)).toFixed(2));
}

export interface WindowUrlState {
  projectId?: string;
  filePath?: string;
  line?: number;
  commit?: string;
  overview?: boolean;
}

export interface ProjectWindowMemory {
  openFiles: string[];
  activeFile: string | null;
  showOverview: boolean;
  viewCommit: string | null;
  focusLine?: number;
  activeRouteKey?: string;
  activeStepId?: string | null;
}

export interface WindowSessionState {
  activeProjectId?: string;
  byProject: Record<string, ProjectWindowMemory>;
}

const WINDOW_SESSION_KEY = 'codereader.windowSession.v1';

export function parseWindowUrlSearch(search: string): WindowUrlState {
  const params = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
  const projectId = params.get('project')?.trim() || undefined;
  const filePath = params.get('file')?.trim() || undefined;
  const commit = params.get('commit')?.trim() || undefined;
  const overview = params.get('overview') === '1' ? true : undefined;
  const rawLine = params.get('line');
  const parsedLine = rawLine ? Number(rawLine) : undefined;
  const line =
    parsedLine !== undefined && Number.isInteger(parsedLine) && parsedLine >= 1
      ? parsedLine
      : undefined;
  return { projectId, filePath, line, commit, overview };
}

export function buildWindowUrlSearch(state: WindowUrlState): string {
  const params = new URLSearchParams();
  if (state.projectId) params.set('project', state.projectId);
  if (state.overview) {
    params.set('overview', '1');
  } else if (state.filePath) {
    params.set('file', state.filePath);
    if (state.line && state.line > 1) params.set('line', String(state.line));
    if (state.commit) params.set('commit', state.commit);
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function loadWindowSessionState(
  storage: Pick<Storage, 'getItem'> | null | undefined
): WindowSessionState {
  if (!storage) return { byProject: {} };
  try {
    const raw = storage.getItem(WINDOW_SESSION_KEY);
    if (!raw) return { byProject: {} };
    const parsed = JSON.parse(raw) as Partial<WindowSessionState>;
    const byProject =
      parsed.byProject && typeof parsed.byProject === 'object' ? parsed.byProject : {};
    return {
      activeProjectId:
        typeof parsed.activeProjectId === 'string' ? parsed.activeProjectId : undefined,
      byProject,
    };
  } catch {
    return { byProject: {} };
  }
}

export function saveWindowSessionState(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  state: WindowSessionState
): void {
  if (!storage) return;
  try {
    storage.setItem(WINDOW_SESSION_KEY, JSON.stringify(state));
  } catch {
    // ignore storage errors
  }
}

/**
 * Resolves whether this window/tab should auto-open a project on startup:
 * - Opens when the URL explicitly passes `?project=<id>` or this window already has `sessionStorage` state.
 * - Never auto-jumps into the most recently opened project on a clean launch.
 */
export function resolveInitialProjectId(
  projectIds: readonly string[],
  urlState: Pick<WindowUrlState, 'projectId'>,
  winSession: Pick<WindowSessionState, 'activeProjectId'>
): string | undefined {
  const idSet = new Set(projectIds);
  if (urlState.projectId && idSet.has(urlState.projectId)) {
    return urlState.projectId;
  }
  if (winSession.activeProjectId && idSet.has(winSession.activeProjectId)) {
    return winSession.activeProjectId;
  }
  return undefined;
}

/** Formats streaming `step` SSE status events uniformly, including pre-output network retry notices. */
export function formatStreamStepStatus(
  ev: { stepType?: string; state?: string },
  harnessLabel: string,
  locale: 'zh' | 'en',
  mode: 'plan' | 'qa' | 'topic' | 'diagram' | 'explain' = 'qa'
): string {
  if (ev.stepType === 'network_retry') {
    const attemptTag = ev.state ? ` (${ev.state})` : '';
    return locale === 'zh'
      ? `网络波动，正在自动重试${attemptTag}...`
      : `Network hiccup, retrying${attemptTag}...`;
  }
  if (ev.stepType === 'ast_scan') {
    if (mode === 'diagram') {
      return locale === 'zh' ? '扫描 AST 依赖图...' : 'Scanning AST dependency graph...';
    }
    if (mode === 'topic') {
      return locale === 'zh'
        ? '正在扫描 Python AST 依赖图...'
        : 'Scanning Python AST dependency graph...';
    }
  }
  const step = ev.stepType ?? (mode === 'plan' ? 'tool' : 'step');
  if (mode === 'plan') {
    const stateSuffix = ev.state ? ` (${ev.state})` : '';
    return locale === 'zh' ? `执行阶段：${step}${stateSuffix}` : `Stage: ${step}${stateSuffix}`;
  }
  if (mode === 'topic') {
    return locale === 'zh'
      ? `${harnessLabel} 调研中 (${step})...`
      : `${harnessLabel} exploring (${step})...`;
  }
  if (mode === 'diagram') {
    return locale === 'zh'
      ? `${harnessLabel} 绘制中 (${step})...`
      : `${harnessLabel} drawing (${step})...`;
  }
  if (mode === 'explain') {
    return locale === 'zh'
      ? `${harnessLabel} 核实仓库中：${step}`
      : `${harnessLabel} inspecting: ${step}`;
  }
  return locale === 'zh'
    ? `${harnessLabel} 正在执行：${step}`
    : `${harnessLabel} running: ${step}`;
}

/**
 * Reconciles expanded Q&A card IDs when `qaMessages` loads or receives new entries:
 * - On initial load (`prevSeenIds.size === 0`), expands only the newest card (index 0).
 * - On subsequent additions, auto-expands newly added cards while keeping user-opened cards intact.
 */
export function syncExpandedQaIds(
  prevExpandedIds: ReadonlySet<string>,
  prevSeenIds: ReadonlySet<string>,
  messages: ReadonlyArray<{ id: string }>
): { expandedIds: Set<string>; seenIds: Set<string> } {
  const currentIds = new Set(messages.map((m) => m.id));
  if (messages.length === 0) {
    return { expandedIds: new Set(), seenIds: new Set() };
  }
  if (prevSeenIds.size === 0) {
    return {
      expandedIds: new Set([messages[0].id]),
      seenIds: currentIds,
    };
  }
  const nextExpanded = new Set<string>();
  for (const id of prevExpandedIds) {
    if (currentIds.has(id)) nextExpanded.add(id);
  }
  for (const m of messages) {
    if (!prevSeenIds.has(m.id)) {
      nextExpanded.add(m.id);
    }
  }
  return { expandedIds: nextExpanded, seenIds: currentIds };
}

/** Extracts a concise single-line plain-text preview from a Markdown Q&A answer for collapsed card headers. */
export function summarizeQaPreview(answerMd: string, maxLen = 110): string {
  const stripped = answerMd
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s*/gm, '')
    .replace(/(\*\*|__|~~)(.*?)\1/g, '$2')
    .replace(/(^|\s)[*_]([^*_]+)[*_](?=\s|$|[.,!?;:])/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped) return '';
  if (stripped.length <= maxLen) return stripped;
  return `${stripped.slice(0, maxLen - 1).trimEnd()}…`;
}

