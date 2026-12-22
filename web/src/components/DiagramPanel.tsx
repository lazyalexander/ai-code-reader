import {
  Code2,
  Copy,
  Download,
  GitBranch,
  Loader2,
  Maximize2,
  Sparkles,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import mermaid from 'mermaid';
import { useEffect, useId, useRef, useState } from 'react';
import type { Diagram, DiagramKind, DiagramNodeLink, FileGuide } from '../types';

mermaid.initialize({
  startOnLoad: false,
  theme: 'dark',
  securityLevel: 'strict',
  flowchart: { curve: 'basis' },
  themeVariables: {
    darkMode: true,
    background: '#0d1117',
    primaryColor: '#1b2838',
    primaryTextColor: '#e6edf3',
    primaryBorderColor: '#58a6ff',
    lineColor: '#8b949e',
    secondaryColor: '#161b22',
    tertiaryColor: '#12171e',
  },
});

interface DiagramPanelProps {
  diagrams: Diagram[];
  fileGuides: FileGuide[];
  activeFile: string | null;
  generating: boolean;
  genStatus: string | null;
  onCreateDepGraph: (opts: { guideId?: string; entryFile?: string }) => void;
  onGenerateAiDiagram: (opts: {
    topic: string;
    kind: Exclude<DiagramKind, 'dep_graph'>;
  }) => void;
  onDeleteDiagram: (id: string) => void;
  onJumpToLink: (link: DiagramNodeLink) => void;
}

const KIND_LABELS: Record<DiagramKind, string> = {
  dep_graph: '依赖图',
  sequence: '时序图',
  flowchart: '流程图',
  state: '状态图',
  class: '类图',
};

function MermaidCanvas({
  diagram,
  zoom,
  onJumpToLink,
}: {
  diagram: Diagram;
  zoom: number;
  onJumpToLink: (link: DiagramNodeLink) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const uid = useId().replace(/:/g, '_');
  const [renderError, setRenderError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setRenderError(null);

    const render = async () => {
      try {
        const { svg } = await mermaid.render(`mmd_${uid}_${Date.now()}`, diagram.mermaidCode);
        if (cancelled || !containerRef.current) return;
        containerRef.current.innerHTML = svg;

        // Wire clickable nodes for flowchart/class/state SVGs
        const svgEl = containerRef.current.querySelector('svg');
        if (!svgEl) return;
        svgEl.style.maxWidth = 'none';
        svgEl.style.height = 'auto';

        const entries = Object.entries(diagram.nodeLinks);
        if (entries.length === 0) return;

        const nodeGroups = svgEl.querySelectorAll<SVGGElement>('g.node, g.actor, g.classGroup');
        nodeGroups.forEach((g) => {
          const gid = g.id || '';
          const text = (g.textContent || '').trim();
          const matched = entries.find(([key, link]) => {
            if (gid.includes(`-${key}-`) || gid === key || gid.endsWith(`-${key}`)) return true;
            if (text && (text === key || text.includes(key) || (link.label && text.includes(link.label)))) {
              return true;
            }
            return false;
          });
          if (matched) {
            const [, link] = matched;
            g.style.cursor = 'pointer';
            g.setAttribute('data-linked', 'true');
            g.addEventListener('click', (e) => {
              e.stopPropagation();
              onJumpToLink(link);
            });
          }
        });
      } catch (err) {
        if (!cancelled) {
          setRenderError((err as Error).message || 'Mermaid 语法渲染失败');
        }
      }
    };

    void render();
    return () => {
      cancelled = true;
    };
  }, [diagram.id, diagram.mermaidCode, diagram.nodeLinks, uid, onJumpToLink]);

  if (renderError) {
    return (
      <div style={{ padding: 10, color: 'var(--red)', fontSize: 12 }}>
        <div style={{ fontWeight: 600, marginBottom: 4 }}>Mermaid 渲染错误</div>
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
    <div style={{ overflow: 'auto', flex: 1, minHeight: 160, padding: 8 }}>
      <div
        ref={containerRef}
        style={{
          transform: `scale(${zoom})`,
          transformOrigin: 'top left',
          display: 'inline-block',
        }}
      />
    </div>
  );
}

export function DiagramPanel({
  diagrams,
  fileGuides,
  activeFile,
  generating,
  genStatus,
  onCreateDepGraph,
  onGenerateAiDiagram,
  onDeleteDiagram,
  onJumpToLink,
}: DiagramPanelProps) {
  const [selectedId, setSelectedId] = useState('');
  const [topic, setTopic] = useState('');
  const [kind, setKind] = useState<Exclude<DiagramKind, 'dep_graph'>>('sequence');
  const [showCode, setShowCode] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
  const [copied, setCopied] = useState(false);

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
    await navigator.clipboard.writeText(`\`\`\`mermaid\n${activeDiagram.mermaidCode}\n\`\`\``);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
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
      linksMd ? `\n## 源码锚点\n\n${linksMd}\n` : '',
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
              <option value="sequence">时序图 (Sequence)</option>
              <option value="flowchart">流程图 (Flowchart)</option>
              <option value="state">状态图 (State)</option>
              <option value="class">类图 (Class)</option>
            </select>
            <button
              type="button"
              className="btn"
              style={{ flex: 1, justifyContent: 'center', fontSize: 11.5 }}
              disabled={generating}
              title="基于当前文件路线或当前文件秒出确定性 AST 依赖图"
              onClick={() =>
                onCreateDepGraph(
                  fileGuides[0]
                    ? { guideId: fileGuides[0].id }
                    : { entryFile: activeFile ?? undefined }
                )
              }
            >
              <GitBranch size={13} />
              秒出 AST 依赖图
            </button>
          </div>

          <textarea
            className="textarea"
            style={{ minHeight: 46, fontSize: 12 }}
            placeholder="输入语义图主题，如：一条请求从 LLM.generate 到 GPUModelRunner.execute_model 的调用时序"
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
            {generating ? genStatus || 'agy 绘制中...' : '生成语义图表 (agy + MCP)'}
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
                    [{KIND_LABELS[d.kind]}] {d.title}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn-ghost"
                title="删除图表"
                onClick={() => onDeleteDiagram(activeDiagram.id)}
              >
                <Trash2 size={13} color="var(--red)" />
              </button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
              <button type="button" className="btn" style={{ padding: '2px 6px', fontSize: 11 }} onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.15).toFixed(2)))}>
                <ZoomOut size={12} />
              </button>
              <span style={{ fontSize: 11, color: 'var(--text-muted)', minWidth: 36, textAlign: 'center' }}>
                {Math.round(zoom * 100)}%
              </span>
              <button type="button" className="btn" style={{ padding: '2px 6px', fontSize: 11 }} onClick={() => setZoom((z) => Math.min(2.2, +(z + 0.15).toFixed(2)))}>
                <ZoomIn size={12} />
              </button>
              <button type="button" className="btn" style={{ padding: '2px 6px', fontSize: 11 }} onClick={() => setFullscreen(true)} title="放大全屏查看">
                <Maximize2 size={12} />
                放大
              </button>
              <button type="button" className="btn" style={{ padding: '2px 6px', fontSize: 11 }} onClick={() => setShowCode((v) => !v)}>
                <Code2 size={12} />
                {showCode ? '看图' : '源码'}
              </button>
              <button type="button" className="btn" style={{ padding: '2px 6px', fontSize: 11 }} onClick={() => void handleCopy()}>
                <Copy size={12} />
                {copied ? '已复制' : '复制'}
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
                background: '#0b0f14',
                fontFamily: 'var(--font-mono)',
                fontSize: 11.5,
                color: '#c9d1d9',
              }}
            >
              {activeDiagram.mermaidCode}
            </pre>
          ) : (
            <MermaidCanvas
              diagram={activeDiagram}
              zoom={zoom}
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
                点击图中节点或下方锚点跳转源码 ({linkEntries.length})：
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
          还没有图表。可点击「秒出 AST 依赖图」立即可视化模块依赖，或输入主题让 <code>agy</code> 绘制时序图/状态图。
        </div>
      )}

      {/* Fullscreen Modal for Large Diagrams */}
      {fullscreen && activeDiagram && (
        <div className="diagram-modal-backdrop" onClick={() => setFullscreen(false)}>
          <div className="diagram-modal" onClick={(e) => e.stopPropagation()}>
            <div className="diagram-modal-header">
              <div style={{ fontWeight: 600 }}>
                [{KIND_LABELS[activeDiagram.kind]}] {activeDiagram.title}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  点击节点自动关闭并跳转到源码
                </span>
                <button type="button" className="btn-ghost" onClick={() => setFullscreen(false)}>
                  <X size={16} />
                </button>
              </div>
            </div>
            <MermaidCanvas
              diagram={activeDiagram}
              zoom={1.1}
              onJumpToLink={(link) => {
                setFullscreen(false);
                onJumpToLink(link);
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
