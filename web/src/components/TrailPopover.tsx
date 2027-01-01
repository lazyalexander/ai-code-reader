import { Clock, Trash2, X } from 'lucide-react';
import { useI18n } from '../i18n';
import type { ReadingTrailEntry, TrailSource } from '../types';

interface TrailPopoverProps {
  entries: ReadingTrailEntry[];
  onJump: (entry: ReadingTrailEntry) => void;
  onClear: () => void;
  onClose: () => void;
}

export function TrailPopover({ entries, onJump, onClear, onClose }: TrailPopoverProps) {
  const { tx } = useI18n();
  const sourceLabels: Record<TrailSource, string> = {
    file_tree: tx('文件', 'File'),
    definition: tx('定义', 'Def'),
    reference: tx('引用', 'Ref'),
    guide: tx('路线', 'Guide'),
    plan: tx('序列', 'Plan'),
    outline: tx('大纲', 'Outline'),
    diagram: tx('图表', 'Diagram'),
    search: tx('搜索', 'Search'),
  };

  return (
    <div className="trail-popover" onMouseDown={(e) => e.stopPropagation()}>
      <div className="trail-popover-header">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600, fontSize: 12 }}>
          <Clock size={13} color="var(--accent)" />
          {tx(`阅读轨迹 (${entries.length})`, `Reading Trail (${entries.length})`)}
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {entries.length > 0 && (
            <button type="button" className="btn-ghost" title={tx('清空轨迹', 'Clear trail')} onClick={onClear}>
              <Trash2 size={13} color="var(--text-muted)" />
            </button>
          )}
          <button type="button" className="btn-ghost" title={tx('关闭', 'Close')} onClick={onClose}>
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="trail-popover-body">
        {entries.length === 0 ? (
          <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: 8 }}>
            {tx(
              '暂无阅读足迹。打开文件、跳转定义或点击图表节点都会自动记录在这里。',
              'No reading trail yet. Opening files, jumping to definitions, or clicking diagram nodes records your path here.'
            )}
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
                  {sourceLabels[entry.source] ?? entry.source}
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
