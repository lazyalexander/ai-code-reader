import { GitCommitHorizontal, History, RefreshCw } from 'lucide-react';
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

const STATUS_LABEL: Record<VersionStatus, string> = {
  current: '基于当前版本',
  unchanged: 'commit 已变更，但相关文件未改动',
  stale: '已过期：相关文件在当前版本已改动',
  unknown: '版本未知（旧数据未记录生成时的 commit）',
};

export function CommitBadge({ item }: { item: Versioned }) {
  const status = versionStatusOf(item);
  const short = item.baseCommit ? item.baseCommit.slice(0, 7) : '未知';
  const changed = item.version?.changedFiles ?? [];
  const title = [
    `${STATUS_LABEL[status]}${item.baseCommit ? ` · 生成于 @${item.baseCommit}` : ''}`,
    item.version?.currentCommit && status !== 'current' && status !== 'unknown'
      ? `当前版本 @${item.version.currentCommit}`
      : '',
    changed.length ? `改动的文件：\n${changed.slice(0, 15).join('\n')}${changed.length > 15 ? `\n…共 ${changed.length} 个` : ''}` : '',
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
  const stale = isStale(item);
  return (
    <div className={`version-bar ${stale ? 'version-bar-stale' : ''}`}>
      <CommitBadge item={item} />
      {stale && <span className="version-bar-text">内容可能已过期</span>}
      {stale && (
        <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 4 }}>
          {onRegenerate && (
            <button type="button" className="btn" style={{ fontSize: 11, padding: '2px 7px' }} onClick={onRegenerate}>
              <RefreshCw size={11} />
              按当前版本重新生成
            </button>
          )}
          {onViewAtCommit && item.baseCommit && (
            <button
              type="button"
              className="btn"
              style={{ fontSize: 11, padding: '2px 7px' }}
              title="只读查看生成时的代码版本"
              onClick={() => onViewAtCommit(item.baseCommit!)}
            >
              <History size={11} />
              查看 {item.baseCommit.slice(0, 7)} 时的代码
            </button>
          )}
        </span>
      )}
    </div>
  );
}
