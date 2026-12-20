import { Clock, Trash2, X } from 'lucide-react';
import type { ReadingTrailEntry, TrailSource } from '../types';

interface TrailPopoverProps {
  entries: ReadingTrailEntry[];
  onJump: (entry: ReadingTrailEntry) => void;
  onClear: () => void;
  onClose: () => void;
}

const SOURCE_LABELS: Record<TrailSource, string> = {
  file_tree: '文件',
  definition: '定义',
  reference: '引用',
  guide: '路线',
  plan: '序列',
  outline: '大纲',
  diagram: '图表',
  search: '搜索',
};

export function TrailPopover({ entries, onJump, onClear, onClose }: TrailPopoverProps) {
  return (
    <div className="trail-popover" onMouseDown={(e) => e.stopPropagation()}>
      <div className="trail-popover-header">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600, fontSize: 12 }}>
          <Clock size={13} color="var(--accent)" />
          阅读轨迹 ({entries.length})
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {entries.length > 0 && (
            <button type="button" className="btn-ghost" title="清空轨迹" onClick={onClear}>
              <Trash2 size={13} color="var(--text-muted)" />
            </button>
          )}
          <button type="button" className="btn-ghost" title="关闭" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="trail-popover-body">
        {entries.length === 0 ? (
          <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: 8 }}>
            暂无阅读足迹。打开文件、跳转定义或点击图表节点都会自动记录在这里。
          </div>
        ) : (
          entries.map((entry) => (
            <div
              key={entry.id}
              className="tree-row"
              style={{ justifyContent: 'space-between' }}
              onClick={() => {
                onJump(entry);
                onClose();
              }}
              title={`${entry.filePath}:${entry.line}`}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
                <span className="badge" style={{ padding: '1px 5px', fontSize: 10 }}>
                  {SOURCE_LABELS[entry.source] ?? entry.source}
                </span>
                <span
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: 11.5,
                    color: 'var(--accent)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {entry.filePath.split('/').slice(-2).join('/')}:{entry.line}
                </span>
              </div>
              <span style={{ fontSize: 10.5, color: 'var(--text-muted)', flexShrink: 0 }}>
                {new Date(entry.visitedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
