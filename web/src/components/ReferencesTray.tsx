import { Loader2, X } from 'lucide-react';
import { useI18n } from '../i18n';
import type { LspLocation } from '../types';

interface ReferencesTrayProps {
  title: string;
  locations: LspLocation[];
  loading: boolean;
  onSelectLocation: (loc: LspLocation) => void;
  onClose: () => void;
}

export function ReferencesTray({
  title,
  locations,
  loading,
  onSelectLocation,
  onClose,
}: ReferencesTrayProps) {
  const { tx } = useI18n();
  return (
    <div className="refs-tray">
      <div className="refs-tray-header">
        <span style={{ fontWeight: 600, fontSize: 12 }}>
          {title} {!loading && `(${locations.length})`}
        </span>
        <button type="button" className="btn-ghost" onClick={onClose} title={tx('关闭引用列表', 'Close references')}>
          <X size={14} />
        </button>
      </div>
      <div className="refs-tray-body">
        {loading ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text-muted)', fontSize: 12, padding: 6 }}>
            <Loader2 size={13} className="spin" />
            {tx('Pyright 正在全仓查找引用...', 'Searching references with Pyright...')}
          </div>
        ) : locations.length === 0 ? (
          <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: 6 }}>
            {tx('未找到引用位置。', 'No references found.')}
          </div>
        ) : (
          locations.map((loc, idx) => (
            <div
              key={`${loc.filePath}:${loc.startLine}:${loc.startColumn}:${idx}`}
              className="tree-row"
              onClick={() => onSelectLocation(loc)}
              title={loc.isExternal ? tx(`外部文件: ${loc.filePath}`, `External: ${loc.filePath}`) : undefined}
            >
              <span
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11.5,
                  color: loc.isExternal ? 'var(--amber)' : 'var(--accent)',
                  flexShrink: 0,
                }}
              >
                {loc.filePath}:{loc.startLine}
              </span>
              {loc.preview && (
                <span
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: 11,
                    color: 'var(--text-muted)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {loc.preview}
                </span>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
