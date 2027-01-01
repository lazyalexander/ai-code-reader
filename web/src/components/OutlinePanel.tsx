import { ChevronDown, ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useI18n } from '../i18n';
import type { LspSymbolNode } from '../types';

interface OutlinePanelProps {
  filePath: string | null;
  symbols: LspSymbolNode[];
  loading: boolean;
  onJumpToLine: (line: number) => void;
}

function kindBadge(kind: string): { label: string; color: string } {
  switch (kind) {
    case 'class':
      return { label: 'C', color: 'var(--amber)' };
    case 'method':
    case 'constructor':
      return { label: 'M', color: 'var(--purple)' };
    case 'function':
      return { label: 'F', color: 'var(--accent)' };
    default:
      return { label: 'V', color: 'var(--text-muted)' };
  }
}

function filterTree(nodes: LspSymbolNode[], q: string): LspSymbolNode[] {
  if (!q) return nodes;
  const lower = q.toLowerCase();
  const out: LspSymbolNode[] = [];
  for (const n of nodes) {
    const filteredChildren = filterTree(n.children, q);
    if (n.name.toLowerCase().includes(lower) || filteredChildren.length > 0) {
      out.push({ ...n, children: filteredChildren });
    }
  }
  return out;
}

export function OutlinePanel({
  filePath,
  symbols,
  loading,
  onJumpToLine,
}: OutlinePanelProps) {
  const { tx } = useI18n();
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const filtered = useMemo(() => filterTree(symbols, filter.trim()), [symbols, filter]);

  const renderNodes = (nodes: LspSymbolNode[], depth: number) =>
    nodes.map((node) => {
      const key = `${node.name}:${node.line}:${depth}`;
      const hasChildren = node.children.length > 0;
      const isCollapsed = !!collapsed[key];
      const badge = kindBadge(node.kind);

      return (
        <div key={key}>
          <div
            className="tree-row"
            style={{ paddingLeft: `${depth * 12 + 4}px` }}
            onClick={() => onJumpToLine(node.line)}
            title={`${node.kind} ${node.name} (L${node.line})`}
          >
            {hasChildren ? (
              <span
                style={{ display: 'inline-flex', cursor: 'pointer' }}
                onClick={(e) => {
                  e.stopPropagation();
                  setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
                }}
              >
                {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
              </span>
            ) : (
              <span style={{ width: 13 }} />
            )}
            <span
              style={{
                width: 16,
                height: 16,
                borderRadius: 4,
                fontSize: 10,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: badge.color,
                background: 'rgba(110, 118, 129, 0.16)',
                flexShrink: 0,
              }}
            >
              {badge.label}
            </span>
            <span
              style={{
                flex: 1,
                minWidth: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                fontFamily: 'var(--font-mono)',
                fontSize: 11.5,
              }}
            >
              {node.name}
            </span>
            <span style={{ fontSize: 10.5, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
              :{node.line}
            </span>
          </div>
          {hasChildren && !isCollapsed && renderNodes(node.children, depth + 1)}
        </div>
      );
    });

  if (!filePath) {
    return <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: 8 }}>{tx('请先打开一个文件。', 'Open a file first.')}</div>;
  }

  if (!filePath.endsWith('.py') && !filePath.endsWith('.pyi')) {
    return (
      <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: 8 }}>
        {tx('当前大纲仅支持 Python 文件（', 'Outline currently supports Python files (')}
        <code>.py</code> / <code>.pyi</code>
        {tx('）。', ') only.')}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <input
        className="input"
        style={{ fontSize: 12 }}
        placeholder={tx('过滤类或函数名...', 'Filter classes or functions...')}
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      {loading && (
        <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: 4 }}>
          {tx('Pyright 正在解析符号大纲...', 'Resolving symbols via Pyright...')}
        </div>
      )}
      {!loading && filtered.length === 0 && (
        <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: 4 }}>
          {tx('未找到匹配的符号。', 'No matching symbols.')}
        </div>
      )}
      <div>{renderNodes(filtered, 0)}</div>
    </div>
  );
}
