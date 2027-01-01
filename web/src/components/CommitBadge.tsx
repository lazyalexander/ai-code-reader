import { GitCommitHorizontal, History, RefreshCw } from 'lucide-react';
import { useI18n } from '../i18n';
import type { VersionInfo, VersionStatus } from '../types';

interface Versioned {
  baseCommit: string | null;
  version?: VersionInfo;
}

/** Resolves an item's version status; items pushed live (no server-computed version) are fresh. */
export function versionStatusOf(item: Versioned): VersionStatus {
  if (item.version) return item.version.status;
  return item.baseCommit ? 'current' : 'unknown';
}

export function isStale(item: Versioned): boolean {
  return versionStatusOf(item) === 'stale';
}

export function CommitBadge({ item }: { item: Versioned }) {
  const { tx } = useI18n();
  const status = versionStatusOf(item);
  const short = item.baseCommit ? item.baseCommit.slice(0, 7) : tx('未知', 'unknown');
  const changed = item.version?.changedFiles ?? [];
  const statusLabels: Record<VersionStatus, string> = {
    current: tx('基于当前版本', 'Up to date with current commit'),
    unchanged: tx('commit 已变更，但相关文件未改动', 'Commit changed, related files unchanged'),
    stale: tx('已过期：相关文件在当前版本已改动', 'Stale: related files changed since this commit'),
    unknown: tx('版本未知（旧数据未记录生成时的 commit）', 'Unknown commit (legacy item)'),
  };
  const title = [
    `${statusLabels[status]}${item.baseCommit ? tx(` · 生成于 @${item.baseCommit}`, ` · created at @${item.baseCommit}`) : ''}`,
    item.version?.currentCommit && status !== 'current' && status !== 'unknown'
      ? tx(`当前版本 @${item.version.currentCommit}`, `Current @${item.version.currentCommit}`)
      : '',
    changed.length
      ? tx(
          `改动的文件：\n${changed.slice(0, 15).join('\n')}${changed.length > 15 ? `\n…共 ${changed.length} 个` : ''}`,
          `Changed files:\n${changed.slice(0, 15).join('\n')}${changed.length > 15 ? `\n…${changed.length} total` : ''}`
        )
      : '',
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <span className={`commit-badge commit-badge-${status}`} title={title}>
      <GitCommitHorizontal size={11} />
      {short}
    </span>
  );
}

/** Version row for panel headers: badge + regenerate / view-historical-code actions when stale. */
export function VersionBar({
  item,
  onRegenerate,
  onViewAtCommit,
}: {
  item: Versioned;
  onRegenerate?: () => void;
  onViewAtCommit?: (commit: string) => void;
}) {
  const { tx } = useI18n();
  const stale = isStale(item);
  return (
    <div className={`version-bar ${stale ? 'version-bar-stale' : ''}`}>
      <CommitBadge item={item} />
      {stale && <span className="version-bar-text">{tx('内容可能已过期', 'Content may be stale')}</span>}
      {stale && (
        <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 4 }}>
          {onRegenerate && (
            <button type="button" className="btn" style={{ fontSize: 11, padding: '2px 7px' }} onClick={onRegenerate}>
              <RefreshCw size={11} />
              {tx('按当前版本重新生成', 'Regenerate')}
            </button>
          )}
          {onViewAtCommit && item.baseCommit && (
            <button
              type="button"
              className="btn"
              style={{ fontSize: 11, padding: '2px 7px' }}
              title={tx('只读查看生成时的代码版本', 'View source code at original commit')}
              onClick={() => onViewAtCommit(item.baseCommit!)}
            >
              <History size={11} />
              {tx(`查看 ${item.baseCommit.slice(0, 7)} 时的代码`, `View @${item.baseCommit.slice(0, 7)}`)}
            </button>
          )}
        </span>
      )}
    </div>
  );
}
