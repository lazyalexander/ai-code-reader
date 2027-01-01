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

