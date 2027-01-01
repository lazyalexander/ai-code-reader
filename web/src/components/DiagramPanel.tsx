import {
  Code2,
  Copy,
  Download,
  GitBranch,
  Loader2,
  Maximize2,
  Minimize2,
  Sparkles,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import mermaid from 'mermaid';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { computeNextPinchZoom, matchMermaidNodeLink } from '../helpers';
import { useI18n } from '../i18n';
import type { Diagram, DiagramKind, DiagramNodeLink, FileGuide } from '../types';
import { VersionBar } from './CommitBadge';

function configureMermaid(theme: 'dark' | 'light') {
  if (theme === 'light') {
    mermaid.initialize({
      startOnLoad: false,
      theme: 'base',
      securityLevel: 'strict',
      flowchart: { curve: 'basis' },
      themeVariables: {
        darkMode: false,
        background: '#f4f1ea',
        primaryColor: '#e6ecfa',
        primaryTextColor: '#0f1219',
        primaryBorderColor: '#1854cc',
        lineColor: '#4a5368',
        secondaryColor: '#fbf9f4',
        secondaryTextColor: '#0f1219',
        tertiaryColor: '#eae4d7',
        tertiaryTextColor: '#0f1219',
        nodeTextColor: '#0f1219',
        edgeLabelBackground: '#fbf9f4',
      },
    });
  } else {
    mermaid.initialize({
      startOnLoad: false,
      theme: 'dark',
      securityLevel: 'strict',
      flowchart: { curve: 'basis' },
      themeVariables: {
        darkMode: true,
        background: '#0f111a',
        primaryColor: '#1b2236',
        primaryTextColor: '#f2f6ff',
        primaryBorderColor: '#8ab4ff',
        lineColor: '#98a7c7',
        secondaryColor: '#151824',
        secondaryTextColor: '#f2f6ff',
        tertiaryColor: '#191d2c',
        tertiaryTextColor: '#f2f6ff',
        nodeTextColor: '#f2f6ff',
        edgeLabelBackground: '#151824',
      },
    });
  }
}

configureMermaid('dark');

interface DiagramPanelProps {
  diagrams: Diagram[];
  fileGuides: FileGuide[];
  activeFile: string | null;
  theme?: 'dark' | 'light';
  harnessName?: string;
  generating: boolean;
  genStatus: string | null;
  onCreateDepGraph: (opts: { guideId?: string; entryFile?: string }) => void;
  onGenerateAiDiagram: (opts: {
    topic: string;
    kind: Exclude<DiagramKind, 'dep_graph'>;
  }) => void;
  onDeleteDiagram: (id: string) => void;
  onJumpToLink: (link: DiagramNodeLink) => void;
  onViewAtCommit?: (commit: string) => void;
}

const KIND_LABELS: Record<DiagramKind, string> = {
  dep_graph: '依赖图',
  sequence: '时序图',
  flowchart: '流程图',
  state: '状态图',
  class: '类图',
};

const MIN_ZOOM = 0.2;
const MAX_ZOOM = 5.0;
const MODAL_MIN_W = 520;
const MODAL_MIN_H = 340;
const MODAL_SIZE_KEY = 'codereader.diagramModalSize';

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function loadSavedModalSize(): { width: number; height: number } | null {
  try {
    const raw = localStorage.getItem(MODAL_SIZE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { width?: number; height?: number };
    if (
      typeof parsed.width === 'number' &&
      Number.isFinite(parsed.width) &&
      typeof parsed.height === 'number' &&
      Number.isFinite(parsed.height)
    ) {
      return { width: parsed.width, height: parsed.height };
    }
  } catch {
    // ignore corrupt localStorage
  }
  return null;
}

function getInitialModalBox(): { x: number; y: number; width: number; height: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const saved = loadSavedModalSize();
  const maxW = Math.max(MODAL_MIN_W, vw - 24);
  const maxH = Math.max(MODAL_MIN_H, vh - 24);
  const width = clamp(saved?.width ?? Math.round(vw * 0.92), MODAL_MIN_W, maxW);
  const height = clamp(saved?.height ?? Math.round(vh * 0.9), MODAL_MIN_H, maxH);
  const x = Math.max(12, Math.round((vw - width) / 2));
  const y = Math.max(12, Math.round((vh - height) / 2));
  return { x, y, width, height };
}

function MermaidCanvas({
  diagram,
  theme = 'dark',
  zoom,
  onZoomChange,
  onNaturalSize,
  onJumpToLink,
}: {
  diagram: Diagram;
  theme?: 'dark' | 'light';
  zoom: number;
  onZoomChange?: (nextZoom: number) => void;
  onNaturalSize?: (size: { width: number; height: number }, viewportWidth: number) => void;
  onJumpToLink: (link: DiagramNodeLink) => void;
}) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const uid = useId().replace(/:/g, '_');
  const [renderError, setRenderError] = useState<string | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [isPanning, setIsPanning] = useState(false);

  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;
  const onJumpToLinkRef = useRef(onJumpToLink);
  onJumpToLinkRef.current = onJumpToLink;
  const onNaturalSizeRef = useRef(onNaturalSize);
  onNaturalSizeRef.current = onNaturalSize;

  const didDragRef = useRef(false);
  const panStateRef = useRef<{
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setRenderError(null);
    setNaturalSize(null);

    const render = async () => {
      try {
        configureMermaid(theme);
        const { svg } = await mermaid.render(`mmd_${uid}_${Date.now()}`, diagram.mermaidCode);
        if (cancelled || !containerRef.current) return;
        containerRef.current.innerHTML = svg;

        const svgEl = containerRef.current.querySelector('svg');
        if (!svgEl) return;

        // Read natural vector dimensions from viewBox, falling back to attributes or bounding box
        const vb = svgEl.viewBox?.baseVal;
        let natW = vb && vb.width > 0 ? vb.width : 0;
        let natH = vb && vb.height > 0 ? vb.height : 0;
        if (!natW || !natH) {
          const wAttr = parseFloat(svgEl.getAttribute('width') || '');
          const hAttr = parseFloat(svgEl.getAttribute('height') || '');
          if (wAttr > 0 && hAttr > 0) {
            natW = wAttr;
            natH = hAttr;
          } else {
            const rect = svgEl.getBoundingClientRect();
            natW = rect.width || 800;
            natH = rect.height || 600;
          }
        }

        // Remove fixed/100% attributes so SVG scales crisply via CSS width (no blurry transform: scale)
        svgEl.removeAttribute('width');
        svgEl.removeAttribute('height');
        svgEl.style.maxWidth = 'none';
        svgEl.style.display = 'block';
        svgEl.style.height = 'auto';
        svgEl.style.width = `${Math.max(120, Math.round(natW * zoomRef.current))}px`;

        const size = { width: natW, height: natH };
        setNaturalSize(size);
        onNaturalSizeRef.current?.(size, viewportRef.current?.clientWidth ?? 800);

        const entries = Object.entries(diagram.nodeLinks);
        if (entries.length === 0) return;

        const nodeGroups = svgEl.querySelectorAll<SVGGElement>('g.node, g.actor, g.classGroup');
        nodeGroups.forEach((g) => {
          const gid = g.id || '';
          const text = (g.textContent || '').trim();
          const matched = matchMermaidNodeLink(gid, text, entries);
          if (matched) {
            const [, link] = matched;
            g.style.cursor = 'pointer';
            g.setAttribute('data-linked', 'true');
            g.addEventListener('click', (e) => {
              e.stopPropagation();
              if (didDragRef.current) return;
              onJumpToLinkRef.current(link);
            });
          }
        });
      } catch (err) {
        if (!cancelled) {
          setRenderError((err as Error).message || 'Mermaid render failed');
        }
      }
    };

    void render();
    return () => {
      cancelled = true;
    };
  }, [diagram.id, diagram.mermaidCode, diagram.nodeLinks, uid, theme]);

  // Apply crisp vector width scaling whenever zoom changes (no re-render needed)
  useEffect(() => {
    if (!naturalSize || !containerRef.current) return;
    const svgEl = containerRef.current.querySelector('svg');
    if (!svgEl) return;
    svgEl.style.width = `${Math.max(120, Math.round(naturalSize.width * zoom))}px`;
  }, [zoom, naturalSize]);

  // Trackpad pinch & Cmd/Ctrl + Wheel zoom centered at pointer
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !onZoomChangeRef.current) return;
      e.preventDefault();
      const curZoom = zoomRef.current;
      const nextZoom = computeNextPinchZoom(curZoom, e.deltaY, MIN_ZOOM, MAX_ZOOM);
      if (nextZoom === curZoom) return;

      const rect = vp.getBoundingClientRect();
      const offsetX = e.clientX - rect.left;
      const offsetY = e.clientY - rect.top;
      const contentX = vp.scrollLeft + offsetX;
      const contentY = vp.scrollTop + offsetY;
      const ratio = nextZoom / curZoom;

      onZoomChangeRef.current(nextZoom);
      requestAnimationFrame(() => {
        vp.scrollLeft = contentX * ratio - offsetX;
        vp.scrollTop = contentY * ratio - offsetY;
      });
    };

    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => vp.removeEventListener('wheel', onWheel);
  }, [renderError]);

  // Left-mouse click-and-drag panning
  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !viewportRef.current) return;
    const vp = viewportRef.current;
    didDragRef.current = false;
    panStateRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: vp.scrollLeft,
      scrollTop: vp.scrollTop,
    };
    setIsPanning(true);
  };

  useEffect(() => {
    if (!isPanning) return;
    const onMove = (e: MouseEvent) => {
      const state = panStateRef.current;
      const vp = viewportRef.current;
      if (!state || !vp) return;
      const dx = e.clientX - state.startX;
      const dy = e.clientY - state.startY;
      if (Math.hypot(dx, dy) > 4) {
        didDragRef.current = true;
      }
      vp.scrollLeft = state.scrollLeft - dx;
      vp.scrollTop = state.scrollTop - dy;
    };
    const onUp = () => {
      panStateRef.current = null;
      setIsPanning(false);
      // Reset drag flag right after click events settle
      window.setTimeout(() => {
        didDragRef.current = false;
      }, 0);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [isPanning]);

  const { tx } = useI18n();
  if (renderError) {
    return (
      <div style={{ padding: 10, color: 'var(--red)', fontSize: 12 }}>
        <div style={{ fontWeight: 600, marginBottom: 4 }}>{tx('Mermaid 渲染错误', 'Mermaid Render Error')}</div>
        <div style={{ marginBottom: 8 }}>{renderError}</div>
        <pre
          style={{
            background: '#0b0f14',
            padding: 8,
            borderRadius: 6,
            overflowX: 'auto',
            color: 'var(--text-muted)',
            fontFamily: 'var(--font-mono)',
            fontSize: 11,
          }}
        >
          {diagram.mermaidCode}
        </pre>
      </div>
    );
  }

  return (
    <div
      ref={viewportRef}
      className={`diagram-canvas-viewport ${isPanning ? 'panning' : ''}`}
      onMouseDown={handleMouseDown}
    >
      <div ref={containerRef} style={{ display: 'inline-block', padding: 12 }} />
    </div>
  );
}

export function DiagramPanel({
  diagrams,
  fileGuides,
  activeFile,
  theme = 'dark',
  harnessName = 'agy',
  generating,
  genStatus,
  onCreateDepGraph,
  onGenerateAiDiagram,
  onDeleteDiagram,
  onJumpToLink,
  onViewAtCommit,
}: DiagramPanelProps) {
  const { tx } = useI18n();
  const kindLabels: Record<DiagramKind, string> = {
    dep_graph: tx('依赖图', 'Dep Graph'),
    sequence: tx('时序图', 'Sequence'),
    flowchart: tx('流程图', 'Flowchart'),
    state: tx('状态图', 'State'),
    class: tx('类图', 'Class'),
  };
  const [selectedId, setSelectedId] = useState('');
  const [topic, setTopic] = useState('');
  const [kind, setKind] = useState<Exclude<DiagramKind, 'dep_graph'>>('sequence');
  const [showCode, setShowCode] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [sidebarNaturalSize, setSidebarNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [modalZoom, setModalZoom] = useState(1);
  const [modalMaximized, setModalMaximized] = useState(false);
  const [modalBox, setModalBox] = useState<{ x: number; y: number; width: number; height: number }>(() =>
    getInitialModalBox()
  );
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const modalBoxRef = useRef(modalBox);
  modalBoxRef.current = modalBox;
  const sidebarViewportWidthRef = useRef(360);
  const modalViewportWidthRef = useRef(1100);
  const dragStateRef = useRef<{
    kind: 'move' | 'n' | 's' | 'e' | 'w' | 'se';
    startX: number;
    startY: number;
    orig: { x: number; y: number; width: number; height: number };
  } | null>(null);
  const [activeDragKind, setActiveDragKind] = useState<'move' | 'n' | 's' | 'e' | 'w' | 'se' | null>(null);

  const openModal = () => {
    setModalBox(getInitialModalBox());
    setModalMaximized(false);
    setModalZoom(1);
    setFullscreen(true);
  };

  // Close modal on Esc
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen]);

  // Modal move / resize drag handling
  const startModalDrag = (
    kind: 'move' | 'n' | 's' | 'e' | 'w' | 'se',
    e: React.MouseEvent
  ) => {
    if (e.button !== 0 || modalMaximized) return;
    e.preventDefault();
    e.stopPropagation();
    dragStateRef.current = {
      kind,
      startX: e.clientX,
      startY: e.clientY,
      orig: { ...modalBoxRef.current },
    };
    setActiveDragKind(kind);
  };

  useEffect(() => {
    if (!activeDragKind) return;
    const onMove = (e: MouseEvent) => {
      const ds = dragStateRef.current;
      if (!ds) return;
      const dx = e.clientX - ds.startX;
      const dy = e.clientY - ds.startY;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const { x, y, width, height } = ds.orig;

      if (ds.kind === 'move') {
        const nextX = clamp(x + dx, 8, Math.max(8, vw - width - 8));
        const nextY = clamp(y + dy, 8, Math.max(8, vh - height - 8));
        setModalBox({ x: nextX, y: nextY, width, height });
        return;
      }

      let nextX = x;
      let nextY = y;
      let nextW = width;
      let nextH = height;

      if (ds.kind === 'e' || ds.kind === 'se') {
        nextW = clamp(width + dx, MODAL_MIN_W, vw - x - 8);
      }
      if (ds.kind === 's' || ds.kind === 'se') {
        nextH = clamp(height + dy, MODAL_MIN_H, vh - y - 8);
      }
      if (ds.kind === 'w') {
        const right = x + width;
        nextW = clamp(width - dx, MODAL_MIN_W, right - 8);
        nextX = right - nextW;
      }
      if (ds.kind === 'n') {
        const bottom = y + height;
        nextH = clamp(height - dy, MODAL_MIN_H, bottom - 8);
        nextY = bottom - nextH;
      }

      setModalBox({ x: nextX, y: nextY, width: nextW, height: nextH });
    };

    const onUp = () => {
      const ds = dragStateRef.current;
      if (ds && ds.kind !== 'move') {
        try {
          localStorage.setItem(
            MODAL_SIZE_KEY,
            JSON.stringify({
              width: modalBoxRef.current.width,
              height: modalBoxRef.current.height,
            })
          );
        } catch {
          // ignore storage errors
        }
      }
      dragStateRef.current = null;
      setActiveDragKind(null);
    };

    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [activeDragKind]);

  const handleFitSidebar = useCallback(() => {
    if (!sidebarNaturalSize) return;
    const target = clamp(
      +((Math.max(180, sidebarViewportWidthRef.current - 32)) / sidebarNaturalSize.width).toFixed(2),
      MIN_ZOOM,
      MAX_ZOOM
    );
    setZoom(target);
  }, [sidebarNaturalSize]);

  const handleFitModal = useCallback(() => {
    const size = naturalSize ?? sidebarNaturalSize;
    if (!size) return;
    const availW = (modalMaximized ? window.innerWidth : modalBoxRef.current.width) - 40;
    const target = clamp(+(Math.max(240, availW) / size.width).toFixed(2), MIN_ZOOM, MAX_ZOOM);
    setModalZoom(target);
  }, [naturalSize, sidebarNaturalSize, modalMaximized]);

  const latestId = diagrams[0]?.id ?? '';
  useEffect(() => {
    if (latestId) setSelectedId(latestId);
  }, [latestId]);

  const activeDiagram = diagrams.find((d) => d.id === selectedId) ?? diagrams[0] ?? null;
  const linkEntries = activeDiagram ? Object.entries(activeDiagram.nodeLinks) : [];

  const handleSubmitAi = (e: React.FormEvent) => {
    e.preventDefault();
    if (!topic.trim() || generating) return;
    onGenerateAiDiagram({ topic: topic.trim(), kind });
  };

  const handleCopy = async () => {
    if (!activeDiagram) return;
    try {
      await navigator.clipboard.writeText(`\`\`\`mermaid\n${activeDiagram.mermaidCode}\n\`\`\``);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable (e.g. insecure context or denied permission)
    }
  };

  const handleExportMd = () => {
    if (!activeDiagram) return;
    const linksMd = Object.entries(activeDiagram.nodeLinks)
      .map(([k, v]) => `- \`${k}\`: \`${v.filePath}${v.line ? `:${v.line}` : ''}\`${v.label ? ` — ${v.label}` : ''}`)
      .join('\n');
    const md = [
      `# ${activeDiagram.title}`,
      '',
      activeDiagram.description,
      '',
      '```mermaid',
      activeDiagram.mermaidCode,
      '```',
      linksMd ? `\n## ${tx('源码锚点', 'Source Anchors')}\n\n${linksMd}\n` : '',
    ].join('\n');
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeDiagram.title.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* Generator controls */}
      <div style={{ padding: 8, borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 6 }}>
        <form onSubmit={handleSubmitAi} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', gap: 6 }}>
            <select
              className="select"
              style={{ fontSize: 11.5 }}
              value={kind}
              onChange={(e) => setKind(e.target.value as Exclude<DiagramKind, 'dep_graph'>)}
            >
              <option value="sequence">{tx('时序图 (Sequence)', 'Sequence Diagram')}</option>
              <option value="flowchart">{tx('流程图 (Flowchart)', 'Flowchart')}</option>
              <option value="state">{tx('状态图 (State)', 'State Diagram')}</option>
              <option value="class">{tx('类图 (Class)', 'Class Diagram')}</option>
            </select>
            <button
              type="button"
              className="btn"
              style={{ flex: 1, justifyContent: 'center', fontSize: 11.5 }}
              disabled={generating}
              title={tx(
                '基于当前文件路线或当前文件秒出确定性 AST 依赖图',
                'Instantly generate deterministic AST dependency graph from current guide or file'
              )}
              onClick={() =>
                onCreateDepGraph(
                  fileGuides[0]
                    ? { guideId: fileGuides[0].id }
                    : { entryFile: activeFile ?? undefined }
                )
              }
            >
              <GitBranch size={13} />
              {tx('秒出 AST 依赖图', 'Instant AST Dep Graph')}
            </button>
          </div>

          <textarea
            className="textarea"
            style={{ minHeight: 46, fontSize: 12 }}
            placeholder={tx(
              '输入语义图主题，如：一条请求从入口 Handler 到核心执行引擎的调用时序',
              'Describe diagram topic, e.g. Sequence from entrypoint handler to core engine'
            )}
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
          />
          <button
            type="submit"
            className="btn btn-primary"
            style={{ justifyContent: 'center', fontSize: 12 }}
            disabled={generating || !topic.trim()}
          >
            {generating ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}
            {generating
              ? genStatus || tx(`${harnessName} 绘制中...`, `${harnessName} generating...`)
              : tx(`生成语义图表 (${harnessName} + MCP)`, `Generate Diagram (${harnessName} + MCP)`)}
          </button>
        </form>
      </div>

      {/* Saved Diagrams Selector & Toolbar */}
      {activeDiagram ? (
        <>
          <div
            style={{
              padding: '6px 8px',
              borderBottom: '1px solid var(--border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              background: 'var(--bg-elevated)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <select
                className="select"
                style={{ flex: 1, minWidth: 0, fontSize: 12 }}
                value={activeDiagram.id}
                onChange={(e) => setSelectedId(e.target.value)}
              >
                {diagrams.map((d) => (
                  <option key={d.id} value={d.id}>
                    [{kindLabels[d.kind]}] {d.title}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn-ghost"
                title={tx('删除图表', 'Delete diagram')}
                onClick={() => onDeleteDiagram(activeDiagram.id)}
              >
                <Trash2 size={13} color="var(--red)" />
              </button>
            </div>

            <VersionBar
              item={activeDiagram}
              onRegenerate={
                generating
                  ? undefined
                  : () => {
                      if (activeDiagram.kind === 'dep_graph') {
                        onCreateDepGraph({
                          entryFile:
                            Object.values(activeDiagram.nodeLinks)[0]?.filePath ??
                            activeFile ??
                            undefined,
                        });
                      } else {
                        onGenerateAiDiagram({
                          topic: activeDiagram.title,
                          kind: activeDiagram.kind,
                        });
                      }
                    }
              }
              onViewAtCommit={onViewAtCommit}
            />

            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn"
                style={{ padding: '2px 6px', fontSize: 11 }}
                onClick={() => setZoom((z) => clamp(+(z - 0.15).toFixed(2), MIN_ZOOM, MAX_ZOOM))}
                title={tx('缩小', 'Zoom out')}
              >
                <ZoomOut size={12} />
              </button>
              <button
                type="button"
                className="btn-ghost"
                style={{ fontSize: 11, color: 'var(--text-secondary)', minWidth: 38, padding: '2px 4px', fontFamily: 'var(--font-mono)' }}
                onClick={() => setZoom(1)}
                title={tx('点击重置为 100% (1:1)', 'Reset to 100% (1:1)')}
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                className="btn"
                style={{ padding: '2px 6px', fontSize: 11 }}
                onClick={() => setZoom((z) => clamp(+(z + 0.15).toFixed(2), MIN_ZOOM, MAX_ZOOM))}
                title={tx('放大', 'Zoom in')}
              >
                <ZoomIn size={12} />
              </button>
              <button
                type="button"
                className="btn"
                style={{ padding: '2px 6px', fontSize: 11 }}
                onClick={handleFitSidebar}
                disabled={!sidebarNaturalSize}
                title={tx('适应侧栏宽度', 'Fit panel width')}
              >
                {tx('适应', 'Fit')}
              </button>
              <button
                type="button"
                className="btn"
                style={{ padding: '2px 6px', fontSize: 11 }}
                onClick={() => setZoom(1)}
                title={tx('还原 1:1 原始清晰度', 'Reset to native 1:1 scale')}
              >
                1:1
              </button>
              <button type="button" className="btn" style={{ padding: '2px 6px', fontSize: 11 }} onClick={openModal} title={tx('放大并自由调整窗口大小', 'Expand resizable modal')}>
                <Maximize2 size={12} />
                {tx('放大', 'Expand')}
              </button>
              <button type="button" className="btn" style={{ padding: '2px 6px', fontSize: 11 }} onClick={() => setShowCode((v) => !v)}>
                <Code2 size={12} />
                {showCode ? tx('看图', 'View') : tx('源码', 'Code')}
              </button>
              <button type="button" className="btn" style={{ padding: '2px 6px', fontSize: 11 }} onClick={() => void handleCopy()}>
                <Copy size={12} />
                {copied ? tx('已复制', 'Copied') : tx('复制', 'Copy')}
              </button>
              <button type="button" className="btn" style={{ padding: '2px 6px', fontSize: 11 }} onClick={handleExportMd}>
                <Download size={12} />
              </button>
            </div>

            {activeDiagram.description && (
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                {activeDiagram.description}
              </div>
            )}
          </div>

          {/* Diagram Canvas or Raw Mermaid Code */}
          {showCode ? (
            <pre
              style={{
                flex: 1,
                margin: 0,
                padding: 10,
                overflow: 'auto',
                background: 'var(--code-block-bg)',
                fontFamily: 'var(--font-mono)',
                fontSize: 11.5,
                color: 'var(--text-secondary)',
              }}
            >
              {activeDiagram.mermaidCode}
            </pre>
          ) : (
            <MermaidCanvas
              diagram={activeDiagram}
              theme={theme}
              zoom={zoom}
              onZoomChange={setZoom}
              onNaturalSize={(size, vpW) => {
                setSidebarNaturalSize(size);
                sidebarViewportWidthRef.current = vpW;
              }}
              onJumpToLink={onJumpToLink}
            />
          )}

          {/* Clickable Source Anchor Pills */}
          {linkEntries.length > 0 && (
            <div
              style={{
                padding: '6px 8px',
                borderTop: '1px solid var(--border)',
                background: 'var(--bg-elevated)',
                maxHeight: 110,
                overflowY: 'auto',
              }}
            >
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>
                {tx(`点击图中节点或下方锚点跳转源码 (${linkEntries.length})：`, `Click diagram nodes or anchors below to jump (${linkEntries.length}):`)}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {linkEntries.map(([key, link]) => (
                  <button
                    key={key}
                    type="button"
                    className="explain-chip"
                    style={{ fontSize: 10.5, fontFamily: 'var(--font-mono)' }}
                    title={`${link.filePath}${link.line ? `:${link.line}` : ''}`}
                    onClick={() => onJumpToLink(link)}
                  >
                    {link.label || `${key} (${link.filePath.split('/').pop()})`}
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      ) : (
        <div style={{ padding: 12, color: 'var(--text-muted)', fontSize: 12 }}>
          {tx('还没有图表。可点击「秒出 AST 依赖图」立即可视化模块依赖，或输入主题让 ', 'No diagrams yet. Click "Instant AST Dep Graph" above or let ')}
          <code>{harnessName}</code>
          {tx(' 绘制时序图/状态图。', ' generate a sequence or state diagram.')}
        </div>
      )}

      {/* Resizable, Draggable & Maximizable Modal for Large Diagrams */}
      {fullscreen && activeDiagram && (
        <div
          className="diagram-modal-backdrop"
          style={modalMaximized ? { padding: 0 } : undefined}
          onClick={() => setFullscreen(false)}
        >
          <div
            className={`diagram-modal ${modalMaximized ? 'maximized' : ''}`}
            style={
              modalMaximized
                ? undefined
                : {
                    left: modalBox.x,
                    top: modalBox.y,
                    width: modalBox.width,
                    height: modalBox.height,
                  }
            }
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="diagram-modal-header"
              style={{ cursor: modalMaximized ? 'default' : 'move' }}
              onMouseDown={(e) => {
                if ((e.target as HTMLElement).closest('button, input, select')) return;
                startModalDrag('move', e);
              }}
              onDoubleClick={(e) => {
                if ((e.target as HTMLElement).closest('button, input, select')) return;
                setModalMaximized((v) => !v);
              }}
            >
              <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                <div
                  style={{
                    fontWeight: 600,
                    fontSize: 13.5,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  [{kindLabels[activeDiagram.kind]}] {activeDiagram.title}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {tx(
                    '拖拽画布平移 · 双指捏合/⌘+滚轮缩放 · 拖拽边框调整窗口 · 点击节点跳转',
                    'Drag to pan · Pinch / ⌘+wheel to zoom · Drag edges to resize · Click nodes to jump'
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn"
                  style={{ padding: '3px 7px' }}
                  onClick={() => setModalZoom((z) => clamp(+(z - 0.15).toFixed(2), MIN_ZOOM, MAX_ZOOM))}
                  title={tx('缩小', 'Zoom out')}
                >
                  <ZoomOut size={13} />
                </button>
                <input
                  type="range"
                  className="diagram-zoom-slider"
                  min={20}
                  max={500}
                  step={5}
                  value={Math.round(modalZoom * 100)}
                  onChange={(e) => setModalZoom(clamp(Number(e.target.value) / 100, MIN_ZOOM, MAX_ZOOM))}
                  title={tx('拖动调整缩放比例 (20% - 500%)', 'Adjust zoom (20% - 500%)')}
                />
                <button
                  type="button"
                  className="btn-ghost"
                  style={{ fontSize: 11.5, color: 'var(--text)', minWidth: 44, fontFamily: 'var(--font-mono)' }}
                  onClick={() => setModalZoom(1)}
                  title={tx('点击重置为 100% (1:1)', 'Reset to 100% (1:1)')}
                >
                  {Math.round(modalZoom * 100)}%
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ padding: '3px 7px' }}
                  onClick={() => setModalZoom((z) => clamp(+(z + 0.15).toFixed(2), MIN_ZOOM, MAX_ZOOM))}
                  title={tx('放大', 'Zoom in')}
                >
                  <ZoomIn size={13} />
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ padding: '3px 8px', fontSize: 11.5 }}
                  onClick={handleFitModal}
                  disabled={!naturalSize && !sidebarNaturalSize}
                  title={tx('适应当前窗口宽度', 'Fit window width')}
                >
                  {tx('适应窗口', 'Fit Window')}
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ padding: '3px 8px', fontSize: 11.5 }}
                  onClick={() => setModalZoom(1)}
                  title={tx('还原 1:1 原始矢量尺寸', 'Reset to native 1:1 vector size')}
                >
                  1:1
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ padding: '3px 8px', fontSize: 11.5 }}
                  onClick={() => setModalMaximized((v) => !v)}
                  title={modalMaximized ? tx('还原窗口尺寸', 'Restore window size') : tx('铺满全屏', 'Maximize')}
                >
                  {modalMaximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                  {modalMaximized ? tx('还原窗口尺寸', 'Restore') : tx('铺满全屏', 'Maximize')}
                </button>
                <button type="button" className="btn-ghost" onClick={() => setFullscreen(false)} title={tx('关闭 (Esc)', 'Close (Esc)')}>
                  <X size={16} />
                </button>
              </div>
            </div>

            <MermaidCanvas
              diagram={activeDiagram}
              theme={theme}
              zoom={modalZoom}
              onZoomChange={setModalZoom}
              onNaturalSize={(size, vpW) => {
                setNaturalSize(size);
                modalViewportWidthRef.current = vpW;
              }}
              onJumpToLink={(link) => {
                setFullscreen(false);
                onJumpToLink(link);
              }}
            />

            {!modalMaximized && (
              <>
                <div className="diagram-resize-n" onMouseDown={(e) => startModalDrag('n', e)} />
                <div className="diagram-resize-s" onMouseDown={(e) => startModalDrag('s', e)} />
                <div className="diagram-resize-e" onMouseDown={(e) => startModalDrag('e', e)} />
                <div className="diagram-resize-w" onMouseDown={(e) => startModalDrag('w', e)} />
                <div
                  className="diagram-resize-se"
                  title={tx('拖拽调整窗口大小', 'Drag to resize')}
                  onMouseDown={(e) => startModalDrag('se', e)}
                />
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
