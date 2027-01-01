import { FileCode2, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import type { FileBadge } from '../readingStatus';

interface QuickOpenModalProps {
  open: boolean;
  files: string[];
  loading: boolean;
  openFiles: string[];
  fileBadges: Map<string, FileBadge>;
  onSelect: (filePath: string) => void;
  onClose: () => void;
}

function scoreMatch(filePath: string, query: string): number {
  const lp = filePath.toLowerCase();
  const lq = query.toLowerCase();
  const slashIdx = lp.lastIndexOf('/');
  const base = slashIdx >= 0 ? lp.slice(slashIdx + 1) : lp;

  if (base === lq) return 1000;
  if (base.startsWith(lq)) return 800 - base.length * 0.1;
  const baseIdx = base.indexOf(lq);
  if (baseIdx >= 0) return 600 - baseIdx - base.length * 0.1;
  const pathIdx = lp.indexOf(lq);
  if (pathIdx >= 0) return 400 - pathIdx * 0.2 - lp.length * 0.05;

  // Subsequence fuzzy match with segment-boundary bonus
  let qi = 0;
  let score = 0;
  let prevHit = -2;
  for (let i = 0; i < lp.length && qi < lq.length; i++) {
    if (lp[i] === lq[qi]) {
      score += 5;
      if (i === prevHit + 1) score += 8;
      if (i === 0 || lp[i - 1] === '/' || lp[i - 1] === '_' || lp[i - 1] === '-' || lp[i - 1] === '.') {
        score += 10;
      }
      if (i > slashIdx) score += 4;
      prevHit = i;
      qi++;
    }
  }
  if (qi < lq.length) return -1;
  return score - lp.length * 0.05;
}

export function QuickOpenModal({
  open,
  files,
  loading,
  openFiles,
  fileBadges,
  onSelect,
  onClose,
}: QuickOpenModalProps) {
  const { tx } = useI18n();
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  const results = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const fp of openFiles) {
        if (!seen.has(fp)) {
          seen.add(fp);
          out.push(fp);
        }
      }
      for (const [fp, badge] of fileBadges.entries()) {
        if (!seen.has(fp) && (badge.inCurriculum || badge.annotationCount > 0 || badge.state === 'visited')) {
          seen.add(fp);
          out.push(fp);
        }
      }
      for (const fp of files) {
        if (out.length >= 60) break;
        if (!seen.has(fp)) {
          seen.add(fp);
          out.push(fp);
        }
      }
      return out.slice(0, 60);
    }

    const scored: Array<{ fp: string; score: number }> = [];
    for (const fp of files) {
      const s = scoreMatch(fp, trimmed);
      if (s >= 0) {
        const badge = fileBadges.get(fp);
        const boost = (badge?.inCurriculum ? 12 : 0) + (badge?.annotationCount ? 6 : 0);
        scored.push({ fp, score: s + boost });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 60).map((x) => x.fp);
  }, [query, files, openFiles, fileBadges]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (!listRef.current) return;
    const activeEl = listRef.current.children[selectedIndex] as HTMLElement | undefined;
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((i) => Math.min(results.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = results[selectedIndex];
      if (target) {
        onSelect(target);
        onClose();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <div className="modal-backdrop-top" onMouseDown={onClose}>
      <div className="quick-open-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="quick-open-input-row">
          <Search size={15} color="var(--text-muted)" style={{ flexShrink: 0 }} />
          <input
            ref={inputRef}
            className="quick-open-input"
            placeholder={tx(
              '输入文件名或路径模糊搜索... (↑↓ 选择 · Enter 打开 · Esc 关闭)',
              'Fuzzy search by file name or path... (↑↓ Select · Enter Open · Esc Close)'
            )}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
          />
          <button type="button" className="btn-ghost" onClick={onClose} title={tx('关闭 (Esc)', 'Close (Esc)')}>
            <X size={14} />
          </button>
        </div>

        <div ref={listRef} className="quick-open-list">
          {loading && files.length === 0 ? (
            <div style={{ padding: 16, color: 'var(--text-muted)', fontSize: 12, textAlign: 'center' }}>
              {tx('正在索引仓库文件...', 'Indexing repository files...')}
            </div>
          ) : results.length === 0 ? (
            <div style={{ padding: 16, color: 'var(--text-muted)', fontSize: 12, textAlign: 'center' }}>
              {tx('没有匹配的文件', 'No matching files')}
            </div>
          ) : (
            results.map((fp, idx) => {
              const slashIdx = fp.lastIndexOf('/');
              const dir = slashIdx >= 0 ? fp.slice(0, slashIdx) : '';
              const base = slashIdx >= 0 ? fp.slice(slashIdx + 1) : fp;
              const badge = fileBadges.get(fp);
              const isSelected = idx === selectedIndex;

              return (
                <div
                  key={fp}
                  className={`quick-open-item ${isSelected ? 'active' : ''}`}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => {
                    onSelect(fp);
                    onClose();
                  }}
                >
                  <FileCode2 size={14} color={isSelected ? '#60a5fa' : 'var(--text-muted)'} style={{ flexShrink: 0 }} />
                  {badge && badge.state !== 'unread' && (
                    <span className={`tree-dot ${badge.state}`} />
                  )}
                  <span style={{ fontWeight: 500, fontSize: 12.5, flexShrink: 0 }}>{base}</span>
                  {dir && (
                    <span
                      style={{
                        flex: 1,
                        minWidth: 0,
                        fontFamily: 'var(--font-mono)',
                        fontSize: 11,
                        color: 'var(--text-muted)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {dir}
                    </span>
                  )}
                  {!dir && <span style={{ flex: 1 }} />}
                  {badge && badge.annotationCount > 0 && (
                    <span className={`tree-badge ${badge.staleCount > 0 ? 'warn' : ''}`}>
                      {badge.annotationCount}
                    </span>
                  )}
                </div>
              );
            })
          )}
        </div>
        <div className="quick-open-footer">
          <span>{tx(`已索引 ${files.length} 个文件`, `${files.length} files indexed`)}</span>
          <span>{tx(`显示前 ${results.length} 条`, `Showing ${results.length}`)}</span>
        </div>
      </div>
    </div>
  );
}
